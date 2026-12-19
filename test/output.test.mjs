import test from 'node:test'
import assert from 'node:assert/strict'
import { registerTools } from '../lib/tools.js'
import { createLog } from '../lib/log.js'
import { resolveConfig } from '../lib/config.js'

const results = Array.from({ length: 10 }, (_, i) => ({
  levelId: i, ok: i !== 1, score: i !== 1 ? 100 : 0,
  ...(i === 1 ? { reason: '加载超时', snapshot: ['x'.repeat(2000)] } : { tail: 'x'.repeat(400) }),
}))

function setup(config = {}) {
  const tools = {}
  const ctx = { effect: f => f(), tools: { register: t => { tools[t.name] = t } } }
  const log = createLog()
  for (let i = 0; i < 20; i++) log.info('log ' + i)
  const runner = { status: () => ({ done: 9, failed: 1, totalLevels: 10, results }) }
  const browser = { isAlive: () => false }
  registerTools({ ctx, log, runner, browser, config: resolveConfig(config, '.') })
  return { tools, browser, runner }
}

const render = (tool, value, args = {}) => JSON.parse(tool.output.render(args, value)[0].text)

test('默认状态只显示最近 3 条及最近的失败，结构化结果不被修改', async () => {
  const { tools } = setup()
  const tool = tools.fif_status
  const data = await tool.execute()
  const original = JSON.stringify(data)
  const summary = render(tool, data)
  assert.equal(summary.runner.failed, 1)
  assert.equal(summary.runner.done, 9)
  assert.equal(summary.log.length, 3)
  assert.equal(summary.log.at(-1).msg, 'log 19')
  assert.deepEqual(summary.runner.results.map(r => r.levelId), [1, 7, 8, 9])
  assert.equal(summary.runner.results[0].reason, '加载超时')
  assert.equal(summary.runner.results[0].score, 0)
  assert.ok(JSON.stringify(summary).length < original.length / 2)
  assert.deepEqual(render(tool, data, { full: true }), JSON.parse(original))
  assert.equal(JSON.stringify(data), original)
  assert.equal(data.log.length, 20)
  for (const t of [tools.fif_run, tools.fif_stop]) {
    const value = { status: data.runner }
    assert.deepEqual(render(t, value).status, summary.runner)
    assert.deepEqual(render(t, value, { full: true }), value)
  }
  const denied = { started: false, reason: '未登录' }
  assert.deepEqual(render(tools.fif_run, denied), denied)
})

test('进度轮询不访问浏览器，等待时间有上限并读取等待后的状态', async () => {
  const { tools, browser, runner } = setup()
  browser.isAlive = () => assert.fail('不应访问浏览器')
  runner.wait = async ms => {
    assert.equal(ms, 30_000)
    runner.status = () => ({ running: false, results: [] })
  }
  const status = await tools.fif_status.execute({ progressOnly: true, waitSeconds: 100 })
  assert.deepEqual(status, { runner: { running: false, results: [] } })
  assert.deepEqual(render(tools.fif_status, status), status)
})

test('任务摘要保留 ID、分数和错误，按次或全局切回完整内容', () => {
  const { tools } = setup()
  const verbose = setup({ compactOutput: false }).tools
  const tasks = { tasks: [{ id: 1, taskId: '2', name: 'title', raw: { large: 'payload' } }] }
  const task = { units: [{ unitId: 3, levels: [{ levelId: 4, score: 0, error: '超时', preview: ['text'] }] }] }
  assert.deepEqual(render(tools.fif_tasks, tasks).tasks, [{ id: 1, taskId: '2', name: 'title' }])
  assert.deepEqual(render(tools.fif_task, task).units[0].levels, [{ levelId: 4, score: 0, error: '超时' }])
  for (const [name, data] of Object.entries({ fif_tasks: tasks, fif_task: task })) {
    assert.equal(tools[name].parameters.properties.full.type, 'boolean')
    assert.deepEqual(render(tools[name], data, { full: true }), data)
    assert.deepEqual(render(verbose[name], data), data)
    assert.deepEqual(render(verbose[name], data, { full: false }), render(tools[name], data))
  }
})

test('探针仅合并内容相同的快照', () => {
  const tool = setup().tools.fif_probe
  const data = { before: [{ text: 'A' }], after: [{ text: 'A' }] }
  assert.deepEqual(render(tool, data), { before: data.before, afterSameAsBefore: true })
  assert.deepEqual(render(tool, data, { full: true }), data)
  data.after[0].text = 'B'
  assert.deepEqual(render(tool, data), data)
})

test('超长输出仍是有效 JSON，含转义和表情时也不突破长度上限', () => {
  const tool = setup().tools.fif_log
  const small = { lines: [{ msg: '正常内容' }] }
  assert.deepEqual(render(tool, small), small)
  for (const ch of ['"', '中', '\n', '🌲']) {
    const value = { lines: [{ msg: ch.repeat(65_000) }] }
    const text = tool.output.render({}, value)[0].text
    assert.ok(text.length <= 60_000)
    const data = JSON.parse(text)
    assert.equal(data.truncated, true)
    assert.ok(data.preview.length > 10000)
    assert.ok(JSON.stringify(value).startsWith(data.preview))
    assert.equal(data.totalChars, JSON.stringify(value).length)
  }
})
