import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'
import { ALLOWED_NAMES, PRESET, READ_NAMES, requestViolation } from './policy.mjs'

export const name = 'local-lite-policy'
export const inject = ['localLiteController', 'tools', 'commands', 'agents', 'agentPresets']

/**
 * Preset half. The tools themselves are DSH's built-in `dsh-tool-fs` and
 * `dsh-tool-fs-search`; this plugin only narrows what reaches the model.
 *
 * Binding cannot rely on `agent/created` alone: switching the preset of a blank
 * Agent calls the registry's `recompose`, which binds the existing Agent to the
 * preset revision without announcing creation again. The `tools/change` sweep
 * therefore also binds every live Agent that is now composed under this preset,
 * and unbinds Agents that switched away.
 */
export function apply(ctx) {
  const control = ctx.localLiteController
  const bound = new WeakMap()

  const isLocal = (agent) => ctx.agentPresets.composedPreset(agent.ctx) === PRESET

  const unbind = (agent) => {
    const record = bound.get(agent)
    if (record === undefined) return
    bound.delete(agent)
    record.dispose()
  }

  const bind = (agent) => {
    if (bound.has(agent)) return
    const definitions = []
    for (const name of ALLOWED_NAMES) {
      const definition = ctx.tools.get(name, agent)
      if (definition !== undefined) definitions.push(definition)
    }
    const missing = READ_NAMES.filter((name) => !definitions.some((d) => d.name === name))
    if (missing.length > 0) {
      // The executor refuses the first request with a clear message instead of
      // failing Agent creation here.
      ctx.logger?.warn?.(`local-lite: missing built-in tools: ${missing.join(', ')}`)
      return
    }
    // Record first: registering emits `tools/change`, which re-enters the sweep.
    const record = { disposers: [], dispose() { for (const dispose of this.disposers) dispose() } }
    bound.set(agent, record)
    for (const definition of definitions) {
      record.disposers.push(agent.ctx.tools.register(definition, {
        when: ({ agent: scopeAgent }) => control.allows(definition, scopeAgent),
      }))
    }
    record.disposers.push(control.bind(agent, definitions))
  }

  const reconcile = (agent) => {
    if (isLocal(agent)) bind(agent)
    else unbind(agent)
  }
  const sweep = () => { for (const agent of ctx.agents.list()) reconcile(agent) }

  ctx.on('agent/created', ({ agent }) => reconcile(agent))
  ctx.on('agent/disposed', ({ agent }) => { bound.delete(agent) })
  // A preset switch rebinds a blank Agent without a new `agent/created`; the
  // registry emits `tools/change` after mounting the new composition.
  ctx.on('tools/change', sweep)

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
