import { Service } from '@deepseek-ai/cordis'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import { PRESET, WRITE_COMMAND, allowsName, createWriteState, requestViolation } from './policy.mjs'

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
 * Host half: owns per-Agent write authority, the single global `llm/stream`
 * gate, and the execution guard. The preset half captures the built-in tools
 * this Agent may use and hides `edit`/`write` while writes are off.
 */
export default class LocalLiteController extends Service {
  static inject = ['agents', 'agentPresets', 'commands', 'llm', 'sandboxPolicy', 'sessions', 'tools']

  constructor(ctx) {
    super(ctx, 'localLiteController')
    // Plain properties: Cordis may hand callers a traced proxy, and private
    // `#fields` do not survive that indirection.
    this.bindings = new WeakMap()
    this.listeners = new Set()
    this.live = true
    this.state = createWriteState(
      (agent) => this.isLocal(agent),
      (agent) => ctx.sandboxPolicy.resolve({ session: agent.session }).mode !== 'read-only',
    )
    ctx.effect(() => () => {
      this.live = false
      this.listeners.clear()
    })
    ctx.on('agent/disposed', ({ agent }) => this.state.clear(agent))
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
      const reason = requestViolation(options, this.definitionsFor(agent), isAgentLoopRequest(options))
      return reason === undefined ? next() : refused(reason)
    })
    ctx.tools.guard((exec) => {
      if (!exec.agent || !this.isLocal(exec.agent)) return undefined
      const definition = ctx.tools.executable(exec.name, exec.agent, exec.toolSet)
      return this.allows(definition, exec.agent) ? undefined : '本地轻量不允许调用此工具。'
    })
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

  canWrite(agent) { return this.live && this.state.enabled(agent) }

  /** Record the exact built-in definitions this Agent may expose or execute. */
  bind(agent, definitions) {
    const map = new Map(definitions.map((definition) => [definition.name, definition]))
    this.bindings.set(agent, map)
    return () => { if (this.bindings.get(agent) === map) this.bindings.delete(agent) }
  }

  /** A definition is usable only by captured identity and the current write state. */
  allows(definition, agent) {
    if (!this.live || !definition || !this.isLocal(agent)) return false
    const captured = this.bindings.get(agent)?.get(definition.name)
    return captured === definition && allowsName(definition.name, this.canWrite(agent))
  }

  definitionsFor(agent) {
    const map = this.bindings.get(agent)
    if (!map) return []
    const writing = this.state.enabled(agent)
    return [...map.values()]
      .filter((definition) => allowsName(definition.name, writing))
      .map((definition) => projectToolSchema(definition, true))
  }

  /** Observe accepted write-state changes so the preset can update restrictions. */
  onChange(listener) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  command() {
    return {
      name: WRITE_COMMAND,
      description: '本地轻量文件写入状态',
      input: { hint: '<open|status|on|off|close> <view-id>' },
      recordInput: false,
      handler: (invocation) => {
        const result = this.state.handle(invocation)
        if (result.kind === 'success') {
          const enabled = this.state.enabled(invocation.agent)
          for (const listener of this.listeners) listener(invocation.agent, enabled)
        }
        return result
      },
    }
  }
}
