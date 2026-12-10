import { scopeOf } from '@deepseek-ai/dsh-scope'
import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'

const TOOL = 'web_search'

export const name = 'deepsearch-policy'
export const inject = ['deepsearchController', 'tools']

export function apply(ctx) {
  const native = new NativeToolExecutor(ctx)
  const registered = () => ctx.tools.get(TOOL, scopeOf(ctx))
  ctx.on('agent/request', async (_event, next) => {
    const config = await next()
    return { ...config, maxTokens: Math.min(config.maxTokens ?? 2048, 2048) }
  })
  ctx.tools.setExecutor({
    describe: (definitions) => native.describe(definitions.filter((def) => def === registered())),
    execute(input) {
      const { agent, toolSet } = input
      return native.execute({ ...input, toolSet: {
        dispose() {}, // The driver's original snapshot remains owned by the driver.
        view(scope) {
          if (!agent || scope !== agent || !toolSet) return new Map()
          const admitted = toolSet.view(scope).get(TOOL)
          return admitted && admitted === registered() ? new Map([[TOOL, admitted]]) : new Map()
        },
      } })
    },
  })
}
