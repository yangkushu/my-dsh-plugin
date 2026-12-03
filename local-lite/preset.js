import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'
import { ALLOWED_NAMES, READ_NAMES, requestViolation } from './policy.mjs'

export const name = 'local-lite-policy'
export const inject = ['localLiteController', 'tools', 'commands']

/** Present and execute the built-in tools admitted by the Host for this step. */
export function apply(ctx) {
  const control = ctx.localLiteController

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
