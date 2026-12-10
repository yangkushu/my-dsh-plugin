import { Service } from '@deepseek-ai/cordis'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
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
 * Host policy: binds trusted tool definitions across retained preset revisions,
 * checks outgoing model requests, and guards actual tool execution.
 */
export default class LocalLiteController extends Service {
  static inject = ['agents', 'agentPresets', 'llm', 'sessions', 'systemPrompt', 'tools']

  constructor(ctx) {
    super(ctx, 'localLiteController')
    // Plain properties: Cordis may hand callers a traced proxy, and private
    // `#fields` do not survive that indirection.
    this.bindings = new Map()
    this.reconciling = new WeakSet()
    this.live = true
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
    ctx.on('system-prompt/assemble', (_presentation, { agent, signal, toolSet }, next) => {
      const record = this.bindingFor(agent)
      // Use the loop's admission snapshot, not a second search credential check.
      if (record && signal && toolSet) record.step = { signal, toolSet }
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
      const definition = ctx.tools.executable(exec.name, exec.agent, exec.toolSet)
      return this.allows(definition, exec.agent) ? undefined : '本地轻量不允许调用此工具。'
    })
  }

  describeTools(native, tools) {
    const filtered = tools.filter((definition) => ALLOWED_NAMES.includes(definition.name))
    // Never fall back to a wider request when a required read tool is missing.
    if (!READ_NAMES.every((name) => filtered.some((definition) => definition.name === name))) {
      throw new Error('本地轻量的工具策略未就绪，请在新会话中重试。')
    }
    return native.describe(filtered)
  }

  executeTools(native, input) {
    const { agent, toolSet } = input
    const filtered = {
      dispose() {}, // The driver owns the original admission token.
      view: (scope) => {
        if (!agent || scope !== agent || !toolSet) return new Map()
        return new Map([...toolSet.view(scope)]
          .filter(([, definition]) => this.allows(definition, agent)))
      },
    }
    return native.execute({ ...input, toolSet: filtered })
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

  revisionFor(agent) {
    if (!this.live || !this.isLocal(agent)) return undefined
    return scopeParentOf(scopeOf(agent.ctx))
  }

  unbind(agent) {
    const record = this.bindings.get(agent)
    this.bindings.delete(agent)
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
        const definition = this.ctx.tools.get(name, revision)
        if (definition !== undefined) definitions.set(name, definition)
      }
      const missing = READ_NAMES.filter((name) => !definitions.has(name))
      if (missing.length > 0) {
        this.ctx.logger.warn(`local-lite: missing built-in tools: ${missing.join(', ')}`)
        return
      }
      const record = { revision, definitions, disposers: [] }
      this.bindings.set(agent, record)
      // Bind the required read tools into the Agent as before. Leave web_search
      // in its original scope so its built-in route/credential predicate survives.
      for (const name of READ_NAMES) {
        const definition = definitions.get(name)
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

  /** A definition is usable only by captured identity. The step set controls admission. */
  allows(definition, agent) {
    const captured = this.bindingFor(agent)?.definitions.get(definition?.name)
    return captured !== undefined && captured === definition
  }

  definitionsFor(agent, signal) {
    const step = this.bindingFor(agent)?.step
    if (!step || step.signal !== signal) return []
    return [...step.toolSet.view(agent).values()]
      .filter((definition) => this.allows(definition, agent))
      .map((definition) => projectToolSchema(definition, true))
  }
}
