import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { ALLOWED_NAMES, PRESET, READ_NAMES } from './policy.mjs'

// Exercise the real preset and Host controller without installing DSH peers or
// starting Desktop. These stubs model only the service calls used by the test.
const modules = new Map([
  ['cordis', 'export class Service { constructor(ctx) { this.ctx = ctx } }'],
  ['dsh-llm', 'export const isAgentLoopRequest = () => true'],
  ['dsh-scope', 'export const scopeOf = (ctx) => ctx; export const scopeParentOf = (ctx) => ctx.revision'],
  ['dsh-tools', 'export const projectToolSchema = ({ name }) => ({ name })'],
  ['dsh-tool-executor-native', 'export class NativeToolExecutor {}'],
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
  const agent = { status: 'idle', ctx: { revision: revisions.get('default') } }
  const change = () => events.emit('tools/change')
  let handler
  const ctx = {
    agents: { list: () => [agent] },
    agentPresets: { composedPreset: (scope) => scope.revision.preset },
    sandboxPolicy: { resolve: () => ({ mode: 'read-write' }) },
    on: events.on.bind(events),
    effect() {},
    tools: {
      get: (name) => registrations.get(name)?.definition ?? agent.ctx.revision.definitions.get(name),
      guard() {},
      setExecutor() {},
    },
    commands: { register: (command) => { handler = command.handler } },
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
    agent,
    events,
    registrations,
    select(preset) { agent.ctx.revision = revisions.get(preset); change() },
    mountRevision() {
      apply(ctx)
      return newRevision(PRESET)
    },
    recompose(revision) { agent.ctx.revision = revision; change() },
    admitted: () => [...registrations].filter(([, { when }]) => when({ agent })).map(([name]) => name),
    command: (operation, viewId = 'initial-view-123') => handler({ agent, rawInput: `${operation} ${viewId}` }),
  }
}

test('tools/change binds an existing Agent once on preset entry and unbinds on exit', () => {
  const runtime = setup()
  runtime.events.emit('agent/created', { agent: runtime.agent })
  assert.equal(runtime.registrations.size, 0)
  runtime.select(PRESET)
  assert.deepEqual([...runtime.registrations.keys()], ALLOWED_NAMES)
  assert.deepEqual(runtime.admitted(), READ_NAMES)
  runtime.events.emit('tools/change')
  assert.deepEqual(runtime.admitted(), READ_NAMES)
  runtime.select('default')
  assert.equal(runtime.registrations.size, 0)
})

test('switching a blank Agent away and back does not restore its previous write grant', () => {
  const runtime = setup()
  runtime.select(PRESET)
  assert.equal(runtime.command('open').kind, 'success')
  assert.equal(runtime.command('on').kind, 'success')
  assert.deepEqual(runtime.admitted(), ALLOWED_NAMES)
  assert.equal(runtime.command('off').kind, 'success')
  assert.deepEqual(runtime.admitted(), READ_NAMES)
  assert.equal(runtime.command('on').kind, 'success')

  runtime.select('default')
  runtime.select(PRESET)
  assert.deepEqual(runtime.admitted(), READ_NAMES)
  assert.equal(runtime.command('on').kind, 'error')
  assert.equal(runtime.command('open', 'next-view-12345').kind, 'success')
  assert.equal(runtime.command('on', 'next-view-12345').kind, 'success')
  assert.deepEqual(runtime.admitted(), ALLOWED_NAMES)
})

test('retained revisions of the same preset replace rather than share Agent registrations', () => {
  const runtime = setup()
  const newer = runtime.mountRevision()
  runtime.select(PRESET)
  const olderRead = runtime.registrations.get('read').definition
  assert.equal(runtime.command('open').kind, 'success')
  assert.equal(runtime.command('on').kind, 'success')

  runtime.recompose(newer)
  assert.deepEqual(runtime.admitted(), READ_NAMES)
  assert.equal(runtime.registrations.get('read').definition, newer.definitions.get('read'))
  assert.equal(runtime.command('on').kind, 'error')
  runtime.select(PRESET)
  assert.deepEqual(runtime.admitted(), READ_NAMES)
  assert.equal(runtime.registrations.get('read').definition, olderRead)
})
