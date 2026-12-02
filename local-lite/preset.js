import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'
import { ALLOWED_NAMES, READ_NAMES, requestViolation } from './policy.mjs'

export const name = 'local-lite-policy'
export const inject = ['localLiteController', 'tools', 'commands']

/**
 * Preset half. The tools themselves are DSH's built-in `dsh-tool-fs` and
 * `dsh-tool-fs-search`; this plugin only narrows what reaches the model.
 *
 * At Agent creation it captures the exact built-in definitions, then registers
 * each one again in the Agent's own scope with a `when` condition bound to the
 * Host write state. Scoped registrations shadow the inherited built-ins, so the
 * per-step admission set — and therefore the request — contains `edit`/`write`
 * only while writes are switched on. Execution still runs the original built-in
 * implementation: the captured object is registered unchanged.
 */
export function apply(ctx) {
  const control = ctx.localLiteController

  const ownDefinitions = (agent) => {
    const definitions = []
    for (const name of ALLOWED_NAMES) {
      const definition = ctx.tools.get(name, agent)
      if (definition !== undefined) definitions.push(definition)
    }
    return definitions
  }

  const bind = (agent) => {
    const definitions = ownDefinitions(agent)
    const missing = READ_NAMES.filter((name) => !definitions.some((d) => d.name === name))
    if (missing.length > 0) {
      // Keep the session usable: the executor refuses the first request with a
      // clear message instead of failing Agent creation here.
      ctx.logger?.warn?.(`local-lite: missing built-in tools: ${missing.join(', ')}`)
      return
    }
    const dispose = control.bind(agent, definitions)
    agent.ctx.effect(() => dispose)
    for (const definition of definitions) {
      agent.ctx.tools.register(definition, {
        when: ({ agent: scopeAgent }) => control.allows(definition, scopeAgent),
      })
    }
  }

  ctx.on('agent/created', ({ agent }) => { bind(agent) })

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
