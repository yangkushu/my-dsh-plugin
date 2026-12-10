export function jsonLines(text) {
  const rows = []
  let malformed = 0
  for (const line of text.split('\n').filter((line) => line.trim())) {
    try {
      const value = JSON.parse(line)
      if (value && typeof value.type === 'string') rows.push(value)
      else malformed++
    } catch {
      malformed++
    }
  }
  return { rows, malformed }
}

const count = (value) => Number.isSafeInteger(value) && value >= 0
export function trialMetrics(trace) {
  const main = trace.filter((row) => row.type === 'request' && row.main === true)
  const ends = new Map(trace.filter((row) => row.type === 'request/end').map((row) => [row.id, row]))
  const use = main.map(({ id }) => ends.get(id)?.usage)
  const input = use.map((usage) => {
    if (!count(usage?.inputTokens)) return null
    const n = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    return count(n) && n > 0 ? n : null // Ollama should always report nonzero prompt tokens.
  })
  const sum = (values) => values.length && values.every(count) ? values.reduce((a, b) => a + b, 0) : null
  const turnStart = trace.find((row) => row.type === 'turn/start')?.ms
  const turnEnd = trace.findLast((row) => row.type === 'turn/end')?.ms
  return {
    mainRequests: main.length,
    auxiliaryRequests: trace.filter((row) => row.type === 'request' && row.main === false).length,
    firstInputTokens: input[0] ?? null,
    totalInputTokens: sum(input),
    totalOutputTokens: sum(use.map((usage, i) => input[i] === null ? null : usage.outputTokens)),
    turnMs: Number.isFinite(turnStart) && Number.isFinite(turnEnd) ? Math.round(turnEnd - turnStart) : null,
  }
}

function median(numbers) {
  const values = numbers.filter(Number.isFinite).sort((a, b) => a - b)
  const middle = Math.floor(values.length / 2)
  return values.length === 0 ? null : values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2
}

export function summarize(results) {
  const groups = Map.groupBy(results, (row) => `${row.model}/${row.mode}`)
  return [...groups].map(([combination, rows]) => {
    const completed = rows.filter(({ status }) => status === 'pass' || status === 'fail')
    const passed = rows.filter(({ status }) => status === 'pass').length
    const failed = rows.filter(({ status }) => status === 'fail' || status === 'agent-error').length
    const timeout = rows.filter(({ status }) => status === 'timeout').length
    const valid = passed + failed + timeout
    return {
      combination, passed, valid, failed, timeout,
      infraError: rows.filter(({ status }) => status === 'infra-error').length,
      interrupted: rows.filter(({ status }) => status === 'interrupted').length,
      firstInputP50: median(completed.map((row) => row.firstInputTokens)),
      totalInputP50: median(completed.map((row) => row.totalInputTokens)),
      totalOutputP50: median(completed.map((row) => row.totalOutputTokens)),
      turnMsP50: median(completed.map((row) => row.turnMs)),
      completedForMetrics: completed.length,
      measuredUsage: completed.filter((row) => Number.isFinite(row.totalInputTokens)).length,
    }
  })
}