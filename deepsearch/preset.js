import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'

const TOOL = 'web_search'

export const name = 'deepsearch-policy'
export const inject = ['deepsearchController', 'tools']

// Filtering the native root keeps declarations, lookups, and dispatch aligned:
// only the preset's web_search is offered, and a shadowing replacement is rejected.
class DeepsearchRoot extends NativeToolRegistry {
  constructor() {
    super('deepsearch tools')
    this.trusted = new Map()
  }

  permits(definition) {
    if (!definition || definition.name !== TOOL) return false
    const known = this.trusted.get(TOOL)
    if (known !== undefined) return known === definition
    this.trusted.set(TOOL, definition)
    return true
  }

  get(name, scope) {
    if (name !== TOOL) return undefined
    const definition = super.get(name, scope)
    return definition !== undefined && this.permits(definition) ? definition : undefined
  }

  getAll(scope) {
    return super.getAll(scope).filter((definition) => this.permits(definition))
  }
}

export function apply(ctx) {
  ctx.tools.setRoot(new DeepsearchRoot())
  ctx.on('agent/request', async (_event, next) => {
    const config = await next()
    return { ...config, maxTokens: Math.min(config.maxTokens ?? 2048, 2048) }
  })
}
