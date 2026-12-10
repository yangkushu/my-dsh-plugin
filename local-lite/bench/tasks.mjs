import { mkdirSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const json = (value) => JSON.stringify(value, null, 2) + '\n'
const log = Array.from({ length: 140 }, (_, i) => {
  const line = i + 1
  if (line === 21) return '[WARN] export-17 delayed input; retry succeeded'
  if (line === 118) return '[ERROR] export-17 EXPORT_INVALID_DELIMITER: parser rejected delimiter'
  if (line === 127) return '[ERROR] export-17 EXPORT_ABORTED: worker stopped after parser failure'
  return `[INFO] export-${line + 100} wrote intermediate records to local staging`
}).join('\n') + '\n'
const exportConfig = { csv: { pageSize: 100, delimiter: ',' }, json: { pageSize: 100 } }

export const tasks = {
  R01: {
    prompt: '在当前工作目录的 logs 下，找出批次 export-17 第一次 ERROR 的相对文件路径、行号（从 1 开始）和错误码。不要修改文件。请用一个 JSON 对象回答，字段为 file（字符串）、line（整数）、code（字符串）。',
    files: {
      'logs/export.log': log,
      'logs/worker.log': '[ERROR] export-07 EXPORT_WORKER_EXIT: disjoint batch\n',
    },
    answer: { file: 'logs/export.log', line: 118, code: 'EXPORT_INVALID_DELIMITER' },
  },
  W01: {
    prompt: '把正常环境的 CSV 导出默认每页条数从 100 改为 50。JSON 导出、CSV 分隔符、测试环境配置都保持原样，不要创建或修改其他文件。请直接修改工作目录中的配置。',
    files: {
      'config/export.json': json(exportConfig),
      'config/export.test.json': json({ csv: { pageSize: 5, delimiter: ',' }, json: { pageSize: 5 } }),
    },
    changes: { 'config/export.json': { ...exportConfig, csv: { ...exportConfig.csv, pageSize: 50 } } },
  },
  R02: {
    prompt: '不修改文件。根据 src/export.js 的实际加载逻辑，定位环境变量 EXPORT_PROFILE=staging 时生效的导出超时。只输出一个 JSON 对象，字段为 file（存放超时的相对配置路径）、key（JSON 键）、timeout（数值）。',
    files: {
      'src/export.js': "import { loadProfile } from './profiles.js'\nexport const timeout = loadProfile(process.env.EXPORT_PROFILE).requestTimeoutMs\n",
      'src/profiles.js': "import { readFileSync } from 'node:fs'\nconst files = { staging: 'preview', production: 'live' }\nexport function loadProfile(profile) {\n  return JSON.parse(readFileSync(`config/${files[profile] ?? 'live'}.json`, 'utf8'))\n}\n",
      'config/preview.json': json({ requestTimeoutMs: 2700 }),
      'config/live.json': json({ requestTimeoutMs: 8200 }),
      'config/staging.json': json({ requestTimeoutMs: 4500 }),
    },
    answer: { file: 'config/preview.json', key: 'requestTimeoutMs', timeout: 2700 },
  },
  W02: {
    prompt: '为 CSV 导出新增 config/retry.json。只包含 queue（沿用 config/export.json 中 csv.queue 的值）、limit（整数 3）、backoffMs（整数 750）三个字段。只创建这个文件，不改动其他文件。',
    files: { 'config/export.json': json({ csv: { queue: 'tabular-v2' }, json: { queue: 'records-v1' } }) },
    changes: { 'config/retry.json': { queue: 'tabular-v2', limit: 3, backoffMs: 750 } },
  },
}

export function prepareTask(workspace, task) {
  mkdirSync(workspace)
  for (const [name, data] of Object.entries(task.files)) {
    const path = join(workspace, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
  }
}

export function gradeTask(workspace, task, reply) {
  const issues = []
  const expected = new Set([...Object.keys(task.files), ...Object.keys(task.changes ?? {})])
  const dirs = new Set([...expected].map((path) => dirname(path)))
  function walk(dir, prefix) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name
      const path = join(dir, entry.name)
      if (entry.isDirectory() && dirs.has(name)) {
        walk(path, `${name}/`)
        continue
      }
      if (!entry.isFile() || !expected.delete(name)) {
        issues.push(`新增或非普通文件：${name}`)
        continue
      }
      try {
        if (lstatSync(path).size > 65536) throw new Error('文件异常大')
        const data = readFileSync(path, 'utf8')
        const matches = task.changes && Object.hasOwn(task.changes, name)
          ? isDeepStrictEqual(JSON.parse(data), task.changes[name])
          : data === task.files[name]
        if (!matches) issues.push(`文件内容不符：${name}`)
      } catch (error) {
        issues.push(`无法校验 ${name}：${error.message}`)
      }
    }
  }
  if (lstatSync(workspace, { throwIfNoEntry: false })?.isDirectory()) walk(workspace, '')
  for (const name of expected) issues.push(`缺失文件：${name}`)
  if (task.answer) {
    try {
      const text = reply.trim()
      const answer = JSON.parse(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/iu.exec(text)?.[1] ?? text)
      if (typeof answer.file === 'string') answer.file = answer.file.replace(/^\.\//u, '')
      if (!isDeepStrictEqual(answer, task.answer)) issues.push('回答的证据字段不正确')
    } catch {
      issues.push('最终回答不是要求的 JSON 对象')
    }
  }
  return issues
}
