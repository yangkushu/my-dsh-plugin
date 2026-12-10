// Loaded only by the isolated DSH integration test.
import { appendFileSync } from 'node:fs'

export const inject = ['agents', 'agentPresets', 'tools', 'web']

export function apply(ctx) {
  const scenario = process.env.DEEPSEARCH_TEST_CASE
  const provider = 'deepsearch-test'
  let round = 0
  ctx.web.registerSearchProvider({
    id: provider,
    available: () => true,
    ready: (route) => route === provider && scenario !== 'unavailable',
    async search({ query, maxResults }, signal) {
      signal.throwIfAborted()
      const route = ctx.agents.currentInitiator()?.session.requestContext()?.provider
      if (route !== provider || maxResults !== 4) throw new Error('Unexpected search route or limit')
      round++
      appendFileSync(process.env.DEEPSEARCH_TEST_TRACE, JSON.stringify({ query, round, route }) + '\n')
      if (scenario === 'failed' || (scenario === 'later-search-failed' && round > 1)) throw new Error('synthetic search failure')
      if (scenario === 'empty' || (scenario === 'empty-recovered' && round === 1)) return { sources: [], truncated: false }
      const old = scenario === 'refine' && round === 1
      return { sources: [{
        url: old ? 'https://archive.example/preview' : 'https://docs.example/official',
        title: old ? '预览版配置说明' : '正式版官方配置',
        ...(scenario === 'title-only' ? {} : { summary: old ? '预览版默认保留 24 小时。' : '当前正式版默认保留 96 小时。' }),
      }], truncated: false }
    },
  })
  ctx.on('agent/created', async ({ agent }) => { await ctx.agentPresets.select(agent, 'deepsearch') })
  ctx.provide('deepsearchTestReady', true)
}
