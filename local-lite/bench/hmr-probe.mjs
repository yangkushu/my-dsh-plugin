// Runs inside the isolated DSH process used by hmr.integration.mjs.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'

export const inject = ['agents', 'agentPresets', 'appReady', 'commands', 'hmr', 'tools']

function onReload(ctx, signal) {
  return new Promise((resolve, reject) => {
    const dispose = ctx.on('hmr/reload', () => {
      dispose()
      signal.removeEventListener('abort', abort)
      resolve()
    })
    function abort() {
      dispose()
      reject(new Error('Host HMR did not fire after saving policy.mjs'))
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

async function probe(ctx) {
  const { agent } = await ctx.agents.create({
    sessionId: 'session-local-lite-hmr', meta: { cwd: process.cwd() },
    agentOptions: { provider: 'ollama', model: 'unused' },
  })
  await ctx.agentPresets.select(agent, 'local-lite')
  assert.equal(ctx.agentPresets.composedPreset(agent.ctx), 'local-lite')
  const scope = scopeParentOf(scopeOf(agent.ctx))
  const search = ctx.tools.get('web_search', agent)
  assert.ok(search)
  const describe = () => ctx.tools.getAll(agent).map(({ name }) => name).sort()
  assert.deepEqual(describe(), ['glob', 'grep', 'read', 'web_search'])
  assert.ok(ctx.commands.list(agent).some((command) => command.name === 'compact'),
    'local-lite must mount the /compact command')
  const compact = await ctx.commands.execute(agent, '/compact', [], AbortSignal.timeout(5000))
  assert.equal(compact?.result.kind, 'success')
  assert.match(compact.result.text, /No compactable history yet\./u)

  // macOS may finish FSEvents registration just after Chokidar signals ready.
  await delay(200)
  const path = process.env.BENCH_POLICY_FILE
  const before = await readFile(path, 'utf8')
  const after = before.replace("[...READ_NAMES, 'web_search']", '[...READ_NAMES]')
  assert.notEqual(after, before, 'probe must change the Host policy')
  const reloaded = onReload(ctx, AbortSignal.timeout(8000))
  await writeFile(path, after)
  await reloaded
  await ctx.loader.await()

  assert.equal(ctx.agents.get(agent.id), agent)
  assert.equal(scopeParentOf(scopeOf(agent.ctx)), scope)
  assert.equal(ctx.tools.get('web_search', agent), undefined)
  assert.deepEqual(describe(), ['glob', 'grep', 'read'])
}

export function apply(ctx) {
  return ctx.appReady.onReady(() => {
    void probe(ctx).then(() => {
      console.log('local-lite HMR probe passed')
      ctx.appExit(0)
    }, (error) => {
      console.error(error)
      ctx.appExit(1)
    })
  })
}
