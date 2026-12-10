// Optional macOS integration test: use Desktop's bundled runtime, not its live profile.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { makePatch, models } from './profile.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))

test('saving linked Host policy updates a live preset without restarting DSH', {
  skip: process.platform !== 'darwin', timeout: 20000,
}, (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'local-lite-hmr-test.')))
  t.after(() => rmSync(root, { recursive: true, force: true })) // only this test's fresh directory
  const home = join(root, 'dsh')
  const fakeHome = join(root, 'home')
  const temp = join(root, 'temp')
  const profile = join(home, 'profiles/headless')
  const linkedParent = join(profile, 'node_modules/@local')
  const source = join(root, 'local-lite')
  for (const dir of [linkedParent, source, fakeHome, temp]) mkdirSync(dir, { recursive: true })
  for (const name of ['package.json', 'index.js', 'policy.mjs', 'preset.js', 'cordis.patch.yml']) {
    copyFileSync(join(here, '..', name), join(source, name))
  }
  symlinkSync(source, join(linkedParent, 'dsh-local-lite'), 'dir')
  const hook = join(profile, 'hmr-probe.mjs')
  copyFileSync(join(here, 'hmr-probe.mjs'), hook)
  const patch = join(root, 'integration.patch.yml')
  const rows = makePatch({ hook, model: models.qwen, writable: false, litePatch: join(source, 'cordis.patch.yml') })
  writeFileSync(patch, rows + '\n' + [
    { id: 'headless-runner', disabled: true },
    { id: 'hmr', disabled: false, config: { root: [source] } },
  ].map((row) => `- ${JSON.stringify(row)}`).join('\n') + '\n')

  const app = process.env.DSH_TEST_DESKTOP_APP ?? '/Applications/DeepSeek Harness.app'
  const resources = join(app, 'Contents/Resources')
  const run = spawnSync(join(app, 'Contents/MacOS/DeepSeek Harness'), [
    '--expose-internals', join(here, 'desktop-boot.mjs'), '--profile', 'headless', '--patch', patch, 'HMR integration',
  ], {
    cwd: root, encoding: 'utf8', timeout: 15000,
    env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', HOME: fakeHome, TMPDIR: temp,
      DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', ELECTRON_RUN_AS_NODE: '1', BENCH_RESOURCES: resources,
      BENCH_POLICY_FILE: join(source, 'policy.mjs'),
    },
  })
  assert.ifError(run.error)
  assert.equal(run.status, 0, [run.stdout, run.stderr].join('\n'))
  assert.match(run.stdout, /local-lite HMR probe passed/u)
})
