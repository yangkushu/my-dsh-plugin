export const PRESET = 'deepsearch'
export const TOOL = 'web_search'
export const MAX_ROUNDS = 15
export const MAX_QUERIES = 30
export const MAX_QUERIES_PER_ROUND = 2
export const MAX_DRAFT = 8192
const MAX_QUESTION = 400
const MAX_FOLLOWUP_QUERY = 240
const current = /当前|最新|现行|正式版|\b(?:current|latest|stable|production|official release)\b/iu
const oldTitle = /预览版|候选版|试点|旧版|测试版|早期|\b(?:beta|preview|pilot|deprecated|obsolete|release candidate|historical archive)\b/iu
const normalized = (text) => typeof text === 'string' ? text.replace(/\s+/gu, ' ').trim() : ''

/** Prior answers and attachments are not search inputs. */
export function questionFrom(message) {
  if (!message || message.role !== 'user' || message.source?.kind !== 'user' || !message.content?.length ||
      message.content.some((block) => block.type !== 'text')) return undefined
  const text = normalized(message.content.map((block) => block.text).join(' '))
  if (!text || [...text].length > MAX_QUESTION || /```/u.test(text)) return undefined
  return text
}

export function searchBudget(calls) {
  const rounds = Math.max(0, MAX_ROUNDS - calls.length)
  const queries = Math.max(0, MAX_QUERIES - calls.reduce((total, call) => total + call.queries.length, 0))
  return { rounds, queries, next: rounds ? Math.min(queries, MAX_QUERIES_PER_ROUND) : 0 }
}

const queryKey = (query) => query.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()

/** Drop exact repeats within this turn, never dispatch beyond either budget. */
export function nextQueries(proposed, calls) {
  const { next } = searchBudget(calls)
  if (!next || !Array.isArray(proposed) || !proposed.length || proposed.length > MAX_QUERIES_PER_ROUND) return []
  const seen = new Set(calls.flatMap((call) => call.queries.map(queryKey)))
  const valid = []
  for (const raw of proposed) {
    const query = normalized(raw)
    if (!query || [...query].length > MAX_FOLLOWUP_QUERY || /```|[\u0000-\u001f\u007f]/u.test(query)) continue
    const key = queryKey(query)
    if (!seen.has(key)) {
      seen.add(key)
      valid.push(query)
      if (valid.length === next) break
    }
  }
  return valid
}

function safeUrl(url) {
  if (typeof url !== 'string' || url.length > 4096 || /[\s<>\u0000-\u001f]/u.test(url)) return undefined
  try {
    const parsed = new URL(url)
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return undefined
    return parsed
  } catch { return undefined }
}

/** Use exactly the source fields of the built-in tool, not its optional ungrounded answer. */
export function sourceRecords(value, round) {
  if (!Array.isArray(value?.sources)) return []
  return value.sources.slice(0, 4).flatMap((source, index) => {
    if (!source || !safeUrl(source.url)) return []
    const excerpt = normalized(source.summary) || normalized(source.snippet)
    return [{ id: `R${round}S${index + 1}`, url: source.url,
      title: normalized(source.title).slice(0, 400), excerpt: [...excerpt].slice(0, 480).join('') }]
  })
}

export function evidencePacket(records) {
  return JSON.stringify({ kind: 'deepsearch-evidence', sources: records.map(({ id, title, excerpt }) => ({ id, title, excerpt })) })
}

// Chatty models often wrap the decision in prose. Candidate extraction only
// widens what is parsed; readDecision still enforces status, IDs and budgets.
function parseDraft(text) {
  if (!text || text.length > MAX_DRAFT) return undefined
  const raw = text.trim()
  const candidates = [raw]
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/iu.exec(raw)
  if (fenced) candidates.push(fenced[1])
  for (const match of raw.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```/giu)) candidates.push(match[1])
  const first = raw.indexOf('{')
  const last = raw.lastIndexOf('}')
  if (first !== -1 && last > first) candidates.push(raw.slice(first, last + 1))
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate.trim())
      if (value && typeof value === 'object' && !Array.isArray(value)) return value
    } catch { /* try the next candidate */ }
  }
  return undefined
}

export function eligibleEvidence(records, question) {
  return records.filter(({ title, excerpt }) => excerpt && !(current.test(question) && oldTitle.test(title)))
}

export function decisionSchema(ids, maxQueries) {
  const variant = (status, fields = {}) => ({
    type: 'object', properties: { status: { const: status }, ...fields },
    required: ['status', ...Object.keys(fields)], additionalProperties: false,
  })
  const variants = [variant('insufficient')]
  if (ids.length) variants.push(variant('supported', {
    evidence: { type: 'array', items: { type: 'string', enum: ids }, minItems: 1, maxItems: Math.min(3, ids.length) },
  }))
  if (maxQueries) variants.push(variant('continue', {
    queries: { type: 'array', items: { type: 'string', minLength: 1, maxLength: MAX_FOLLOWUP_QUERY }, minItems: 1, maxItems: maxQueries },
  }))
  return variants.length === 1 ? variants[0] : { oneOf: variants }
}

/**
 * One-tool structured channel through DSH. Tool arguments are the only reliable
 * schema signal available to every OpenAI-compatible route; response_format is
 * dropped by DSH's adapter. The schema stays permissive (status/evidence/queries)
 * because providers validate tool arguments with different engines; readDecision
 * still rejects inconsistent combinations.
 */
export function decisionTool(ids, maxQueries) {
  const status = ['insufficient']
  if (ids.length) status.push('supported')
  if (maxQueries) status.push('continue')
  return {
    name: 'submit_decision',
    description: '提交本次网页调查的检索决定。只调用这个工具，不要输出普通文本。',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: status, description: 'supported=证据足够；continue=需要继续搜索；insufficient=证据不足且不再搜索' },
        ...(ids.length ? { evidence: { type: 'array', items: { type: 'string', enum: ids },
          minItems: 1, maxItems: Math.min(3, ids.length), description: '直接支持结论的来源编号' } } : {}),
        ...(maxQueries ? { queries: { type: 'array', items: { type: 'string', minLength: 1, maxLength: MAX_FOLLOWUP_QUERY },
          minItems: 1, maxItems: maxQueries, description: '新的、不重复的公开查询' } } : {}),
      },
      required: ['status'],
      additionalProperties: false,
    },
  }
}

/** This is an extractive gate, not a truth or freshness oracle for arbitrary pages. */
function validateEvidence(data, records, question) {
  if (!Array.isArray(data.evidence) || !data.evidence.length || data.evidence.length > 3) return undefined
  const validated = []
  const used = new Set()
  for (const id of data.evidence) {
    if (typeof id !== 'string') return undefined
    const record = records.find((r) => r.id === id && r.excerpt && !(current.test(question) && oldTitle.test(r.title)))
    if (!record || used.has(record.url)) return undefined
    used.add(record.url)
    validated.push({ quote: record.excerpt, url: record.url })
  }
  return validated
}

const reasons = Object.freeze({
  json: '没有输出可解析的 JSON 对象',
  status: '检索决定的 status 无效',
  evidence: '引用编号无效、重复，或没有符合要求的摘要',
  queries: '续搜查询不合规或与已搜过的查询重复',
  tool: '模型直接调用了工具，而不是提交检索决定',
})

export const decisionReason = (code) => reasons[code]

export function readDecision(text, records, question) {
  const data = parseDraft(text)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { kind: 'invalid', code: 'json' }
  if (data.status === 'supported') {
    const evidence = validateEvidence(data, records, question)
    return evidence ? { kind: 'supported', evidence } : { kind: 'invalid', code: 'evidence' }
  }
  if (data.status === 'insufficient') return { kind: 'insufficient' }
  if (data.status === 'continue') {
    return Array.isArray(data.queries) && data.queries.length >= 1 && data.queries.length <= MAX_QUERIES_PER_ROUND &&
      data.queries.every((query) => typeof query === 'string')
      ? { kind: 'continue', queries: data.queries }
      : { kind: 'invalid', code: 'queries' }
  }
  return { kind: 'invalid', code: 'status' }
}

// Encode untrusted prose for display, including characters that could form links or HTML.
function escapeExcerpt(text) {
  return text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
    .replace(/([\\`*_{}\[\]()#!|])/gu, '\\$1').replace(/(https?):\/\//giu, '$1&#58;//')
}

export function formatCandidates(records, limit = 4) {
  const links = new Map()
  for (const record of records) {
    const url = safeUrl(record.url)
    if (!url || links.has(url.href)) continue
    links.set(url.href, escapeExcerpt(record.title || url.hostname).replace(/[\u0000-\u001f\u007f]/gu, ''))
    if (links.size >= limit) break
  }
  return links.size ? ['**候选来源（仅搜索线索，未核实权威性或是否为上游）**',
    ...[...links].map(([url, title]) => `- [${title || '来源'}](<${url}>)`)].join('\n') : ''
}

export function formatEvidence(evidence, rounds) {
  return [`**搜索证据**（${rounds} 轮；以下是来源摘要的摘录，未核对网页原文）`,
    ...evidence.map(({ url, quote }, i) => `> ${escapeExcerpt(quote)}\n\n[来源 ${i + 1}](<${safeUrl(url).href}>)`)].join('\n\n')
}
