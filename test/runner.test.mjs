import test from 'node:test'
import assert from 'node:assert/strict'
import { createRunner } from '../lib/runner.js'
import { createLog } from '../lib/log.js'

function setup(levelList, overrides = {}) {
  const calls = []
  const fif = {
    taskList: async () => ({ user: {}, tasks: [{ id: 1 }, { id: 2 }] }),
    taskDetail: async id => {
      calls.push('task ' + id)
      return { units: [{ id: 3 }, { id: 4 }] }
    },
    unitInfo: async id => {
      calls.push('unit ' + id)
      return { levelList }
    },
    describeLevel: async level => ({ segments: [], questions: [], ...level }),
    ...overrides,
  }
  const listening = { solve: async ({ level }) => {
    calls.push('level ' + level.levelId)
    return { ok: true }
  } }
  const runner = createRunner({ fif, listening, config: { targetScore: 60, maxLevels: 1 }, log: createLog() })
  return { runner, calls }
}

test('跳过不算完成或占用限额，达到上限后不再请求其他任务或单元', async () => {
  const { runner, calls } = setup([
    ...Array.from({ length: 45 }, () => ({ levelScore: 60 })),
    { kind: 'reading' }, { kind: 'listening', levelId: 7 },
  ])
  assert.ok(runner.start().started)
  assert.equal(runner.start().started, false)
  await runner.wait()
  const s = runner.status()
  assert.deepEqual(calls, ['task 1', 'unit 3', 'level 7'])
  assert.deepEqual([s.phase, s.totalLevels, s.done, s.failed, s.skipped, s.results.length], ['done', 47, 1, 0, 46, 40])
})

test('任务参数不合法时不执行，失败后下一次运行清空计数', async () => {
  const { runner, calls } = setup([{}], { describeLevel: async () => { throw Error('不可用') } })
  for (const args of [{ mode: 'other' }, { taskId: '' }, { taskId: null }]) {
    assert.equal(runner.start(args).started, false)
  }
  assert.deepEqual(calls, [])
  runner.start({ taskId: '2' })
  await runner.wait()
  assert.equal(runner.status().failed, 1)
  assert.equal(runner.status().phase, 'failed')
  runner.start({ taskId: 'missing' })
  await runner.wait()
  assert.equal(runner.status().failed, 0)
  assert.match(runner.status().error, /未找到任务/)
  assert.deepEqual(calls, ['task 2', 'unit 3'])
})

test('读取关卡时请求停止，不再进入执行阶段', async () => {
  const { runner, calls } = setup([{}], { describeLevel: async () => {
    runner.stop()
    return { kind: 'listening', questions: [], segments: [] }
  } })
  runner.start()
  await runner.wait()
  assert.equal(runner.status().phase, 'stopped')
  assert.equal(runner.status().current, null)
  assert.deepEqual(calls, ['task 1', 'unit 3'])
})

test('等待超时不取消任务，未超时则在完成时立即返回', async () => {
  let finish
  const taskList = new Promise(resolve => { finish = resolve })
  const { runner } = setup([], { taskList: () => taskList })
  runner.start()
  await runner.wait(5)
  assert.equal(runner.status().running, true)
  const completed = runner.wait(30_000)
  finish({ tasks: [{ id: 1 }] })
  await completed
  assert.equal(runner.status().phase, 'done')
})
