import { appendFileSync, lstatSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'

export const inject = ['agents', 'agentPresets', 'llm', 'sandboxPolicy', 'tools', 'web']
const reads = ['glob', 'grep', 'read']
const all = [...reads, 'edit', 'write']

// The stock workspace-write sandbox also allows OS temp paths. For these
// synthetic fixtures both modes only need paths inside this exact workspace.
function fixturePath(root, raw) {
  if (typeof raw !== 'string' || raw.startsWith('~') || raw.split(sep).includes('..')) return false
  const path = relative(root, resolve(root, raw))
  if (isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) return false
  let current = root
  for (const part of path.split(sep).filter(Boolean)) {
    current = join(current, part)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink() || (stat && !stat.isFile() && !stat.isDirectory())) return false
  }
  return true
}

export function apply(ctx) {
  const { BENCH_TRACE, BENCH_MODEL, BENCH_MODE, DSH_PERMISSION_MODE } = process.env
  if (!BENCH_TRACE || !BENCH_MODEL || !['default', 'lite'].includes(BENCH_MODE) ||
      !['read-only', 'workspace-write'].includes(DSH_PERMISSION_MODE)) throw new Error('BENCH: invalid launch configuration')
  const lite = BENCH_MODE === 'lite'
  const writable = DSH_PERMISSION_MODE === 'workspace-write'
  if (lite && writable) throw new Error('BENCH: local-lite is read-only')
  // Selection failures would otherwise leave the tool visible. This deliberate
  // non-network provider reports not ready, so web_search is never advertised.
  ctx.web.registerSearchProvider({
    id: 'bench-disabled', available: () => true, ready: () => false,
    search() { throw new Error('BENCH: web search is disabled') },
  })
  const expected = writable ? all : reads
  const workspace = process.cwd()
  const log = (record) => appendFileSync(BENCH_TRACE, JSON.stringify(record) + '\n')
  let sessionId
  let requests = 0

  ctx.on('agent/created', async ({ agent }) => {
    if (sessionId !== undefined) throw new Error('BENCH: expected a single Agent')
    if (lite) await ctx.agentPresets.select(agent, 'local-lite')
    const preset = ctx.agentPresets.composedPreset(agent.ctx) ?? null
    const sandbox = ctx.sandboxPolicy.resolve({ session: agent.session }).mode
    if (preset !== (lite ? 'local-lite' : null) || sandbox !== DSH_PERMISSION_MODE) {
      throw new Error(`BENCH: unexpected preset or sandbox: ${preset}, ${sandbox}`)
    }
    sessionId = agent.id
    log({ type: 'setup', sessionId, preset, sandbox })
  })

  ctx.on('session/event', (session, event) => {
    if (session.id === sessionId && ['turn/start', 'turn/end'].includes(event.type)) {
      log({ type: event.type, ms: performance.now() })
    }
  })
  ctx.tools.guard(({ agent, name, arguments: args }) => {
    if (!sessionId || agent?.id !== sessionId || !expected.includes(name)) return 'Tool is disabled in the local benchmark.'
    const raw = name === 'glob' || name === 'grep' ? args?.path ?? '.' : args?.file_path
    try {
      if (args?.sandbox_permissions === undefined && fixturePath(workspace, raw)) return undefined
    } catch { /* Refuse a path we cannot verify. */ }
    return 'Use a relative path inside the current benchmark workspace; no permission escalation.'
  })
  ctx.on('llm/stream', (options, next) => (async function* () {
    const main = isAgentLoopRequest(options)
    const id = ++requests
    const tools = (options.tools ?? []).map((tool) => tool.name)
    const historic = [options.toolHistory?.tools, ...(options.toolHistory?.updates ?? []).map((update) => update.additions)]
      .flatMap((list) => (list ?? []).map((tool) => tool.name))
    log({ type: 'request', id, main, purpose: options.purpose, provider: options.provider, model: options.model,
      tools, historyTools: historic, reasoningEffort: options.reasoningEffort, maxTokens: options.maxTokens })
    const block = (message) => {
      log({ type: 'blocked', id, message })
      throw new Error(`BENCH: ${message}`)
    }
    if (!main || !sessionId || options.sessionId !== sessionId || options.provider !== 'ollama' || options.model !== BENCH_MODEL) {
      block('unexpected model route, session or auxiliary request')
    }
    if ([...tools, ...historic].some((name) => !expected.includes(name)) ||
        new Set(tools).size !== expected.length || tools.length !== expected.length) {
      block(`unexpected tool declarations: ${tools.join(', ')}`)
    }
    let usage
    let finish
    try {
      for await (const chunk of await next()) {
        if (chunk.type === 'usage') usage = chunk.usage
        if (chunk.type === 'finish') finish = chunk.reason
        yield chunk
      }
    } finally {
      log({ type: 'request/end', id, usage, finish })
    }
  })())
  ctx.provide('localBenchReady', true)
}
