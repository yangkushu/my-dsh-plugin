export const PRESET = 'local-lite'
export const WRITE_COMMAND = 'local-lite-write'
/** Tools this preset exposes from the DSH built-ins; anything else is filtered out. */
export const READ_NAMES = Object.freeze(['read', 'glob', 'grep'])
export const WRITE_NAMES = Object.freeze(['edit', 'write'])
export const ALLOWED_NAMES = Object.freeze([...READ_NAMES, ...WRITE_NAMES])
const tokenPattern = /^[0-9A-Za-z_-]{12,96}$/

export function allowsName(name, writing) {
  return READ_NAMES.includes(name) || (writing === true && WRITE_NAMES.includes(name))
}

/**
 * Per-Agent write authority. An Agent object is a live revision: reopening the
 * same persisted session creates a fresh Agent, so state resets to read-only.
 * State also carries the browser view token, which makes a stale `close` from
 * an earlier view unable to revoke a newer one.
 */
export function createWriteState(isLocalLite, sandboxAllowsWrites) {
  const views = new WeakMap()
  const writable = (agent) => !!agent && isLocalLite(agent) && sandboxAllowsWrites(agent)
  const enabled = (agent) => writable(agent) && views.get(agent)?.enabled === true

  const handle = ({ agent, rawInput, signal }) => {
    const error = (text) => ({ kind: 'error', text })
    if (signal?.aborted) return error('操作已取消。')
    if (!isLocalLite(agent)) return error('本地轻量会话未就绪。')
    const [operation, viewId, extra] = String(rawInput ?? '').trim().split(/\s+/)
    if (extra !== undefined || !tokenPattern.test(viewId ?? '') ||
        !['open', 'status', 'on', 'off', 'close'].includes(operation)) {
      return error('写入开关操作无效。')
    }
    let view = views.get(agent)
    if (operation === 'open') {
      // A new view identity means a new presentation: reset to read-only. A
      // retried `open` with the same token stays idempotent and keeps the grant.
      if (view?.viewId !== viewId) views.set(agent, view = { viewId, enabled: false })
    } else if (view?.viewId !== viewId) {
      // Includes a stale close from an earlier view: it must not touch this one.
      return error('会话视图已变更，请重新打开会话。')
    } else if (operation === 'close') {
      views.delete(agent)
      view = undefined
    } else if (operation === 'on' || operation === 'off') {
      if (agent.status !== 'idle') return error('请等本轮结束后再切换写入。')
      if (operation === 'on' && !writable(agent)) return error('当前文件沙箱为只读。')
      view.enabled = operation === 'on'
    }
    const allows = writable(agent)
    if (!allows && view) view.enabled = false
    return {
      kind: 'success',
      text: JSON.stringify({ enabled: enabled(agent), writable: allows, viewId }),
    }
  }

  return { enabled, handle, clear: (agent) => views.delete(agent) }
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
}

/** The allowlisted model-facing schema fields, compared order-independently. */
export function schemaKey(schema) {
  return JSON.stringify(sorted({
    name: schema.name,
    description: schema.description,
    parameters: schema.parameters,
  }))
}

/**
 * Reject any declaration the current read/write state does not permit.
 * `expected` holds the projected schemas the model should receive.
 * Historic declarations matter: adapters may replay them from `toolHistory`.
 */
export function requestViolation(options, expected, requireExact) {
  const allowed = new Map(expected.map((schema) => [schema.name, schemaKey(schema)]))
  const check = (tools = []) => {
    const seen = new Set()
    for (const schema of tools) {
      if (!allowed.has(schema.name) || allowed.get(schema.name) !== schemaKey(schema) ||
          schema.deferLoading === true || seen.has(schema.name)) {
        return `不允许的工具声明：${schema.name}`
      }
      seen.add(schema.name)
    }
    return seen
  }
  const active = check(options.tools)
  if (typeof active === 'string') return active
  // Main-loop requests must carry exactly the current set; auxiliary requests
  // (title, overflow recovery) may legitimately carry no declarations.
  if (requireExact && active.size !== allowed.size) return '请求的工具集合与当前读写状态不一致。'
  const history = options.toolHistory
  if (history) {
    const base = check(history.tools)
    if (typeof base === 'string') return base
    for (const update of history.updates ?? []) {
      const additions = check(update.additions)
      if (typeof additions === 'string') return additions
    }
  }
  return undefined
}
