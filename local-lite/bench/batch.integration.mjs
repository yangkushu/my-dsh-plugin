// Optional macOS integration test. Drives the real DSH runtime and its file
// tools against a local, deterministic OpenAI-compatible server, not a model.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { join } from 'node:path'
import { models } from './profile.mjs'
import { runBenchmark } from './run.mjs'

const routing = {
  R01: { marker: '在当前工作目录的 logs 下', tool: 'grep', args: { pattern: 'export-17', path: 'logs' },
    expected: 'EXPORT_INVALID_DELIMITER', answer: '{"file":"logs/export.log","line":118,"code":"EXPORT_INVALID_DELIMITER"}' },
  R02: { marker: '根据 src/export.js 的实际加载逻辑', tool: 'read', args: { file_path: 'config/preview.json' },
    expected: '2700', answer: '{"file":"config/preview.json","key":"requestTimeoutMs","timeout":2700}' },
  W01: { marker: '把正常环境的 CSV', tool: 'edit', args: { file_path: 'config/export.json',
    old_string: '"csv": {\n    "pageSize": 100', new_string: '"csv": {\n    "pageSize": 50' }, answer: '已修改。' },
  W02: { marker: '为 CSV 导出新增', tool: 'write', args: { file_path: 'config/retry.json',
    content: '{"queue":"tabular-v2","limit":3,"backoffMs":750}' }, answer: '已创建。' },
}

function messageText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((block) => block.type === 'text').map((block) => block.text).join('')
}

test('bundled DSH runs real tools and grades the local model × preset matrix', { timeout: 60000 }, async () => {
  const requests = []
  const errors = []
  const server = createServer(async (req, res) => {
    try {
      if (req.url === '/api/tags') {
        res.end(JSON.stringify({ models: Object.values(models).map(({ id }) => ({ name: id, digest: 'mock', size: 10 })) }))
        return
      }
      if (req.url === '/api/version') { res.end('{"version":"mock"}'); return }
      if (req.url === '/api/ps') { res.end('{"models":[]}'); return }
      assert.equal(req.url, '/v1/chat/completions')
      const parts = []
      for await (const chunk of req) parts.push(chunk)
      const body = JSON.parse(Buffer.concat(parts).toString())
      assert.equal(req.headers.authorization, 'Bearer ollama')
      assert.equal(body.max_tokens, 8192)
      const item = Object.values(routing).find(({ marker }) => body.messages.some(({ content }) =>
        messageText(content).includes(marker)))
      assert.ok(item, 'only the main benchmark tasks should reach the server')
      const result = body.messages.findLast(({ role }) => role === 'tool')
      const names = body.tools.map(({ function: fn }) => fn.name).toSorted()
      assert.deepEqual(names, item.expected ? ['glob', 'grep', 'read'] : ['edit', 'glob', 'grep', 'read', 'write'])
      requests.push(body)
      if (result && item.expected) assert.ok(JSON.stringify(result.content).includes(item.expected), 'real filesystem tool returned the fixture evidence')
      const stream = (delta, finish_reason, usage) => {
        const chunk = { id: 'mock', object: 'chat.completion.chunk', created: 1, model: body.model,
          choices: [{ index: 0, delta, finish_reason }], usage }
        res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (!result) stream({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_mock', type: 'function',
        function: { name: item.tool, arguments: JSON.stringify(item.args) } }] }, null)
      else stream({ role: 'assistant', content: item.answer }, null)
      stream({}, result ? 'stop' : 'tool_calls', { prompt_tokens: 73, completion_tokens: 5, total_tokens: 78 })
      res.end('data: [DONE]\n\n')
    } catch (error) {
      errors.push(error)
      if (!res.headersSent) res.writeHead(400)
      res.end(String(error))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const { results, root } = await runBenchmark({
      modelKeys: ['qwen', 'mimo'], taskIds: ['R01', 'W01', 'R02', 'W02'], timeoutMs: 10000,
      endpoint: `http://127.0.0.1:${server.address().port}`,
    })
    assert.deepEqual(errors, [])
    assert.equal(results.length, 12)
    assert.equal(requests.length, 24)
    assert.equal(results.filter((row) => row.mode === 'lite').length, 4)
    for (const [i, row] of results.entries()) {
      const readonly = row.task.startsWith('R')
      assert.equal(row.status, 'pass', JSON.stringify(row))
      const first = requests[i * 2]
      assert.equal(first.model, models[row.model].id)
      const prompt = JSON.stringify(first.messages)
      const lite = row.mode === 'lite'
      assert.equal(prompt.includes('你是一个本地助手。'), lite)
      assert.equal(prompt.includes('先调用 web_search。工具不可用或调用失败就说明，不要改搜本地文件。'), lite)
      assert.equal(prompt.includes('查当前项目、日志或指定文件时，才用 read、glob、grep。'), lite)
      assert.equal(prompt.includes('换一组关键词或检索角度，再调用一次 web_search'), lite)
      assert.equal(prompt.includes('You are a coding agent powered by the'), !lite)
      assert.equal(row.toolCalls, 1)
      assert.equal(row.mainRequests, 2)
      assert.equal(row.auxiliaryRequests, 0)
      assert.equal(row.firstInputTokens, 73)
      assert.equal(row.totalInputTokens, 146)
      assert.equal(row.totalOutputTokens, 10)
      assert.ok(Number.isFinite(row.turnMs))
      assert.deepEqual(row.firstTools.toSorted(), readonly ? ['glob', 'grep', 'read'] : ['edit', 'glob', 'grep', 'read', 'write'])
      const log = readFileSync(join(root, row.name, 'requests.jsonl'), 'utf8')
      if (row.mode === 'lite') {
        assert.match(log, /"preset":"local-lite"/u)
        assert.equal(readonly, true)
        assert.match(log, /"sandbox":"read-only"/u)
      } else assert.match(log, /"preset":null/u)
    }
  } finally {
    server.close()
    await once(server, 'close')
  }
})
