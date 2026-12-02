import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'
import { ALLOWED_NAMES, READ_NAMES, WRITE_NAMES, requestViolation } from './policy.mjs'

export const name = 'local-lite-policy'
export const inject = ['localLiteController', 'tools', 'commands']

/**
 * Preset half. The tools themselves are DSH's built-in `dsh-tool-fs` and
 * `dsh-tool-fs-search`; this plugin only narrows what reaches the model:
 *
 * - captures the exact built-in definitions at Agent creation;
 * - hides `edit`/`write` with a scoped tool restriction while writes are off;
 * - filters every request through a native executor allowlist and records a
 *   request-series reset when the visible set changes.
 */
export function apply(ctx) {
  const control = ctx.localLiteController
  const restrictions = new WeakMap()

  /** Keep the scoped restriction in sync with the Host write state. */
  const gate = (agent, enabled) => {
    const existing = restrictions.get(agent)
    if (enabled) {
      existing?.()
      restrictions.delete(agent)
      return
    }
    if (existing) return
    try {
      restrictions.set(agent, agent.ctx.tools.restrict({ deny: [...WRITE_NAMES] }))
    } catch (error) {
      // The Host's request gate still refuses a wider declaration; a missing
      // restriction only means the UI and the schema view disagree briefly.
      ctx.logger?.warn?.(`local-lite: cannot restrict write tools: ${error?.message ?? error}`)
    }
  }

  const bind = (agent) => {
    const definitions = []
    for (const name of ALLOWED_NAMES) {
      const definition = ctx.tools.get(name, agent)
      if (definition !== undefined) definitions.push(definition)
    }
    const missing = READ_NAMES.filter((name) => !definitions.some((d) => d.name === name))
    if (missing.length > 0) {
      // Keep the session usable: the executor refuses the first request with a
      // clear message instead of failing Agent creation here.
      ctx.logger?.warn?.(`local-lite: missing built-in tools: ${missing.join(', ')}`)
      return
    }
    const dispose = control.bind(agent, definitions)
    agent.ctx.effect(() => () => { dispose(); restrictions.delete(agent) })
    gate(agent, false)
  }

  ctx.on('agent/created', ({ agent }) => { bind(agent) })
  ctx.on('agent/disposed', ({ agent }) => { restrictions.delete(agent) })
  ctx.effect(() => control.onChange((agent, enabled) => gate(agent, enabled)))

  const native = new NativeToolExecutor(ctx)
  ctx.tools.setExecutor({
    describe(tools) {
      const filtered = tools.filter((definition) => ALLOWED_NAMES.includes(definition.name))
      // Never fall back to a wider request when a required read tool is missing.
      if (!READ_NAMES.every((name) => filtered.some((definition) => definition.name === name))) {
        throw new Error('本地轻量的工具策略未就绪，请在新会话中重试。')
      }
      return native.describe(filtered)
    },
    execute(input) {
      const { agent, toolSet } = input
      const filtered = {
        dispose() {}, // The driver owns the original admission token.
        view(scope) {
          if (!agent || scope !== agent) return new Map()
          const candidates = toolSet === undefined
            ? ctx.tools.definitions(scope)
            : [...toolSet.view(scope).values()]
          return new Map(candidates
            .filter((definition) => control.allows(definition, agent))
            .map((definition) => [definition.name, definition]))
        },
      }
      return native.execute({ ...input, toolSet: filtered })
    },
  })

  ctx.commands.register(control.command())

  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const baseline = agent.session.requestHeader()
    if (baseline === undefined) return decision
    const stale = requestViolation(
      { tools: baseline.tools, toolHistory: agent.session.toolHistory() },
      control.definitionsFor(agent),
      true,
    )
    // Toggling write access changes declarations; a new request series makes the
    // adapter rebuild from the current set instead of replaying removed schemas.
    return stale === undefined ? decision : { ...decision, startsRequestSeries: true }
  })
}
