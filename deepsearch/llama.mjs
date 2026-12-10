import { request } from 'node:http'
import { MAX_DRAFT } from './research.mjs'

const MAX_RESPONSE_BYTES = 256 * 1024
const DEADLINE_MS = 90_000

// Only explicit local routes, never a link returned by search or a remote URL.
export function llamaEndpoint(value) {
  if (typeof value !== 'string' || !/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?\/v1\/chat\/completions$/u.test(value)) {
    throw new Error('llamaCpp.endpoint must be HTTP /v1/chat/completions on 127.0.0.1 or [::1]')
  }
  return new URL(value)
}

/** Validate the optional local decision route; an absent block keeps DSH's normal path. */
export function resolveLlama(config) {
  if (config === undefined) return undefined
  if (typeof config !== 'object' || config === null) throw new Error('llamaCpp must be an object')
  for (const key of ['provider', 'model', 'endpoint']) {
    if (typeof config[key] !== 'string' || !config[key].trim()) throw new Error(`llamaCpp.${key} must be a non-empty string`)
  }
  return { provider: config.provider, model: config.model, endpoint: llamaEndpoint(config.endpoint) }
}

function postJson(endpoint, payload, signal) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload)
    const req = request(endpoint, {
      method: 'POST', agent: false, signal,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, async (res) => {
      try {
        if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}`)
        const chunks = []
        let size = 0
        for await (const chunk of res) {
          size += chunk.length
          if (size > MAX_RESPONSE_BYTES) throw new Error('llama.cpp response is too large')
          chunks.push(chunk)
        }
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        res.destroy()
        reject(error)
      }
    })
    req.on('error', reject)
    req.end(body)
  })
}

function tokenUsage(value) {
  if (!Number.isSafeInteger(value?.prompt_tokens) || !Number.isSafeInteger(value?.completion_tokens)) return undefined
  const usage = { inputTokens: value.prompt_tokens, outputTokens: value.completion_tokens }
  if (Number.isSafeInteger(value.total_tokens)) usage.totalTokens = value.total_tokens
  return { type: 'usage', usage }
}

export async function llamaDecision(endpoint, { model, system, text, schema, maxTokens, temperature, signal }) {
  const reply = await postJson(endpoint, {
    model, stream: false, max_tokens: maxTokens,
    ...(temperature === undefined ? {} : { temperature }),
    messages: [{ role: 'system', content: system }, { role: 'user', content: text }],
    response_format: { type: 'json_schema', json_schema: { name: 'deepsearch_decision', strict: true, schema } },
  }, AbortSignal.any([signal, AbortSignal.timeout(DEADLINE_MS)]))
  const choice = reply.choices?.[0]
  if (!choice?.message) throw new Error('llama.cpp returned no decision choice')
  const usage = tokenUsage(reply.usage)
  const hasTool = !!(choice.message.tool_calls?.length || choice.message.function_call)
  const content = choice.message.content
  const textResult = !hasTool && choice.finish_reason === 'stop' && typeof content === 'string' && content.length <= MAX_DRAFT
    ? content : undefined
  return { text: textResult, usage, hasTool }
}
