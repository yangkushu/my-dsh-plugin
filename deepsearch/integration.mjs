// macOS-only: actual bundled DSH, synthetic web backend and loopback model adapter.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const source = fileURLToPath(new URL('.', import.meta.url))
const bootstrap = fileURLToPath(new URL('./desktop-bootstrap.mjs', import.meta.url))
const q = '请调查当前正式版的默认缓存时长。'
const refinements = ['正式版官方规格 默认缓存时长', '稳定版 发布说明 缓存保留设置']
const disabled = [
  'hmr', 'tool-web', 'web-search-deepseek', 'web-deepseek-api', 'web-fetch-http', 'llm-deepseek',
  'llm-deepseek-account', 'otel', 'session-log-deepseek', 'session-title-llm', 'session-telemetry-otel',
  'plugin-manager', 'plugin-package-inventory-deepseek', 'agent-instructions',
]

test('deepsearch uses actual DSH tool admission, bounded calls and extractive output', {
  skip: process.platform !== 'darwin', timeout: 60000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-deepsearch-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const home = join(root, 'dsh')
  const profile = join(home, 'profiles/headless')
  const bundle = join(profile, 'node_modules/@local/dsh-deepsearch')
  const fakeHome = join(root, 'home')
  const temp = join(root, 'temp')
  await Promise.all([bundle, fakeHome, temp].map((dir) => mkdir(dir, { recursive: true })))
  for (const name of ['package.json', 'index.js', 'preset.js', 'research.mjs', 'cordis.patch.yml']) {
    await copyFile(join(source, name), join(bundle, name))
  }
  const hook = join(profile, 'deepsearch-test.mjs')
  await copyFile(join(source, 'fixture.mjs'), hook)
  const app = process.env.DSH_TEST_DESKTOP_APP ?? '/Applications/DeepSeek Harness.app'
  const resources = join(app, 'Contents/Resources')
  let scenario
  let requests = []
  let round = 0
  const errors = []
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/v1/chat/completions')
      const read = []
      for await (const part of req) read.push(part)
      const body = JSON.parse(Buffer.concat(read).toString())
      const last = JSON.stringify(body.messages.at(-1).content)
      const repair = last.includes('检索决定修复：')
      // The decision request carries exactly one schema tool; text fallback
      // (no tools) only happens after a failed tool request, which this stub
      // never produces.
      assert.deepEqual(body.tools.map((row) => row.function.name), ['submit_decision'])
      assert.equal('response_format' in body, false)
      assert.equal(body.messages[0].role, 'system')
      assert.match(String(body.messages[0].content), /证据审查员/u)
      if (repair) {
        assert.equal(body.messages.length, 2, 'repair sees only this question and its evidence')
        assert.match(last, /deepsearch-evidence/u)
      } else {
        round++
        assert.match(last, /本步是证据选择/u)
        assert.match(last, /deepsearch-evidence/u)
      }
      assert.ok(JSON.stringify(body.messages).includes(q))
      requests.push({ repair, round })
      const tool = body.tools[0].function
      let decision
      if (scenario === 'budget') decision = { status: 'continue', queries: [`继续核实第 ${round} 版官方规范`, `继续独立来源第 ${round} 版缓存说明`] }
      else if (scenario === 'duplicate') decision = { status: 'continue', queries: [q, ` ${q} `] }
      else if (scenario === 'later-search-failed') decision = { status: 'continue', queries: refinements }
      else if (['refine', 'empty-recovered'].includes(scenario) && round === 1) decision = { status: 'continue', queries: refinements }
      else if (['unresolved', 'empty'].includes(scenario)) decision = { status: 'insufficient' }
      else if (scenario === 'forged') decision = { status: 'supported', evidence: ['R9S9'] }
      else if (scenario === 'title-only') decision = { status: 'supported', evidence: ['R1S1'] }
      else if (scenario === 'repair-json') decision = repair
        ? { status: 'supported', evidence: ['R1S1'] } : '非 JSON 草稿'
      else if (scenario === 'repair-once') decision = repair
        ? { status: 'continue', queries: refinements } : '非 JSON 草稿'
      else if (scenario === 'repair-query' && round === 1) decision = repair
        ? { status: 'continue', queries: refinements } : { status: 'continue', queries: [q] }
      else decision = { status: 'supported', evidence: [`R${round}S1`] }
      if (repair && ['forged', 'title-only'].includes(scenario)) assert.match(last, /引用编号无效/u)
      if (repair && ['duplicate', 'repair-query'].includes(scenario)) assert.match(last, /续搜查询不合规/u)
      if (repair && scenario === 'model-tool') assert.match(last, /模型直接调用了工具/u)
      // A wrong tool, or plain prose, must be repaired rather than forwarded.
      const emitTool = scenario === 'model-tool'
        ? { name: 'read', arguments: '{"file_path":"secret.txt"}' }
        : typeof decision === 'string' ? undefined : { name: 'submit_decision', arguments: JSON.stringify(decision) }
      const delta = emitTool ? { tool_calls: [{ index: 0, id: `call_${round}`, type: 'function',
        function: emitTool }] } : { content: typeof decision === 'string' ? decision : '' }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const chunk = (piece, reason) => ({ id: 'offline-model', object: 'chat.completion.chunk', created: 1, model: 'fixture',
        choices: [{ index: 0, delta: piece, finish_reason: reason }] })
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', ...delta }, null))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({}, emitTool ? 'tool_calls' : 'stop'))}\n\n`)
      res.end('data: [DONE]\n\n')
    } catch (error) {
      errors.push(error)
      if (!res.headersSent) res.writeHead(400)
      res.end('offline test rejection')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const patch = join(root, 'offline.patch.yml')
  const rows = [
    ...disabled.map((id) => ({ id, disabled: true })),
    { id: 'web', config: { searchProvider: 'deepsearch-test' } },
    { id: 'llm-pi-ai', config: { providers: { 'deepsearch-test': {
      api: 'openai-completions', baseURL: `http://127.0.0.1:${server.address().port}/v1`,
      headers: { Authorization: 'Bearer offline-test' },
      models: [{ id: 'fixture', maxTokens: 2048, contextWindow: 32768, input: ['text'] }],
    } } } },
    { id: 'agent-default-model', config: { provider: 'deepsearch-test', model: 'fixture' } },
    { insert: [
      { id: 'agent-preset-registry', name: '@deepseek-ai/dsh-agent-preset-registry', config: { default: 'deepsearch' } },
      { id: 'deepsearch-test', name: pathToFileURL(hook).href },
    ] },
  ]
  const basePatch = rows.map((row) => `- ${JSON.stringify(row)}\n`).join('') +
    '- id: headless-runner\n  inject: [headlessStartup, deepsearchTestReady]\n' +
    await readFile(join(bundle, 'cordis.patch.yml'), 'utf8')

  for (const [name, rounds, queries, modelCalls, success] of [
    ['single', 1, 1, 1, true], ['refine', 2, 3, 2, true], ['empty-recovered', 2, 3, 2, true],
    ['unresolved', 1, 1, 1, false], ['forged', 1, 1, 2, false], ['model-tool', 1, 1, 2, false],
    ['empty', 1, 1, 1, false], ['duplicate', 1, 1, 2, false], ['budget', 15, 29, 15, false],
    ['repair-json', 1, 1, 2, true], ['repair-query', 2, 3, 3, true],
    ['repair-once', 2, 3, 3, false], ['title-only', 1, 1, 2, false],
    ['unavailable', 0, 0, 0, false], ['failed', 1, 1, 0, false], ['later-search-failed', 2, 3, 1, false],
    ['invalid', 0, 0, 0, false],
  ]) {
    scenario = name
    requests = []
    round = 0
    await writeFile(patch, basePatch)
    const trace = join(root, `${name}.jsonl`)
    await writeFile(trace, '')
    const { stdout } = await run(join(app, 'Contents/MacOS/DeepSeek Harness'), [
      '--expose-internals', bootstrap, '--profile', 'headless', '--patch', patch, '--json',
      '--permission-mode', 'read-only', '--approval-policy', 'never', name === 'invalid' ? '```private code```' : q,
    ], { cwd: root, timeout: 12000, env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', HOME: fakeHome, TMPDIR: temp,
      DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', ELECTRON_RUN_AS_NODE: '1', BENCH_RESOURCES: resources,
      DEEPSEARCH_TEST_CASE: name, DEEPSEARCH_TEST_TRACE: trace,
    } })
    const events = stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line))
    const final = events.findLast((event) => event.type === 'final')
    const calls = events.filter((event) => event.type === 'tool_call')
    const traceRows = (await readFile(trace, 'utf8')).split('\n').filter(Boolean).map(JSON.parse)
    assert.deepEqual(errors, [])
    assert.ok(final?.text, name)
    assert.deepEqual(calls.map(({ tool }) => tool), Array(rounds).fill('web_search'), `${name}: ${final.text}`)
    assert.equal(requests.length, modelCalls, `${name}: ${final.text}`)
    assert.equal(traceRows.length, queries, `${name}: ${final.text}`)
    assert.equal(new Set(traceRows.map(({ query }) => query)).size, queries)
    if (queries) assert.equal(traceRows[0].query, q)
    if (rounds === 2) assert.deepEqual(traceRows.slice(1).map(({ query }) => query).sort(), [...refinements].sort())
    if (name === 'budget') assert.match(final.text, /已达搜索预算（15 轮或 30 条查询）/u)
    assert.equal(requests.filter(({ repair }) => repair).length,
      ['duplicate', 'forged', 'model-tool', 'repair-json', 'repair-query', 'repair-once', 'title-only'].includes(name) ? 1 : 0, name)
    if (name === 'duplicate') assert.match(final.text, /续搜查询不合规/u)
    if (name === 'repair-once') assert.match(final.text, /没有输出可解析的 JSON/u)
    if (['forged', 'title-only'].includes(name)) assert.match(final.text, /修复后仍引用编号无效/u)
    if (['duplicate', 'forged', 'model-tool', 'title-only', 'unresolved', 'later-search-failed'] .includes(name)) {
      assert.match(final.text, /候选来源.*未核实/u)
      assert.match(final.text, /https:\/\/docs\.example\/official/u)
    }
    if (name === 'title-only') assert.doesNotMatch(final.text, /搜索证据/u)
    if (success) {
      assert.match(final.text, /默认保留 96 小时/u)
      assert.match(final.text, /https:\/\/docs\.example\/official/u)
      assert.doesNotMatch(final.text, /24 小时/u)
    } else if (name !== 'invalid') assert.match(final.text, /未查证/u)
    else assert.match(final.text, /本次未搜索/u)
    assert.doesNotMatch(final.text, /invented\.example|secret\.txt|private code/u)
  }
})
