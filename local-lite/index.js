import { Service } from '@deepseek-ai/cordis'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import { ALLOWED_NAMES, PRESET, READ_NAMES, WRITE_COMMAND, allowsName, createWriteState, requestViolation } from './policy.mjs'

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
 * gate, and the execution guard. One Host reconciles tool registrations across
 * all retained preset revisions, so two preset instances cannot bind one Agent.
 */
export default class LocalLiteController extends Service {
  static inject = ['agents', 'agentPresets', 'commands', 'llm', 'sandboxPolicy', 'sessions', 'tools']

  constructor(ctx) {
    super(ctx, 'localLiteController')
    // Plain properties: Cordis may hand callers a traced proxy, and private
    // `#fields` do not survive that indirection.
    this.bindings = new Map()
    this.reconciling = new WeakSet()
    this.live = true
    this.state = createWriteState(
      (agent) => this.isLocal(agent),
      (agent) => ctx.sandboxPolicy.resolve({ session: agent.session }).mode !== 'read-only',
    )
    ctx.effect(() => () => {
      this.live = false
      for (const agent of this.bindings.keys()) this.unbind(agent)
    })
    const sweep = () => { for (const agent of ctx.agents.list()) this.reconcile(agent) }
    ctx.on('agent/created', ({ agent }) => this.reconcile(agent))
    ctx.on('agent/disposed', ({ agent }) => this.unbind(agent))
    // Recomposition of a blank Agent emits tools/change, not agent/created.
    ctx.on('tools/change', sweep)
    sweep()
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

  revisionFor(agent) {
    if (!this.live || !this.isLocal(agent)) return undefined
    return scopeParentOf(scopeOf(agent.ctx))
  }

  unbind(agent) {
    const record = this.bindings.get(agent)
    this.bindings.delete(agent)
    this.state.clear(agent)
    for (const dispose of record?.disposers ?? []) dispose()
  }

  reconcile(agent) {
    // Registering and removing tools emit tools/change synchronously. Do not
    // start another reconciliation for this Agent while its layer is partial.
    if (!this.live || this.reconciling.has(agent)) return
    const revision = this.revisionFor(agent)
    if (this.bindings.get(agent)?.revision === revision) return
    this.reconciling.add(agent)
    try {
      this.unbind(agent)
      if (revision === undefined) return
      const definitions = new Map()
      for (const name of ALLOWED_NAMES) {
        const definition = this.ctx.tools.get(name, agent)
        if (definition !== undefined) definitions.set(name, definition)
      }
      const missing = READ_NAMES.filter((name) => !definitions.has(name))
      if (missing.length > 0) {
        this.ctx.logger.warn(`local-lite: missing built-in tools: ${missing.join(', ')}`)
        return
      }
      const record = { revision, definitions, disposers: [] }
      this.bindings.set(agent, record)
      for (const definition of definitions.values()) {
        record.disposers.push(agent.ctx.tools.register(definition, {
          when: ({ agent: scopeAgent }) => this.allows(definition, scopeAgent),
        }))
      }
    } catch (error) {
      this.unbind(agent)
      throw error
    } finally {
      this.reconciling.delete(agent)
    }
  }

  bindingFor(agent) {
    const record = this.bindings.get(agent)
    return record?.revision === this.revisionFor(agent) ? record : undefined
  }

  /** A definition is usable only by captured identity and the current write state. */
  allows(definition, agent) {
    const captured = this.bindingFor(agent)?.definitions.get(definition?.name)
    return captured !== undefined && captured === definition && allowsName(definition.name, this.state.enabled(agent))
  }

  definitionsFor(agent) {
    const record = this.bindingFor(agent)
    if (!record) return []
    const writing = this.state.enabled(agent)
    return [...record.definitions.values()]
      .filter((definition) => allowsName(definition.name, writing))
      .map((definition) => projectToolSchema(definition, true))
  }

  command() {
    return {
      name: WRITE_COMMAND,
      description: '本地轻量文件写入状态',
      input: { hint: '<open|status|on|off|close> <view-id>' },
      recordInput: false,
      handler: (invocation) => this.state.handle(invocation),
    }
  }
}
