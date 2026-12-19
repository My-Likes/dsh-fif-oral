// 后台 runner：串起"任务 → 单元 → 关卡 → 听力/朗读"，状态可轮询。
import { describeError, sleep } from './log.js'

export function createRunner({ fif, reading, listening, log, config }) {
  const state = {
    phase: 'idle',
    running: false,
    startedAt: 0,
    finishedAt: 0,
    current: null,
    results: [],
    done: 0,
    failed: 0,
    skipped: 0,
    error: '',
    stopped: false,
  }
  let active

  function status() {
    const { stopped, results, ...summary } = state
    return {
      ...summary,
      stopRequested: stopped,
      results: results.slice(),
      totalLevels: state.done + state.failed + state.skipped,
    }
  }

  function stop() {
    if (!state.running || state.stopped) return
    state.stopped = true
    log.warn('收到停止请求，当前关卡结束后停止')
  }

  function record(level, result) {
    const key = result.skipped ? 'skipped' : result.ok ? 'done' : 'failed'
    state[key]++
    state.results.push({ at: Date.now(), levelName: level.levelName, levelId: level.levelId, ...result })
    if (state.results.length > 40) state.results.shift()
    const got = result.score ?? result.total
    const label = { skipped: '跳过', done: '完成', failed: '未完成' }[key]
    log[result.ok ? 'info' : 'warn'](
      `关卡「${level.levelName}」→ ${label}${got != null ? `（${got} 分）` : ''}${result.reason ? `：${result.reason}` : ''}`,
    )
  }

  async function runLevel({ task, unit, user, level, mode }) {
    if (Number(level.levelScore || 0) >= config.targetScore) {
      return { ok: true, skipped: true, reason: `已达标(${level.levelScore})` }
    }
    const detail = await fif.describeLevel(level)
    if (state.stopped) return null
    log.step(`关卡「${detail.levelName}」题型=${detail.kind} 现有分数=${detail.score} 文本段=${detail.segments.length} 题=${detail.questions.length}`)
    if (mode !== 'all' && mode !== detail.kind) {
      return { ok: true, skipped: true, reason: `题型为 ${detail.kind}，当前模式为 ${mode}` }
    }
    if (detail.kind === 'listening') {
      return await listening.solve({ task, unit, user, level, qcontent: detail.qcontent })
    }
    if (detail.kind === 'reading') {
      return await reading.solve({ task, unit, user, level, segments: detail.segments })
    }
    return { ok: true, skipped: true, reason: '未知题型' }
  }

  async function runOnce({ taskId, mode = 'listening' }) {
    const { user, tasks } = await fif.taskList(1, 1)
    log.info(`进行中任务 ${tasks.length} 个`)
    if (!tasks.length) throw new Error('没有进行中的 AI 任务')

    const targets = taskId === undefined ? tasks : tasks.filter(t =>
      [t.id, t.taskId].some(id => id != null && String(id) === String(taskId)))
    if (!targets.length) throw new Error(`未找到任务 ${taskId}`)
    if (taskId !== undefined && targets.length > 1) throw new Error('任务 ID 匹配到多个任务，已取消执行')

    for (const task of targets) {
      if (state.stopped) return
      log.step(`任务「${task.taskName || task.name}」id=${task.id}`)
      const { units } = await fif.taskDetail(task.id)
      for (const unit of units) {
        if (state.stopped) return
        log.step(`单元「${unit.unitName}」`)
        const info = await fif.unitInfo(unit.unitid || unit.unitId || unit.id, task.taskId || task.id)
        for (const level of info.levelList || []) {
          if (state.stopped) return
          state.current = { taskId: task.id, taskName: task.taskName || task.name, unitName: unit.unitName, levelId: level.levelId, levelName: level.levelName }
          let result
          try {
            result = await runLevel({ task, unit, user, level, mode })
          } catch (err) {
            result = { ok: false, reason: describeError(err) }
          } finally {
            state.current = null
          }
          if (!result) return
          record(level, result)
          if (state.stopped || (config.maxLevels && state.done + state.failed >= config.maxLevels)) return
          if (!result.skipped) await sleep(1200)
        }
      }
    }
  }

  async function run(opts) {
    try {
      await runOnce(opts)
      state.phase = state.failed ? 'failed' : 'done'
      if (state.failed) state.error = `${state.failed} 个关卡未完成`
    } catch (err) {
      state.error = describeError(err)
      state.phase = 'failed'
      if (!state.stopped) log.error(`runner 失败：${state.error}`)
    } finally {
      if (state.stopped) state.phase = 'stopped'
      state.running = false
      state.current = null
      state.finishedAt = Date.now()
    }
  }

  function start(opts = {}) {
    if (state.running) return { started: false, reason: '已有任务在跑', status: status() }
    if (opts.mode !== undefined && !['listening', 'reading', 'all'].includes(opts.mode)) {
      return { started: false, reason: '无效的任务模式' }
    }
    if (opts.taskId !== undefined && (opts.taskId == null || !String(opts.taskId).trim())) {
      return { started: false, reason: '指定的 taskId 不能为空' }
    }
    Object.assign(state, {
      running: true, stopped: false, phase: 'running', startedAt: Date.now(), finishedAt: 0,
      error: '', results: [], done: 0, failed: 0, skipped: 0,
    })
    active = run(opts)
    return { started: true, status: status() }
  }

  // 不带超时的调用用于关闭浏览器，必须等当前任务完全退出。
  function wait(timeoutMs) {
    if (!state.running || !timeoutMs) return active
    let timer
    const timeout = new Promise(resolve => {
      timer = setTimeout(resolve, timeoutMs)
    })
    return Promise.race([active, timeout]).finally(() => clearTimeout(timer))
  }

  return { start, status, stop, wait }
}
