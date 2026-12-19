import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import manifest from './package.json' with { type: 'json' }

const root = process.env.DSH_INSTALL_DIR
assert.ok(root, '请设置 DSH_INSTALL_DIR 指向 DSH CLI 安装目录')
const requireDSH = createRequire(join(root, 'package.json'))
const { parseEntryYaml } = requireDSH('@deepseek-ai/cordis-plugin-include')
const parse = file => parseEntryYaml(readFileSync(file, 'utf8'))
const patch = parse(new URL(manifest.dsh.bundle.patch, import.meta.url))
const standard = parse(join(root, 'node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml'))

test('只在内置预设之后新增 Local Pro', () => {
  const { description, plugins } = patch[0].insert[0].config
  assert.deepEqual(patch, [{ insert: [{
    id: 'preset-local-pro',
    name: '@deepseek-ai/dsh-agent-preset',
    config: { id: 'local-pro', name: 'Local Pro', order: 10, description, plugins },
  }] }])
})

test('除 persona.prefix 外，插件顺序、表达式和配置与 Standard 一致', () => {
  const plugins = patch[0].insert[0].config.plugins
  const expected = standard[0].insert[0].config.plugins
  const persona = entries => entries.find(entry => entry.id === 'persona').config
  const { prefix } = persona(plugins)
  assert.match(prefix, /\{\{model\}\}/)
  assert.notEqual(prefix, persona(expected).prefix)
  persona(expected).prefix = prefix
  assert.deepEqual(plugins, expected)
})
