import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { ALLOWED_NAMES, PRESET, READ_NAMES } from './policy.mjs'

// Exercise the real preset and controller against small stand-ins for DSH
// services; the optional search is admitted only by the simulated step set.
const modules = new Map([
  ['cordis', 'export class Service { constructor(ctx) { this.ctx = ctx } }'],
  ['dsh-llm', 'export const isAgentLoopRequest = (options) => options.main === true'],
  ['dsh-scope', 'export const scopeOf = (ctx) => ctx; export const scopeParentOf = (ctx) => ctx.revision'],
  ['dsh-tools', 'export const projectToolSchema = ({ name }) => ({ name })'],
  ['dsh-tool-executor-native', `export class NativeToolExecutor {
    describe(definitions) { return definitions.map(({ name }) => ({ name })) }
    execute({ agent, toolSet }) { return [...toolSet.view(agent).keys()] }
  }`],
])
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    const source = specifier.startsWith('@deepseek-ai/') && modules.get(specifier.split('/')[1])
    return source
      ? { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
      : nextResolve(specifier, context)
  },
})
const { default: LocalLiteController } = await import('./index.js')
const { apply } = await import('./preset.js')
hook.deregister()

function setup() {
  const events = new EventEmitter()
  const newRevision = (preset) => ({ preset, definitions: new Map(ALLOWED_NAMES.map((name) => [name, { name }])) })
  const revisions = new Map(['default', PRESET].map((preset) => [preset, newRevision(preset)]))
  const registrations = new Map()
  const session = { id: 'local', requestHeader: () => undefined, toolHistory: () => undefined }
  const agent = { ctx: { revision: revisions.get('default') }, session }
  const change = () => events.emit('tools/change')
  let guard, executor
  const ctx = {
    agents: { list: () => [agent], get: () => agent },
    agentPresets: { composedPreset: (scope) => scope.revision.preset },
    sessions: { get: () => session },
    on: events.on.bind(events),
    effect() {},
    tools: {
      get: (name, scope) => scope.definitions.get(name),
      executable: (name, scope, toolSet) => toolSet?.view(scope).get(name),
      guard: (check) => { guard = check },
      setExecutor: (value) => { executor = value },
    },
  }
  agent.ctx.tools = {
    register(definition, { when }) {
      const { name } = definition
      assert.equal(definition, agent.ctx.revision.definitions.get(name))
      assert.ok(!registrations.has(name), `re-entrant registration of ${name}`)
      registrations.set(name, { definition, when })
      change()
      return () => {
        assert.ok(registrations.delete(name), `duplicate disposal of ${name}`)
        change()
      }
    },
  }
  ctx.localLiteController = new LocalLiteController(ctx)
  apply(ctx)
  return {
    agent, events, registrations, executor,
    replaceController(controller) { ctx.localLiteController = controller },
    select(preset) { agent.ctx.revision = revisions.get(preset); change() },
    newRevision,
    recompose(revision) { agent.ctx.revision = revision; change() },
    assemble({ search = false, signal = new AbortController().signal, extra = [] } = {}) {
      const map = new Map([...registrations].filter(([, { when }]) => when({ agent })).map(([name, { definition }]) => [name, definition]))
      if (search) map.set('web_search', agent.ctx.revision.definitions.get('web_search'))
      for (const definition of extra) map.set(definition.name, definition)
      const toolSet = { view: (scope) => scope === agent ? map : new Map() }
      events.emit('system-prompt/assemble', {}, { agent, signal, toolSet }, () => {})
      return { toolSet, signal, tools: executor.describe([...map.values()]) }
    },
    guard: (name, toolSet) => guard({ agent, name, toolSet }),
    stream: (options) => events.listeners('llm/stream')[0]({ sessionId: 'local', main: true, ...options }, () => 'sent'),
    preStep: (signal) => events.listeners('agent/pre-step')[0]({ agent, signal }, () => ({ kind: 'enter' })),
  }
}

test('switching presets does not shadow search and only binds file reads', () => {
  const runtime = setup()
  runtime.events.emit('agent/created', { agent: runtime.agent })
  assert.equal(runtime.registrations.size, 0)
  runtime.select(PRESET)
  assert.deepEqual([...runtime.registrations.keys()], READ_NAMES)
  runtime.events.emit('tools/change')
  assert.deepEqual([...runtime.registrations.keys()], READ_NAMES)
  runtime.select('default')
  assert.equal(runtime.registrations.size, 0)
})

test('search follows step admission; writes, fetch and shadowed search cannot execute', async () => {
  const runtime = setup()
  runtime.select(PRESET)
  const extra = ['write', 'edit', 'web_fetch'].map((name) => ({ name }))
  const off = runtime.assemble({ extra })
  assert.deepEqual(off.tools.map(({ name }) => name), READ_NAMES)
  assert.equal(runtime.stream(off), 'sent')
  assert.match(runtime.guard('web_search', off.toolSet), /不允许/)
  const on = runtime.assemble({ search: true, signal: off.signal, extra })
  assert.deepEqual(on.tools.map(({ name }) => name), ALLOWED_NAMES)
  assert.equal(runtime.stream(on), 'sent')
  assert.deepEqual(runtime.executor.execute({ agent: runtime.agent, ...on }), ALLOWED_NAMES)
  assert.equal(runtime.guard('web_search', on.toolSet), undefined)
  assert.match(runtime.guard('web_search'), /不允许/)
  for (const { name } of extra) assert.match(runtime.guard(name, on.toolSet), /不允许/)

  const shadowed = runtime.assemble({ extra: [{ name: 'web_search' }] })
  assert.match(runtime.guard('web_search', shadowed.toolSet), /不允许/)
  const rejected = await runtime.stream(shadowed).next()
  assert.match(rejected.value.reason.failure.message, /web_search/)
})

test('loss of search admission rebuilds history, and a retained revision has new tool identities', async () => {
  const runtime = setup()
  runtime.select(PRESET)
  const on = runtime.assemble({ search: true })
  runtime.agent.session.requestHeader = () => ({ tools: on.tools })
  const olderRead = runtime.registrations.get('read').definition
  const off = runtime.assemble({ signal: on.signal })
  assert.deepEqual(await runtime.preStep(off.signal), { kind: 'enter', startsRequestSeries: true })
  const rejected = await runtime.stream({ ...off, toolHistory: { tools: on.tools } }).next()
  assert.match(rejected.value.reason.failure.message, /web_search/)
  assert.equal(runtime.stream(off), 'sent')

  const newer = runtime.newRevision(PRESET)
  runtime.recompose(newer)
  assert.match(runtime.guard('read', off.toolSet), /不允许/)
  assert.equal(runtime.registrations.get('read').definition, newer.definitions.get('read'))
  runtime.select(PRESET)
  assert.equal(runtime.registrations.get('read').definition, olderRead)
})

test('the mounted adapter delegates all policy calls to the replacement Host', async () => {
  const runtime = setup()
  runtime.select(PRESET)
  assert.deepEqual(runtime.executor.describe(READ_NAMES.map((name) => ({ name }))), READ_NAMES.map((name) => ({ name })))

  // Replace the service without remounting the preset executor or its hook.
  const events = []
  runtime.replaceController({
    describeTools(native, tools) { events.push('describe'); return native.describe(tools) },
    executeTools(native, input) { events.push('execute'); return native.execute(input) },
    reviewStep({ agent }, decision) {
      assert.equal(agent, runtime.agent)
      events.push('review')
      return { ...decision, startsRequestSeries: true }
    },
  })
  const step = runtime.assemble()
  assert.deepEqual(runtime.executor.execute({ agent: runtime.agent, ...step }), READ_NAMES)
  assert.deepEqual(await runtime.preStep(step.signal), { kind: 'enter', startsRequestSeries: true })
  assert.deepEqual(events, ['describe', 'execute', 'review'])
})

test('bundle inventory remains localized without a client write control', async () => {
  const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
  const manifest = JSON.parse(await read('./package.json'))
  assert.equal(manifest.dsh.client, undefined)
  assert.equal(manifest.exports['./client'], undefined)
  for (const locale of ['en', 'zh']) {
    const { meta } = JSON.parse(await read(`./locale/${locale}.json`))
    assert.ok(meta.title.trim())
    assert.ok(meta.description.trim())
  }
})
