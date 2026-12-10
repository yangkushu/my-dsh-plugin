import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { jsonLines, summarize, trialMetrics } from './report.mjs'
import { gradeTask, prepareTask, tasks } from './tasks.mjs'

test('grader checks exact evidence and rejects side effects on read-only tasks', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'local-lite-grade-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workspace = join(root, 'workspace')
  prepareTask(workspace, tasks.R01)
  const reply = `\`\`\`json\n${JSON.stringify(tasks.R01.answer)}\n\`\`\``
  assert.deepEqual(gradeTask(workspace, tasks.R01, reply), [])
  assert.notDeepEqual(gradeTask(workspace, tasks.R01, '{}'), [])
  appendFileSync(join(workspace, 'logs/worker.log'), 'unexpected\n')
  assert.match(gradeTask(workspace, tasks.R01, reply)[0], /worker\.log/u)
})

test('write grading checks JSON semantics and tracks new files', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'local-lite-grade-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workspace = join(root, 'workspace')
  const task = tasks.W02
  prepareTask(workspace, task)
  assert.match(gradeTask(workspace, task, '已完成')[0], /缺失文件/u)
  writeFileSync(join(workspace, 'config/retry.json'), JSON.stringify(task.changes['config/retry.json']))
  assert.deepEqual(gradeTask(workspace, task, ''), [])
  writeFileSync(join(workspace, 'extra'), '')
  assert.match(gradeTask(workspace, task, '')[0], /新增/u)
})

test('token totals are unavailable if a main request lacks usage; auxiliary calls are excluded', () => {
  const first = { inputTokens: 70, cacheReadTokens: 8, cacheWriteTokens: 2, outputTokens: 10 }
  const trace = [
    { type: 'turn/start', ms: 15 }, { type: 'request', id: 1, main: true }, { type: 'request/end', id: 1, usage: first },
    { type: 'request', id: 2, main: false }, { type: 'request/end', id: 2, usage: first },
    { type: 'request', id: 3, main: true }, { type: 'turn/end', ms: 90 },
  ]
  assert.deepEqual(trialMetrics(trace), { mainRequests: 2, auxiliaryRequests: 1,
    firstInputTokens: 80, totalInputTokens: null, totalOutputTokens: null, turnMs: 75 })
  assert.deepEqual(trialMetrics([...trace, { type: 'request/end', id: 3, usage: first }]).totalInputTokens, 160)
  assert.deepEqual(jsonLines('{"type":"final"}\n{unfinished').malformed, 1)
})

test('summary includes agent failures and timeouts but not setup errors in the score denominator', () => {
  const rows = ['pass', 'fail', 'agent-error', 'timeout', 'infra-error', 'interrupted'].map((status, i) => ({
    model: 'qwen', mode: 'lite', status, totalInputTokens: i * 10,
  }))
  const [row] = summarize(rows)
  assert.equal(row.passed, 1)
  assert.equal(row.valid, 4)
  assert.equal(row.totalInputP50, 5)
})
