import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'

export const name = 'local-lite-policy'
export const inject = ['localLiteController', 'tools']

// The preset tree isn't watched by Host HMR. Keep this adapter free of local
// policy imports and resolve the current Host service on each invocation.
// Filtering the native root keeps tool declarations, lookups, and dispatch in
// line with the policy: inherited Host tools and extra registrations stay hidden.
class LocalLiteRoot extends NativeToolRegistry {
  constructor(ctx) {
    super('local-lite tools')
    this.ctx = ctx
    this.trusted = new Map()
  }

  allowsName(name) {
    const controller = this.ctx.localLiteController
    return controller?.allowsName(name) === true
  }

  permits(definition) {
    if (!definition || !this.allowsName(definition.name)) return false
    const known = this.trusted.get(definition.name)
    if (known !== undefined) return known === definition
    this.trusted.set(definition.name, definition)
    return true
  }

  get(name, scope) {
    if (!this.allowsName(name)) return undefined
    const definition = super.get(name, scope)
    return definition !== undefined && this.permits(definition) ? definition : undefined
  }

  getAll(scope) {
    return super.getAll(scope).filter((definition) => this.permits(definition))
  }
}

export function apply(ctx) {
  ctx.tools.setRoot(new LocalLiteRoot(ctx))
  ctx.on('agent/pre-step', async (event, next) => {
    const decision = await next()
    return ctx.localLiteController.reviewStep(event, decision)
  })
}
