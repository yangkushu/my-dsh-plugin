import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowsName, createWriteState, requestViolation, schemaKey } from './policy.mjs'

const VIEW = '0123456789abcdef0123456789abcdef'
const NEXT_VIEW = 'fedcba9876543210fedcba9876543210'

function setup({ sandbox = true } = {}) {
  const locals = new Set()
  const state = createWriteState((agent) => locals.has(agent), () => sandbox)
  const run = (agent, rawInput, signal) => state.handle({ agent, rawInput, signal })
  const trust = (agent) => { locals.add(agent); return agent }
  const idle = (extra = {}) => trust({ status: 'idle', ...extra })
  return { state, run, trust, idle }
}

const text = (result) => result.kind === 'success' ? JSON.parse(result.text) : undefined

test('a new view starts read-only and open is idempotent for its own token', () => {
  const { state, run, idle } = setup()
  const agent = idle()
  assert.deepEqual(text(run(agent, `open ${VIEW}`)), { enabled: false, writable: true, viewId: VIEW })
  assert.equal(run(agent, `on ${VIEW}`).kind, 'success')
  assert.equal(state.enabled(agent), true)
  assert.deepEqual(text(run(agent, `open ${VIEW}`)), { enabled: true, writable: true, viewId: VIEW })
})

test('on and off require an idle session', () => {
  const { state, run, idle } = setup()
  const agent = idle({ status: 'running' })
  run(agent, `open ${VIEW}`)
  assert.equal(run(agent, `on ${VIEW}`).kind, 'error')
  assert.equal(state.enabled(agent), false)
  agent.status = 'idle'
  assert.equal(run(agent, `on ${VIEW}`).kind, 'success')
  assert.equal(run(agent, `off ${VIEW}`).kind, 'success')
  assert.equal(state.enabled(agent), false)
})

test('a read-only sandbox refuses write access', () => {
  const { state, run, idle } = setup({ sandbox: false })
  const agent = idle()
  assert.equal(text(run(agent, `open ${VIEW}`)).writable, false)
  assert.equal(run(agent, `on ${VIEW}`).kind, 'error')
  assert.equal(state.enabled(agent), false)
})

test('close revokes, and a stale close cannot revoke a newer view', () => {
  const { state, run, idle } = setup()
  const agent = idle()
  run(agent, `open ${VIEW}`)
  run(agent, `on ${VIEW}`)
  assert.equal(run(agent, `close ${VIEW}`).kind, 'success')
  assert.equal(state.enabled(agent), false)
  assert.equal(run(agent, `on ${VIEW}`).kind, 'error') // no live view for this token

  run(agent, `open ${NEXT_VIEW}`) // a new view always resets to read-only
  run(agent, `on ${NEXT_VIEW}`)
  assert.equal(state.enabled(agent), true)
  assert.equal(run(agent, `close ${VIEW}`).kind, 'error') // stale token
  assert.equal(state.enabled(agent), true)
})

test('the command plane cannot grant writes to another preset or through a bad token', () => {
  const { state, run, trust, idle } = setup()
  const foreign = trust({ status: 'idle' })
  const locals = new Set()
  // A replacing predicate: only agents in `locals` are local-lite sessions.
  const isolated = createWriteState((agent) => locals.has(agent), () => true)
  assert.equal(isolated.handle({ agent: foreign, rawInput: `open ${VIEW}` }).kind, 'error')
  assert.equal(isolated.enabled(foreign), false)

  const agent = idle()
  for (const raw of ['open', `open ${VIEW} extra`, 'enable 0123456789abcdef0123456789abcdef', 'open short']) {
    assert.equal(run(agent, raw).kind, 'error', raw)
  }
  assert.equal(state.enabled(agent), false)
})

test('an aborted command changes nothing', () => {
  const { state, run, idle } = setup()
  const agent = idle()
  run(agent, `open ${VIEW}`)
  const controller = new AbortController()
  controller.abort()
  assert.equal(run(agent, `on ${VIEW}`, controller.signal).kind, 'error')
  assert.equal(state.enabled(agent), false)
})

const schema = (name, description = `${name} tool`) => ({
  name,
  description,
  parameters: { type: 'object', properties: { file_path: { type: 'string' } } },
})
const read = schema('read')
const grep = schema('grep')
const edit = schema('edit')
const write = schema('write')
const readOnly = [read, grep]
const writable = [read, grep, edit, write]

test('a matching request passes in both states', () => {
  assert.equal(requestViolation({ tools: readOnly }, readOnly, true), undefined)
  assert.equal(requestViolation({ tools: writable }, writable, true), undefined)
})

test('foreign, duplicate, deferred, or altered declarations are rejected', () => {
  assert.match(requestViolation({ tools: [...readOnly, schema('bash')] }, readOnly, true), /bash/)
  assert.match(requestViolation({ tools: [...readOnly, read] }, readOnly, true), /read/)
  assert.match(requestViolation({ tools: [{ ...read, deferLoading: true }, grep] }, readOnly, true), /read/)
  assert.match(requestViolation({ tools: [{ ...read, description: 'something else' }, grep] }, readOnly, true), /read/)
})

test('a main request must carry exactly the current set', () => {
  assert.match(requestViolation({ tools: [read] }, readOnly, true), /不一致/)
  assert.equal(requestViolation({ tools: [read] }, readOnly, false), undefined) // auxiliary request
  assert.equal(requestViolation({}, readOnly, false), undefined)
})

test('history declarations are checked as well as the active set', () => {
  assert.match(requestViolation({ tools: readOnly, toolHistory: { tools: [read, grep, edit], updates: [] } }, readOnly, false), /edit/)
  assert.match(requestViolation({
    tools: readOnly,
    toolHistory: { tools: readOnly, updates: [{ additions: [write] }] },
  }, readOnly, false), /write/)
  assert.equal(requestViolation({ tools: writable, toolHistory: { tools: writable, updates: [] } }, writable, false), undefined)
})

test('schema keys ignore key order but keep every allowlisted field', () => {
  const a = { name: 'read', description: 'd', parameters: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'integer' } } } }
  const b = { name: 'read', description: 'd', parameters: { properties: { b: { type: 'integer' }, a: { type: 'string' } }, type: 'object' } }
  assert.equal(schemaKey(a), schemaKey(b))
  assert.notEqual(schemaKey(a), schemaKey({ ...b, description: 'e' }))
})

test('the exposed tool names follow the write state', () => {
  for (const name of ['read', 'glob', 'grep']) {
    assert.equal(allowsName(name, false), true)
    assert.equal(allowsName(name, true), true)
  }
  for (const name of ['edit', 'write']) {
    assert.equal(allowsName(name, false), false)
    assert.equal(allowsName(name, true), true)
  }
  for (const name of ['bash', 'read_image', 'apply_patch', 'web_search', 'subagent']) {
    assert.equal(allowsName(name, true), false)
  }
})
