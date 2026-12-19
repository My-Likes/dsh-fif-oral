// 仅压缩发给模型的文本，工具的结构化返回值仍可供程序直接使用。
import { isDeepStrictEqual } from 'node:util'

const MAX_CHARS = 60_000

function compactRunner(runner) {
  const { results = [], ...summary } = runner
  const recent = results.slice(-3)
  // 较早的失败也要能被发现，避免连续成功把最后一条错误挤出摘要。
  const failure = results.findLast(r => !r.ok && !r.skipped)
  if (failure && !recent.includes(failure)) recent.unshift(failure)
  return {
    ...summary,
    results: recent.map(({ levelId, levelName, ok, skipped, reason, score, total, success, rounds, segments }) =>
      ({ levelId, levelName, ok, skipped, reason, score, total, success, rounds, segments })),
  }
}

export const summaries = {
  fif_status: ({ runner, log, ...info }) => ({
    ...info,
    runner: compactRunner(runner),
    log: log?.slice(-3),
  }),
  fif_run: value => value.status ? { ...value, status: compactRunner(value.status) } : value,
  fif_stop: value => ({ ...value, status: compactRunner(value.status) }),
  fif_tasks: value => ({ ...value, tasks: value.tasks.map(({ raw, ...task }) => task) }),
  fif_task: value => ({
    ...value,
    units: value.units.map(unit => ({
      ...unit,
      levels: unit.levels.map(({ preview, ...level }) => level),
    })),
  }),
  fif_probe: value => {
    const { before, after, ...other } = value
    if (!isDeepStrictEqual(before, after)) return value
    return { ...other, before, afterSameAsBefore: true }
  },
}

function boundedJson(value) {
  const text = JSON.stringify(value)
  if (text.length <= MAX_CHARS) return text
  // 将超长输出包装成有效 JSON，计入引号、反斜杠等字符二次转义的开销。
  let length = MAX_CHARS
  while (true) {
    const result = JSON.stringify({ truncated: true, totalChars: text.length, preview: text.slice(0, length) })
    if (result.length <= MAX_CHARS) return result
    length = Math.floor(length * (MAX_CHARS - 64) / result.length)
  }
}

export function renderTool(name, value, full) {
  const summarize = summaries[name]
  const output = summarize && !full ? summarize(value) : value
  return [{ type: 'text', text: boundedJson(output) }]
}
