import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { gradeTask, prepareTask, tasks } from './tasks.mjs'
import { jsonLines, summarize, trialMetrics } from './report.mjs'
import { makePatch, models, maxTokens, ollama } from './profile.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const runtimeVersion = '0.2.2-rc.1'
const defaultApp = '/Applications/DeepSeek Harness.app'
const modes = ['default', 'lite']
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
const readLog = (file) => readFileSync(file, 'utf8')
const liteFiles = ['package.json', 'index.js', 'policy.mjs', 'preset.js', 'cordis.patch.yml']

async function getJson(endpoint, path, signal) {
  const res = await fetch(endpoint + path, { redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(3500), signal]) })
  if (!res.ok) throw new Error(`${path}：HTTP ${res.status}`)
  return res.json()
}

function runProcess(bin, args, { env, cwd, trial, timeoutMs, signal }) {
  signal.throwIfAborted()
  const start = performance.now()
  const out = openSync(join(trial, 'events.jsonl'), 'wx')
  const err = openSync(join(trial, 'stderr.log'), 'wx')
  let child
  try {
    child = spawn(bin, args, { env, cwd, stdio: ['ignore', out, err], detached: true })
  } finally {
    closeSync(out)
    closeSync(err)
  }
  return new Promise((resolve, reject) => {
    let timedOut = false
    let forceKill
    const stop = () => {
      if (!child.pid || forceKill) return
      const kill = (sig) => {
        try { process.kill(-child.pid, sig) } catch (error) { if (error.code !== 'ESRCH') throw error }
      }
      kill('SIGTERM')
      forceKill = setTimeout(() => kill('SIGKILL'), 2000)
    }
    const timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    const finish = () => {
      clearTimeout(timer)
      clearTimeout(forceKill)
      signal.removeEventListener('abort', stop)
    }
    child.once('error', (error) => { finish(); reject(error) })
    child.once('close', (code, childSignal) => {
      finish()
      resolve({ code, childSignal, timedOut, wallMs: Math.round(performance.now() - start) })
    })
  })
}

export async function runBenchmark({
  app = defaultApp, modelKeys = Object.keys(models), modeKeys = modes, taskIds = Object.keys(tasks),
  repeat = 1, timeoutMs = 180000, endpoint = ollama, signal = new AbortController().signal,
} = {}) {
  // The CLI always uses port 11434; a different loopback port is only for the integration test.
  if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/u.test(endpoint)) throw new Error('评测只允许 127.0.0.1 上的 Ollama')
  if (modeKeys.every((mode) => mode === 'lite') && taskIds.every((id) => tasks[id].changes)) {
    throw new Error('本地轻量现在只读；请选择 R01/R02，或用 default 跑写入题。')
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'local-lite-batch.')))
  console.log(`结果目录：${root}`)
  const home = join(root, 'dsh-home')
  const resources = join(realpathSync(app), 'Contents/Resources')
  const launcher = join(resources, 'runtime/cli/bin/dsh')
  const electron = join(resources, '../MacOS/DeepSeek Harness')
  const profile = join(home, 'profiles/headless')
  const plugin = join(profile, 'node_modules/@local/dsh-local-lite')
  const fakeHome = join(root, 'home')
  const temp = join(root, 'temp')
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin', LANG: 'en_US.UTF-8',
    HOME: fakeHome, TMPDIR: temp, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1', BENCH_RESOURCES: resources }
  mkdirSync(fakeHome)
  mkdirSync(temp)
  mkdirSync(plugin, { recursive: true })
  const version = execFileSync(launcher, ['--version'], { env, cwd: root, encoding: 'utf8', timeout: 10000 }).trim()
  if (version !== runtimeVersion) throw new Error(`目前只验证过 Desktop ${runtimeVersion}；检测到 ${version}`)
  const installed = await getJson(endpoint, '/api/tags', signal)
  const serving = await getJson(endpoint, '/api/version', signal)
  const inventory = modelKeys.map((key) => {
    const model = models[key]
    const item = installed.models?.find((m) => m.name === model.id)
    if (!item?.digest || !(item.size > 0) || item.remote_model || item.remote_host) {
      throw new Error(`本地 Ollama 未找到可用权重：${model.id}（未下载，也不会请求云端）`)
    }
    return { key, ...model, digest: item.digest, quantization: item.details?.quantization_level ?? null }
  })
  const digest = createHash('sha256')
  for (const name of liteFiles) {
    const source = readFileSync(join(here, '..', name))
    digest.update(name + '\0').update(source).update('\0')
    writeFileSync(join(plugin, name), source)
  }
  const hook = join(profile, 'bench-hook.mjs')
  copyFileSync(join(here, 'dsh-hook.mjs'), hook)
  writeJson(join(root, 'run.json'), { runtimeVersion: version, ollamaVersion: serving.version, inventory, modes: modeKeys,
    tasks: taskIds, repeat, timeoutMs, maxTokens, localLiteSha256: digest.digest('hex'),
    taskSuiteSha256: createHash('sha256').update(readFileSync(join(here, 'tasks.mjs'))).digest('hex'),
    baseline: 'headless-fs', usageSource: 'DSH provider usage; input includes cache read/write', endpoint })
  const results = []
  for (let attempt = 1; attempt <= repeat; attempt++) {
    for (const [modelIndex, modelKey] of modelKeys.entries()) {
      for (const [taskIndex, taskId] of taskIds.entries()) {
        const order = (attempt + modelIndex + taskIndex) % 2 === 1 ? modeKeys : [...modeKeys].reverse()
        for (const mode of order) {
          signal.throwIfAborted()
          const task = tasks[taskId]
          // A write task cannot measure the read-only preset.
          if (mode === 'lite' && task.changes) continue
          const model = models[modelKey]
          const name = `${taskId}-${modelKey}-${mode}-r${attempt}`
          const trial = join(root, name)
          const workspace = join(trial, 'workspace')
          const hookTrace = join(trial, 'requests.jsonl')
          const patch = join(trial, 'profile.patch.yml')
          const writable = !!task.changes
          const permission = writable ? 'workspace-write' : 'read-only'
          mkdirSync(trial)
          prepareTask(workspace, task)
          writeFileSync(hookTrace, '')
          writeFileSync(join(trial, 'task.txt'), task.prompt + '\n')
          writeFileSync(patch, makePatch({ hook, model, writable, litePatch: join(plugin, 'cordis.patch.yml'), endpoint }))
          console.log(`运行 ${name} ...`)
          const outcome = await runProcess(electron, ['--expose-internals', join(here, 'desktop-boot.mjs'), '--profile', 'headless',
            '--patch', patch, '--json', '--permission-mode', permission, '--approval-policy', 'never', task.prompt], {
            env: { ...env, BENCH_TRACE: hookTrace, BENCH_MODEL: model.id, BENCH_MODE: mode, DSH_PERMISSION_MODE: permission },
            cwd: workspace, trial, timeoutMs, signal,
          })
          const trace = jsonLines(readLog(hookTrace))
          const events = jsonLines(readLog(join(trial, 'events.jsonl')))
          const final = events.rows.findLast((row) => row.type === 'final')
          const setup = trace.rows.find((row) => row.type === 'setup')
          const blocked = trace.rows.find((row) => row.type === 'blocked')
          const request = trace.rows.find((row) => row.type === 'request' && row.main === true)
          const setupOk = setup && setup.preset === (mode === 'lite' ? 'local-lite' : null) && setup.sandbox === permission
          const telemetryOk = !trace.malformed && !events.malformed && setupOk && request && !blocked
          const issues = []
          let status
          if (signal.aborted) status = 'interrupted'
          else if (outcome.timedOut && setupOk && !blocked) status = 'timeout'
          else if (!telemetryOk || !final || final.sessionId !== setup.sessionId) {
            status = 'infra-error'
            issues.push(blocked?.message ?? events.rows.find((row) => row.type === 'error')?.message ?? '缺少有效的启动、请求或结束事件；见 stderr.log')
          } else if (outcome.code !== 0 || final.reason?.kind !== 'completed') {
            status = 'agent-error'
            issues.push(final.reason?.error?.message ?? final.reason?.kind ?? '任务未正常结束')
          } else {
            issues.push(...gradeTask(workspace, task, final.text))
            status = issues.length ? 'fail' : 'pass'
          }
          const active = !signal.aborted && await getJson(endpoint, '/api/ps', signal).catch(() => null)
          const observed = active?.models?.find((row) => row.name === model.id)
          const result = { name, task: taskId, model: modelKey, mode, attempt, status, issues, sessionId: setup?.sessionId,
            firstTools: request?.tools ?? null, ...trialMetrics(trace.rows), toolCalls: events.rows.filter((row) => row.type === 'tool_call').length,
            observedOllamaContext: observed?.context_length ?? null, ...outcome }
          results.push(result)
          writeJson(join(trial, 'result.json'), result)
          appendFileSync(join(root, 'results.jsonl'), JSON.stringify(result) + '\n')
          writeJson(join(root, 'summary.json'), summarize(results))
          console.log(`  ${status}${issues.length ? `：${issues[0]}` : ''}`)
          if (status === 'infra-error') throw new Error(`批跑因评测配置或运行环境异常停止。日志：${trial}`)
          signal.throwIfAborted()
        }
      }
    }
  }
  console.table(summarize(results), ['combination', 'passed', 'valid', 'timeout', 'firstInputP50', 'totalInputP50', 'turnMsP50'])
  console.log(`报告：${join(root, 'summary.json')}`)
  return { root, results }
}

function selection(items, allowed, flag) {
  if (!items.length) return allowed
  if (new Set(items).size !== items.length || items.some((value) => !allowed.includes(value))) {
    throw new Error(`${flag} 可用值：${allowed.join(', ')}（不能重复）`)
  }
  return items
}

async function cli() {
  const { values } = parseArgs({ options: {
    help: { type: 'boolean', short: 'h' }, smoke: { type: 'boolean' }, app: { type: 'string' },
    model: { type: 'string', multiple: true, default: [] }, mode: { type: 'string', multiple: true, default: [] },
    task: { type: 'string', multiple: true, default: [] }, repeat: { type: 'string', default: '1' },
    timeout: { type: 'string', default: '180' },
  } })
  if (values.help) {
    console.log(`用法：node local-lite/bench/run.mjs [--smoke] [--model qwen|mimo] [--mode default|lite]\n  [--task R01|W01|R02|W02] [--repeat 次数] [--timeout 秒] [--app /path/to/DeepSeek\\ Harness.app]\n默认每模型 6 组：default 跑 4 题，lite 只跑 2 道只读题；--smoke 仅选 R01、W01。--model/--mode/--task 可重复传入。`)
    return
  }
  if (process.platform !== 'darwin') throw new Error('当前 runner 只支持 macOS 的 DSH Desktop')
  const repeat = Number(values.repeat)
  const timeout = Number(values.timeout)
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) throw new Error('--repeat 必须是 1 到 20 的整数')
  if (!Number.isInteger(timeout) || timeout < 5 || timeout > 3600) throw new Error('--timeout 必须是 5 到 3600 秒的整数')
  if (values.smoke && values.task.length) throw new Error('--smoke 与 --task 不可同用')
  const controller = new AbortController()
  const cancel = () => controller.abort(new Error('批跑已取消，已完成结果仍保留。'))
  process.on('SIGINT', cancel)
  process.on('SIGTERM', cancel)
  try {
    await runBenchmark({ app: values.app, repeat, timeoutMs: timeout * 1000, signal: controller.signal,
      modelKeys: selection(values.model, Object.keys(models), '--model'),
      modeKeys: selection(values.mode, modes, '--mode'),
      taskIds: values.smoke ? ['R01', 'W01'] : selection(values.task, Object.keys(tasks), '--task') })
  } finally {
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
    if (controller.signal.aborted) process.exitCode = 130
  }
}

if (import.meta.main) cli().catch((error) => { console.error(error.message); process.exitCode ||= 1 })
