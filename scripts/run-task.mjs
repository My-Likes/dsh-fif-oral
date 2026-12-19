// 批量跑一个 task 的朗读关卡（需先启动 test/serve.mjs）：
//   node scripts/run-task.mjs <scripts.json>
// scripts.json 格式见 scripts/pause-scripts.example.json：taskId + levels[{name,unitId,levelId,segments[]}]。
// segments 里可写 <#0.25#> 这类停顿标记，由 TTS 引擎解释。
import { readFile } from 'node:fs/promises'

const file = process.argv[2]
if (!file) { console.error('用法: node scripts/run-task.mjs <scripts.json>'); process.exit(1) }
const scripts = JSON.parse(await readFile(file, 'utf8'))
if (!scripts.taskId || !Array.isArray(scripts.levels) || !scripts.levels.length) {
  console.error('scripts.json 需要 taskId 和非空 levels 数组'); process.exit(1)
}
const BASE = process.env.FIF_DEV_SERVER || 'http://127.0.0.1:8901'

async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(900_000),
  })
  const j = await res.json().catch(() => null)
  if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`)
  return j
}

for (const lv of scripts.levels) {
  const started = Date.now()
  const run = async () => {
    const j = await post('/solve', { taskId: scripts.taskId, unitId: lv.unitId, levelId: lv.levelId, segments: lv.segments })
    const r = j.result
    console.log(`${lv.name}: ok=${r.ok} total=${r.total ?? '-'} success=${r.success ?? '-'} rounds=${r.rounds ?? '-'} elapsed=${Math.round((Date.now() - started) / 1000)}s${r.reason ? ' reason=' + r.reason : ''}`)
    if (r.scoreText) console.log(`  ${String(r.scoreText).slice(0, 110)}`)
  }
  try {
    await run()
  } catch (err) {
    console.log(`${lv.name}: ERROR ${String(err.message || err).slice(0, 200)}`)
    try {
      // 平台网络抖动时重试一次
      await new Promise((r) => setTimeout(r, 10_000))
      await run()
    } catch (err2) {
      console.log(`${lv.name}: 重试仍失败 ${String(err2.message || err2).slice(0, 200)}`)
    }
  }
}
console.log('DONE')