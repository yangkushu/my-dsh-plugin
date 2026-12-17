import { Service } from '@deepseek-ai/cordis'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import { ALLOWED_NAMES, PRESET, READ_NAMES, requestViolation } from './policy.mjs'

function refused(reason) {
  return (async function* () {
    yield {
      type: 'finish',
      reason: {
        kind: 'error',
        failure: {
          code: 'LOCAL_LITE_TOOL_POLICY',
          message: `本地轻量未发送请求：${reason}`,
        },
      },
    }
  })()
}

/**
 * Host policy: captures each admitted tool step, checks outgoing model
 * requests, and guards actual tool execution for Agents under the preset.
 */
export default class LocalLiteController extends Service {
  static inject = ['agents', 'agentPresets', 'llm', 'sessions', 'tools']

  constructor(ctx) {
    super(ctx, 'localLiteController')
    // Plain properties: Cordis may hand callers a traced proxy, and private
    // `#fields` do not survive that indirection.
    this.steps = new WeakMap()
    ctx.on('system-prompt/assemble', (_presentation, context, next) => {
      const { agent, signal, toolStep } = context ?? {}
      // Use the loop's admission snapshot, not a second search credential check.
      if (agent && signal && toolStep && this.isLocal(agent)) {
        this.steps.set(agent, { signal, declarations: toolStep.declarations })
      }
      return next()
    })
    ctx.on('llm/stream', (options, next) => {
      if (!this.isLocalSession(options)) return next()
      const agent = options.sessionId ? ctx.agents.get(options.sessionId) : ctx.agents.currentInitiator()
      // Without a live Agent there is no captured tool set to verify, so only a
      // request with no declarations at all may pass (e.g. a title request).
      if (!agent) {
        const declared = (options.tools?.length ?? 0) > 0 ||
          (options.toolHistory?.tools?.length ?? 0) > 0 ||
          (options.toolHistory?.updates?.length ?? 0) > 0
        return declared ? refused('无法确认当前会话的工具声明。') : next()
      }
      const main = isAgentLoopRequest(options)
      const expected = this.definitionsFor(agent, options.signal)
      if (main && !READ_NAMES.every((name) => expected.some((schema) => schema.name === name))) {
        return refused('无法确认当前步骤的工具。')
      }
      const reason = requestViolation(options, expected, main)
      return reason === undefined ? next() : refused(reason)
    })
    ctx.tools.guard((exec) => {
      if (!exec.agent || !this.isLocal(exec.agent)) return undefined
      if (!this.allows(exec.definition)) return '本地轻量不允许调用此工具。'
      let current
      try {
        current = ctx.tools.get(exec.name, exec.agent)
      } catch {
        return '本地轻量不允许调用此工具。'
      }
      return current === exec.definition ? undefined : '本地轻量不允许调用此工具。'
    })
  }

  /** Names the preset may expose; read on each lookup so Host HMR can update them. */
  allowedNames() {
    return ALLOWED_NAMES
  }

  allowsName(name) {
    return ALLOWED_NAMES.includes(name)
  }

  allows(definition) {
    return definition !== undefined && this.allowsName(definition.name)
  }

  reviewStep({ agent, signal }, decision) {
    if (decision.kind !== 'enter' || !this.isLocal(agent)) return decision
    const baseline = agent.session.requestHeader()
    if (baseline === undefined) return decision
    const stale = requestViolation(
      { tools: baseline.tools, toolHistory: agent.session.toolHistory() },
      this.definitionsFor(agent, signal),
      true,
    )
    // Rebuild instead of replaying tool schemas that are no longer admitted.
    return stale === undefined ? decision : { ...decision, startsRequestSeries: true }
  }

  isLocal(agent) {
    if (!agent) return false
    return this.ctx.agentPresets.composedPreset(agent.ctx) === PRESET
  }

  isLocalSession(options) {
    if (!options.sessionId) return this.isLocal(this.ctx.agents.currentInitiator())
    const session = this.ctx.sessions.get(options.sessionId)
    if (!session) return false
    const agent = this.ctx.agents.get(session.id)
    return agent ? this.isLocal(agent) : this.ctx.agentPresets.presetForSession(session) === PRESET
  }

  definitionsFor(agent, signal) {
    const step = this.steps.get(agent)
    if (!step || step.signal !== signal) return []
    return step.declarations
      .filter((definition) => this.allows(definition))
      .map((definition) => projectToolSchema(definition, true))
  }
}
