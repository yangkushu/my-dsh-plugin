import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decisionSchema, eligibleEvidence, formatCandidates, formatEvidence, nextQueries, questionFrom, readDecision, searchBudget, sourceRecords } from './research.mjs'
import { llamaEndpoint } from './llama.mjs'

const user = (...content) => ({ role: 'user', source: { kind: 'user' }, content })
const text = (value) => ({ type: 'text', text: value })

test('starts from only the latest plain-text question', () => {
  assert.equal(questionFrom(user(text('  查一下 H2\n当前正式版  '))), '查一下 H2 当前正式版')
  assert.equal(questionFrom(user(text('a'), { type: 'file' })), undefined)
  assert.equal(questionFrom(user(text('x'.repeat(401)))), undefined)
  assert.equal(questionFrom(user(text('```secret```'))), undefined)
  assert.equal(questionFrom({ ...user(text('other')), source: { kind: 'runtime-context' } }), undefined)
})

const url = 'https://docs.example/current'
const quote = '当前正式版默认缓存保留 96 小时。'
const older = 'https://archive.example/preview'
const stale = '预览版默认缓存保留 24 小时。'
const sources = sourceRecords({
  content: 'unattributed answer must not be used',
  sources: [
    { url, title: '正式版规格', summary: `文档说明。 ${quote}`, snippet: 'a separate snippet' },
    { url: older, title: '预览版手册', snippet: `旧记录：${stale}` },
    { url: 'javascript:alert(1)', summary: 'unsafe scheme' },
    { url: 'https://wrong:secret@docs.example/path', summary: 'has credentials' },
  ],
}, 1)
const draft = (...ids) => JSON.stringify({ status: 'supported', evidence: ids })

test('accepts only eligible source IDs and renders the original excerpt', () => {
  assert.equal(sources.length, 2)
  assert.deepEqual(readDecision(draft('R1S1'), sources, '查询当前正式版'), {
    kind: 'supported', evidence: [{ url, quote: `文档说明。 ${quote}` }],
  })
  for (const ids of [['R1S1', 'R1S1'], ['R1S3'], ['https://never-seen.example/'], ['R1S2']]) {
    assert.deepEqual(readDecision(draft(...ids), sources, '查询当前正式版'), { kind: 'invalid', code: 'evidence' })
  }
  assert.equal(readDecision(draft('R1S2'), sources, '查询预览版历史设置').kind, 'supported')
  assert.deepEqual(readDecision('{"status":"insufficient"}', sources, '问题'), { kind: 'insufficient' })
  assert.deepEqual(readDecision('{"status":"continue","queries":["official spec","release notes"]}', [], '问题'), {
    kind: 'continue', queries: ['official spec', 'release notes'],
  })
  assert.deepEqual(readDecision('{"status":"continue","queries":["a","b","c"]}', sources, '问题'), { kind: 'invalid', code: 'queries' })
  assert.deepEqual(readDecision('unstructured free text', sources, '问题'), { kind: 'invalid', code: 'json' })
  assert.deepEqual(readDecision('{"status":"done"}', sources, '问题'), { kind: 'invalid', code: 'status' })
})

test('title-only links are candidates, never verified evidence', () => {
  const links = sourceRecords({ sources: [
    { url: 'https://code.example/project', title: '公用项目源码 [可能是镜像]' },
    { url: 'https://code.example/project', title: '同一链接' },
    { url: 'file:///home/project', title: '非网页链接' },
  ] }, 1)
  assert.equal(links.length, 2)
  assert.deepEqual(readDecision(draft('R1S1'), links, '查找公开源码'), { kind: 'invalid', code: 'evidence' })
  const output = formatCandidates(links)
  assert.match(output, /候选来源.*未核实/u)
  assert.match(output, /公用项目源码/u)
  assert.equal(output.match(/https:\/\/code\.example\/project/gu).length, 1)
  assert.doesNotMatch(output, /file:/u)
})

test('budgets the whole investigation and rejects repeated or invalid searches', () => {
  const calls = [{ queries: ['Qwen  官方'] }, { queries: ['官方发布'] }]
  assert.deepEqual(searchBudget([]), { rounds: 15, queries: 30, next: 2 })
  assert.deepEqual(nextQueries(['  Ｑｗｅｎ 官方 ', '发布说明'], calls), ['发布说明'])
  assert.deepEqual(nextQueries(['发布日期', '发布日期'], calls), ['发布日期'])
  assert.deepEqual(nextQueries(['x'.repeat(241), '```not a query```'], calls), [])
  const full = Array.from({ length: 15 }, (_, i) => ({ queries: [`topic ${i}a`, `topic ${i}b`] }))
  assert.deepEqual(searchBudget(full.slice(0, 14)), { rounds: 1, queries: 2, next: 2 })
  assert.deepEqual(searchBudget(full), { rounds: 0, queries: 0, next: 0 })
  assert.deepEqual(nextQueries(['different'], full), [])
})

test('local decision routes and JSON Schema stay within validated bounds', () => {
  assert.equal(llamaEndpoint('http://127.0.0.1:8081/v1/chat/completions').hostname, '127.0.0.1')
  assert.equal(llamaEndpoint('http://[::1]:8081/v1/chat/completions').port, '8081')
  for (const bad of ['http://localhost:8081/v1/chat/completions', 'https://127.0.0.1:8081/v1/chat/completions',
    'http://example.com/v1/chat/completions', 'http://127.0.0.1:8081/v1/chat']) {
    assert.throws(() => llamaEndpoint(bad), /endpoint/u, bad)
  }
  const schema = decisionSchema([url, older], 2)
  assert.deepEqual(schema.oneOf.map((variant) => variant.properties.status.const), ['insufficient', 'supported', 'continue'])
  assert.deepEqual(schema.oneOf[1].properties.evidence.items.enum, [url, older])
  assert.equal(schema.oneOf[2].properties.queries.maxItems, 2)
  assert.equal(decisionSchema([], 0).properties.status.const, 'insufficient')
  assert.equal(decisionSchema([url], 0).oneOf.length, 2)
  assert.deepEqual(eligibleEvidence(sources, '查询当前正式版').map(({ id }) => id), ['R1S1'])
  assert.deepEqual(eligibleEvidence(sources, '查询预览版历史设置').map(({ id }) => id), ['R1S1', 'R1S2'])
  assert.deepEqual(eligibleEvidence([{ id: 'R1S1', title: '正式版规格', excerpt: quote }], '查询当前正式版').map(({ id }) => id), ['R1S1'])
})

test('displays quotes as inert prose and constructs citations itself', () => {
  const formatted = formatEvidence([{ url, quote: '(![0](https://invalid.example)) <script>' }], 1)
  assert.match(formatted, /\[来源 1\]\(<https:\/\/docs\.example\/current>\)/u)
  assert.match(formatted, /&lt;script&gt;/u)
  assert.doesNotMatch(formatted, /!\[0\]/u)
})
