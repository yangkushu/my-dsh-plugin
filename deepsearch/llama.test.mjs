import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { llamaDecision, llamaEndpoint } from './llama.mjs'
import { decisionSchema } from './research.mjs'

async function withServer(reply, body) {
  let received
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    received = JSON.parse(Buffer.concat(chunks).toString())
    if (reply.status) {
      res.writeHead(reply.status)
      res.end(reply.text ?? '')
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(reply))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const endpoint = llamaEndpoint(`http://127.0.0.1:${server.address().port}/v1/chat/completions`)
    return { value: await body(endpoint), request: () => received }
  } finally {
    server.closeAllConnections()
    server.close()
    await once(server, 'close')
  }
}

const schema = decisionSchema(['R1S1', 'R1S2'], 2)
const call = (endpoint) => llamaDecision(endpoint, {
  model: 'local-model', system: 'system text', text: 'decision input',
  schema, maxTokens: 2048, temperature: 0.2, signal: new AbortController().signal,
})

test('local decisions send a strict schema, no tools, and normalize usage', async () => {
  const { value, request } = await withServer({
    choices: [{ finish_reason: 'stop', message: { content: '{"status":"insufficient"}' } }],
    usage: { prompt_tokens: 101, completion_tokens: 7, total_tokens: 108 },
  }, call)
  assert.deepEqual(value.usage, { type: 'usage', usage: { inputTokens: 101, outputTokens: 7, totalTokens: 108 } })
  assert.equal(value.text, '{"status":"insufficient"}')
  assert.equal(value.hasTool, false)
  const body = request()
  assert.equal(body.stream, false)
  assert.equal(body.max_tokens, 2048)
  assert.equal(body.temperature, 0.2)
  assert.equal('tools' in body, false)
  assert.deepEqual(body.response_format, { type: 'json_schema',
    json_schema: { name: 'deepsearch_decision', strict: true, schema } })
  assert.deepEqual(body.messages.map(({ role }) => role), ['system', 'user'])
})

test('local decisions never accept tool calls or truncated output as text', async () => {
  for (const reply of [
    { choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ id: 'x' }] } }] },
    { choices: [{ finish_reason: 'length', message: { content: '{"status":"insufficient"}' } }] },
  ]) {
    const { value } = await withServer(reply, call)
    assert.equal(value.text, undefined)
    assert.equal(value.hasTool, reply.choices[0].message.tool_calls !== undefined)
  }
  await assert.rejects(withServer({ choices: [] }, call), /no decision choice/u)
  await assert.rejects(withServer({ status: 400, text: 'bad request' }, call), /HTTP 400/u)
})
