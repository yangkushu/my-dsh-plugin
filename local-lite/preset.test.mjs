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
  ['dsh-tools', 'export const projectToolSchema = ({ name, description, parameters }) => ({ name, description, parameters })'],
  ['dsh-tool-registry-native', `export class NativeToolRegistry {
    constructor(label) { this.label = label; this.tools = new Map(); this.sources = [] }
    register(tool) { this.tools.set(tool.name, tool); return () => { this.tools.delete(tool.name) } }
    include(source) { this.sources.push(source); return () => { this.sources = this.sources.filter((item) => item !== source) } }
    get(name, scope) {
      if (this.tools.has(name)) return this.tools.get(name)
      for (const source of [...this.sources].reverse()) {
        const tool = source.get(name, scope)
        if (tool !== undefined) return tool
      }
      return undefined
    }
    getAll(scope) {
      const map = new Map()
      for (const source of this.sources) for (const tool of source.getAll(scope)) map.set(tool.name, tool)
      for (const [name, tool] of this.tools) map.set(name, tool)
      return [...map.values()]
    }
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

const presetScope = {}
const extraTools = ['write', 'edit', 'web_fetch', 'bash'].map((name) => ({ name }))

function setup() {
  const events = new EventEmitter()
  const definitionsFor = (preset) => new Map([...ALLOWED_NAMES, ...extraTools.map(({ name }) => name)]
    .map((name) => [name, { name, description: `${preset}:${name}` }]))
  const revisions = new Map(['default', PRESET].map((preset) => [preset, { preset, definitions: definitionsFor(preset) }]))
  const state = { visible: { search: false, extra: [], shadows: [] }, requestHeader: undefined }
  const session = { id: 'local', requestHeader: () => state.requestHeader, toolHistory: () => ({ tools: [], updates: [] }) }
  const agent = { ctx: { revision: revisions.get('default') }, session }
  let guard
  let root
  const change = () => events.emit('tools/change')
  const currentDefinitions = () => {
    const revision = agent.ctx.revision
    const map = new Map(revision.definitions)
    if (!state.visible.search) map.delete('web_search')
    for (const definition of state.visible.extra) map.set(definition.name, definition)
    for (const [name, definition] of state.visible.shadows) map.set(name, definition)
    return map
  }
  const registrations = {
    get: (name, scope) => scope === presetScope
      ? revisions.get(PRESET).definitions.get(name)
      : currentDefinitions().get(name),
    getAll: (scope) => scope === presetScope
      ? READ_NAMES.map((name) => revisions.get(PRESET).definitions.get(name))
      : [...currentDefinitions().values()],
  }
  const ctx = {
    agents: { list: () => [agent], get: () => agent, currentInitiator: () => agent },
    agentPresets: { composedPreset: (scope) => scope.revision.preset, presetForSession: () => agent.ctx.revision.preset },
    sessions: { get: () => session },
    on: events.on.bind(events),
    effect() {},
    tools: {
      get: (name, scope) => root?.get(name, scope ?? agent),
      guard: (check) => { guard = check; return () => { guard = undefined } },
      setRoot(value) {
        root = value
        value.include(registrations)
        // ToolsService probes a new root for its calling scope before selecting it.
        value.getAll(presetScope)
        change()
        return () => { root = undefined; change() }
      },
    },
  }
  ctx.localLiteController = new LocalLiteController(ctx)
  apply(ctx)
  function assemble({ search = false, extra = [], shadows = [], signal = new AbortController().signal } = {}) {
    state.visible = { search, extra, shadows }
    const declarations = root.getAll(agent)
    events.emit('system-prompt/assemble', {}, {
      agent, signal, toolStep: { agent, declarations, declares: (definition) => declarations.includes(definition) },
    }, () => {})
    return {
      declarations,
      tools: declarations.map(({ name, description, parameters }) => ({ name, description, parameters })),
      signal,
    }
  }
  return {
    agent, events, session, state, root: () => root, revisions,
    replaceController(controller) { ctx.localLiteController = controller },
    select(preset) { agent.ctx.revision = revisions.get(preset); change() },
    assemble,
    setRequestHeader(value) { state.requestHeader = value },
    guard: (name, definition) => guard({ agent, name, definition }),
    stream: (options) => events.listeners('llm/stream')[0]({ sessionId: 'local', main: true, ...options }, () => 'sent'),
    preStep: (signal) => events.listeners('agent/pre-step')[0]({ agent, signal }, () => ({ kind: 'enter', messages: [] })),
  }
}

async function refusal(value) {
  if (typeof value === 'string') return { passed: true, value }
  const first = await value.next()
  return { passed: false, message: first.value.reason.failure.message }
}

test('the preset root exposes only allowlisted tools and follows search admission', () => {
  const runtime = setup()
  runtime.select(PRESET)
  const off = runtime.assemble({ extra: extraTools })
  assert.deepEqual(off.declarations.map(({ name }) => name), READ_NAMES)
  assert.equal(runtime.stream({ tools: off.tools, signal: off.signal }), 'sent')
  for (const { name } of extraTools) {
    assert.match(runtime.guard(name, runtime.revisions.get(PRESET).definitions.get(name)), /不允许/)
  }
  assert.match(runtime.guard('web_search', runtime.revisions.get(PRESET).definitions.get('web_search')), /不允许/)

  const on = runtime.assemble({ search: true, extra: extraTools, signal: off.signal })
  assert.deepEqual(on.declarations.map(({ name }) => name), ALLOWED_NAMES)
  assert.equal(runtime.stream({ tools: on.tools, signal: on.signal }), 'sent')
  assert.equal(runtime.guard('web_search', runtime.root().get('web_search', runtime.agent)), undefined)
  for (const { name } of extraTools) {
    assert.match(runtime.guard(name, runtime.revisions.get(PRESET).definitions.get(name)), /不允许/)
  }

  runtime.select('default')
  assert.equal(runtime.stream({ tools: [{ name: 'write' }], signal: on.signal }), 'sent')
  assert.equal(runtime.guard('write', runtime.revisions.get('default').definitions.get('write')), undefined)
})

test('requests must match the admitted step and shadowed definitions stay hidden', async () => {
  const runtime = setup()
  runtime.select(PRESET)
  const on = runtime.assemble({ search: true })
  const foreign = await refusal(runtime.stream({ tools: [...on.tools, { name: 'write' }], signal: on.signal }))
  assert.deepEqual(foreign, { passed: false, message: '本地轻量未发送请求：不允许的工具声明：write' })

  const rejected = await refusal(runtime.stream({ ...on, signal: on.signal, tools: on.tools.slice(0, -1) }))
  assert.match(rejected.message, /不一致/u)

  // Once a definition was admitted, a replacement with the same name is dropped.
  const shadow = { name: 'web_search', description: 'not the built-in schema' }
  const shadowed = runtime.assemble({ search: true, shadows: [['web_search', shadow]], signal: on.signal })
  assert.deepEqual(shadowed.declarations.map(({ name }) => name), READ_NAMES)
  assert.equal(runtime.root().get('web_search', runtime.agent), undefined)
  assert.match(runtime.guard('web_search', shadow), /不允许/)
  const stale = await refusal(runtime.stream({ tools: on.tools, signal: on.signal }))
  assert.match(stale.message, /web_search/u)
})

test('loss of search admission rebuilds request history instead of replaying old declarations', async () => {
  const runtime = setup()
  runtime.select(PRESET)
  const on = runtime.assemble({ search: true })
  runtime.setRequestHeader({ tools: on.tools })
  const off = runtime.assemble({ signal: on.signal })
  assert.deepEqual(await runtime.preStep(off.signal), { kind: 'enter', messages: [], startsRequestSeries: true })
  const rejected = await refusal(runtime.stream({ ...off, toolHistory: { tools: on.tools, updates: [] } }))
  assert.match(rejected.message, /web_search/u)
  assert.equal(runtime.stream({ tools: off.tools, signal: off.signal }), 'sent')
})

test('the mounted adapter resolves the replacement Host controller on each call', async () => {
  const runtime = setup()
  runtime.select(PRESET)
  const calls = []
  runtime.replaceController({
    allowsName(name) { calls.push(`allows:${name}`); return name === 'read' || name === 'glob' },
    reviewStep({ agent }, decision) {
      assert.equal(agent, runtime.agent)
      calls.push('review')
      return { ...decision, startsRequestSeries: true }
    },
  })
  const step = runtime.assemble({ search: true })
  assert.deepEqual(step.declarations.map(({ name }) => name), ['read', 'glob'])
  assert.ok(calls.some((entry) => entry === 'allows:web_search'))
  assert.deepEqual(await runtime.preStep(step.signal), { kind: 'enter', messages: [], startsRequestSeries: true })
  assert.ok(calls.includes('review'))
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
