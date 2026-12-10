export const PRESET = 'local-lite'
/** File reads are required; only DSH may admit the optional search per step. */
export const READ_NAMES = Object.freeze(['read', 'glob', 'grep'])
export const ALLOWED_NAMES = Object.freeze([...READ_NAMES, 'web_search'])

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
 * Reject any declaration not admitted for the current model step.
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
  if (requireExact && active.size !== allowed.size) return '请求的工具集合与当前步骤获准的工具不一致。'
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
