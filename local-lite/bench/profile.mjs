import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const models = {
  qwen: { id: 'huihui_ai/qwen3.5-abliterated:9b', contextWindow: 65536,
    reasoningEfforts: { off: 'none', low: 'low' } },
  mimo: { id: 'mimo-v2.6:latest', contextWindow: 32768 },
}
export const maxTokens = 8192
export const ollama = 'http://127.0.0.1:11434'

// The baseline is stock headless prompt + filesystem tools. Disable shell,
// delegations, external services, and host instruction discovery for unattended evaluation.
const disabled = [
  'session-title-llm', 'session-log-deepseek', 'session-telemetry-otel', 'otel',
  'llm-deepseek', 'llm-deepseek-account', 'plugin-manager', 'plugin-package-inventory-deepseek',
  'tool-working-directory', 'tool-bash', 'tool-pwsh', 'tool-jobs', 'agent-instructions',
  'skill-filesystem', 'tool-skill', 'tool-goal', 'tool-todo', 'tool-subagent',
  'tool-subagent-fork', 'tool-subagent-control', 'tool-workflow', 'tool-web',
  'web-search-deepseek', 'web-deepseek-api', 'web-fetch-http', 'command-feedback',
  'compaction-basic', 'command-compact',
]

export function makePatch({ hook, model, litePatch, writable, endpoint = ollama }) {
  // JSON flow mappings embedded in YAML keep scalars escaped, while the original
  // local-lite bundle fragment is used verbatim (not a reconstructed preset).
  const rows = [
    ...disabled.map((id) => ({ id, disabled: true })),
    { id: 'web', config: { searchProvider: 'bench-disabled' } },
    { id: 'tool-fs', config: { read: true, readImage: false, edit: writable, write: writable, applyPatch: false } },
    { id: 'llm-pi-ai', config: { providers: { ollama: {
      api: 'openai-completions', baseURL: `${endpoint}/v1`, headers: { Authorization: 'Bearer ollama' },
      models: [{ ...model, maxTokens, input: ['text'], compat: { maxTokensField: 'max_tokens' } }],
    } } } },
    { id: 'agent-default-model', config: { provider: 'ollama', model: model.id } },
    { insert: [
      { id: 'agent-preset-registry', name: '@deepseek-ai/dsh-agent-preset-registry', config: { default: 'local-lite' } },
      { id: 'local-bench', name: pathToFileURL(hook).href },
    ] },
  ]
  const patch = rows.map((row) => `- ${JSON.stringify(row)}`).join('\n')
  return `${patch}\n- id: headless-runner\n  inject: [headlessStartup, localBenchReady]\n${readFileSync(litePatch, 'utf8')}\n`
}
