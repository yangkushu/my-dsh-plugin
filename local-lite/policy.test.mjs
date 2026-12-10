import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ALLOWED_NAMES, READ_NAMES, requestViolation, schemaKey } from './policy.mjs'

const schema = (name, description = `${name} tool`) => ({
  name,
  description,
  parameters: { type: 'object', properties: { input: { type: 'string' } } },
})
const read = schema('read')
const base = READ_NAMES.map((name) => schema(name))
const search = schema('web_search')
const withSearch = [...base, search]

test('a matching request passes with or without web search', () => {
  assert.deepEqual(ALLOWED_NAMES, ['read', 'glob', 'grep', 'web_search'])
  assert.equal(requestViolation({ tools: base }, base, true), undefined)
  assert.equal(requestViolation({ tools: withSearch }, withSearch, true), undefined)
  assert.match(requestViolation({ tools: withSearch }, base, true), /web_search/)
  assert.match(requestViolation({ tools: base }, withSearch, true), /不一致/)
})

test('foreign, duplicate, deferred, or altered declarations are rejected', () => {
  for (const name of ['edit', 'write', 'web_fetch', 'bash']) {
    assert.match(requestViolation({ tools: [...withSearch, schema(name)] }, withSearch, true), new RegExp(name))
  }
  assert.match(requestViolation({ tools: [...base, read] }, base, true), /read/)
  assert.match(requestViolation({ tools: [{ ...read, deferLoading: true }] }, base, true), /read/)
  assert.match(requestViolation({ tools: [{ ...search, description: 'not the built-in schema' }] }, withSearch, true), /web_search/)
})

test('a main request must carry exactly the admitted tools; auxiliary requests may omit them', () => {
  assert.match(requestViolation({ tools: [read] }, base, true), /不一致/)
  assert.equal(requestViolation({ tools: [read] }, base, false), undefined)
  assert.equal(requestViolation({}, base, false), undefined)
})

test('history cannot replay writes or search declarations that are no longer admitted', () => {
  assert.match(requestViolation({ tools: base, toolHistory: { tools: [...base, schema('edit')] } }, base, true), /edit/)
  assert.match(requestViolation({ tools: base, toolHistory: { tools: base, updates: [{ additions: [search] }] } }, base, true), /web_search/)
  assert.equal(requestViolation({ tools: withSearch, toolHistory: { tools: base, updates: [{ additions: [search] }] } }, withSearch, true), undefined)
})

test('schema keys ignore key order but keep every allowlisted field', () => {
  const a = { name: 'read', description: 'd', parameters: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'integer' } } } }
  const b = { name: 'read', description: 'd', parameters: { properties: { b: { type: 'integer' }, a: { type: 'string' } }, type: 'object' } }
  assert.equal(schemaKey(a), schemaKey(b))
  assert.notEqual(schemaKey(a), schemaKey({ ...b, description: 'e' }))
})
