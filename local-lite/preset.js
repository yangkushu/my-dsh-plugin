import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'

export const name = 'local-lite-policy'
export const inject = ['localLiteController', 'tools']

// The preset tree isn't watched by Host HMR. Keep this adapter free of local
// policy imports and resolve the current Host service on each invocation.
export function apply(ctx) {
  const native = new NativeToolExecutor(ctx)
  ctx.tools.setExecutor({
    describe: (tools) => ctx.localLiteController.describeTools(native, tools),
    execute: (input) => ctx.localLiteController.executeTools(native, input),
  })
  ctx.on('agent/pre-step', async (event, next) => {
    const decision = await next()
    return ctx.localLiteController.reviewStep(event, decision)
  })
}
