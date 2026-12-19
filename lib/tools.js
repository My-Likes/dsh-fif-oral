// Agent 工具注册：状态 / 登录 / 任务 / 探针 / 自动执行 / 日志。
import { renderTool, summaries } from './output.js'
import { describeError } from './log.js'
import { LOGIN_URL, H5_URL } from './browser.js'

const OUTPUT_OBJECT = { type: 'object', additionalProperties: true }

export function registerTools(deps) {
  const { ctx, config, log, browser, fif, ui, tts, runner } = deps

  function defineTool(name, description, parameters, run) {
    if (summaries[name]) {
      parameters.properties.full = { type: 'boolean', description: '显示完整详情' }
    }
    return {
      name,
      description,
      parameters,
      output: {
        schema: OUTPUT_OBJECT,
        render: (args, value) => renderTool(name, value, args?.full ?? (config.compactOutput === false)),
      },
      async execute(args, exec) {
        try {
          return await run(args || {}, exec)
        } catch (err) {
          throw new Error(`${name}: ${describeError(err)}`)
        }
      },
    }
  }

  function add(definition, label) {
    ctx.effect(() => ctx.tools.register(definition), `fif-oral.tools.${label}`)
  }

  add(
    defineTool(
      'fif_status',
      '查浏览器、登录、进度及近期日志。轮询用 progressOnly。',
      {
        type: 'object',
        properties: {
          progressOnly: { type: 'boolean', description: '只读本地进度，跳过登录检查' },
          waitSeconds: { type: 'integer', minimum: 0, maximum: 30, description: '最多等待任务结束的秒数，默认 0' },
        },
        additionalProperties: false,
      },
      async ({ progressOnly, waitSeconds }) => {
        if (waitSeconds > 0) await runner.wait(Math.min(waitSeconds, 30) * 1000)
        if (progressOnly) return { runner: runner.status() }
        const { auth, authOk, user } = await readLogin()
        return {
          browser: { alive: browser.isAlive(), channel: browser.channel, headless: config.headless, profile: config.profileDir },
          auth: auth ? { hasToken: Boolean(auth.token), ok: authOk, source: auth.source, error: auth.error } : null,
          user: user ? { userId: user.userId, name: user.realName || user.userName } : null,
          tts: { engine: config.engine, voice: config.voice, rate: config.rate },
          runner: runner.status(),
          log: log.tail(20),
        }
      },
    ),
    'status',
  )

  /** 读登录态；浏览器未启动时返回空值而不是抛错（fif_status 输出必须是合法 JSON）。 */
  async function readLogin() {
    if (!browser.isAlive()) return { auth: null, authOk: false, user: null }
    try {
      const auth = await browser.readAuth()
      if (!auth.token) return { auth, authOk: false, user: null }
      try {
        const user = await fif.userInfo()
        return { auth, authOk: true, user }
      } catch (err) {
        return { auth: { ...auth, error: describeError(err) }, authOk: false, user: null }
      }
    } catch (err) {
      return { auth: { error: describeError(err) }, authOk: false, user: null }
    }
  }

  add(
    defineTool(
      'fif_open',
      '打开 FiF 浏览器，首次手动登录后调用 fif_enter。',
      {
        type: 'object',
        properties: {
          page: { type: 'string', enum: ['login', 'h5'], description: '默认 login，h5 为口语首页' },
          headless: { type: 'boolean', description: '覆盖配置的 headless' },
        },
        additionalProperties: false,
      },
      async (args) => {
        if (args.headless !== undefined) config.headless = Boolean(args.headless)
        const ctx0 = await browser.ensureContext()
        const page = await ctx0.newPage()
        if (args.page === 'h5') {
          await page.goto(H5_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 })
        } else {
          await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 })
        }
        const { auth, authOk } = await readLogin()
        return {
          ok: true,
          pages: ctx0.pages().map((p) => p.url().split(/[?#]/)[0].slice(0, 160)).slice(0, 10),
          hasToken: Boolean(auth?.token),
          authenticated: authOk,
          hint: authOk ? '已登录' : '浏览器已打开，请在窗口里完成登录后调用 fif_status 确认',
        }
      },
    ),
    'open',
  )

  add(
    defineTool(
      'fif_enter',
      '手动登录后进入 FiF 口语系统并验证登录。',
      { type: 'object', properties: {}, additionalProperties: false },
      async () => {
        const ctx0 = await browser.ensureContext()
        const home = ctx0.pages().find((p) => !p.isClosed() && /home\.html|iplat\/html/.test(p.url())) || (await browser.ensureH5Page())
        if (!/home\.html|iplat\/html/.test(home.url())) {
          await home.goto('https://www.fifedu.com/iplat/html/home/home.html', { waitUntil: 'domcontentloaded', timeout: 60_000 })
        }
        let clicked = false
        try {
          const popupPromise = home.waitForEvent('popup', { timeout: 15_000 }).catch(() => null)
          await home.getByText('FiF口语训练系统', { exact: true }).first().click({ timeout: 8000 })
          clicked = true
          const popup = await popupPromise
          const target = popup || (await browser.ensureH5Page())
          await target.waitForLoadState('domcontentloaded').catch(() => {})
          await target.waitForTimeout(2500)
          if (popup) await popup.close().catch(() => {})
        } catch (err) {
          log.warn(`点击应用入口失败：${describeError(err)}`)
        }
        const { auth, authOk } = await readLogin()
        return { ok: authOk, clicked, hasToken: Boolean(auth?.token), hint: authOk ? '已登录' : auth?.error || '请手动点开「FiF口语训练系统」后再调 fif_status' }
      },
    ),
    'enter',
  )

  add(
    defineTool(
      'fif_login',
      '用账号密码登录 FiF 口语系统。',
      {
        type: 'object',
        properties: {
          user: { type: 'string', description: '登录账号（学校缩写+学号）' },
          pass: { type: 'string', description: '密码' },
        },
        required: ['user', 'pass'],
        additionalProperties: false,
      },
      async (args) => {
        const loginCtx = await browser.ensureContext()
        const page = await loginCtx.newPage()
        await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 })
        await page.fill('input[name="user"]', String(args.user))
        await page.fill('input[name="pass"]', String(args.pass))
        await page.getByRole('button', { name: '登录' }).click().catch(() => {})
        await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => {})
        await page.waitForTimeout(2500)

        let token = ''
        let source = ''
        try {
          const popupPromise = page.waitForEvent('popup', { timeout: 15_000 }).catch(() => null)
          await page.getByText('FiF口语训练系统', { exact: true }).first().click({ timeout: 8000 }).catch(() => {})
          const popup = await popupPromise
          const target = popup || (await browser.ensureH5Page())
          await target.waitForLoadState('domcontentloaded').catch(() => {})
          await target.waitForTimeout(2000)
          token = await target.evaluate(() => localStorage.getItem('Authorization') || '')
          source = await target.evaluate(() => localStorage.getItem('source') || '')
          if (popup) await popup.close().catch(() => {})
        } catch (err) {
          log.warn(`点击应用入口失败：${describeError(err)}`)
        }
        if (!token) {
          const h5 = await browser.ensureH5Page()
          token = await h5.evaluate(() => localStorage.getItem('Authorization') || '')
          source = await h5.evaluate(() => localStorage.getItem('source') || '')
        }
        await page.close().catch(() => {})
        if (!token) return { ok: false, reason: '登录后没有拿到 Authorization，请用 fif_open 手动登录一次' }
        const user = await fif.userInfo()
        return { ok: true, userId: user.userId, name: user.realName || user.userName, hasToken: true, source }
      },
    ),
    'login',
  )

  add(
    defineTool(
      'fif_tasks',
      '列出 FiF 教师任务及进度、截止时间。',
      {
        type: 'object',
        properties: {
          status: { type: 'integer', description: '1 进行中（默认），其他数值按平台口径' },
        },
        additionalProperties: false,
      },
      async (args) => {
        const { user, tasks } = await fif.taskList(args.status ?? 1, 1)
        return {
          user: { userId: user.userId, name: user.realName || user.userName },
          tasks: tasks.map((t) => ({
            id: t.id,
            taskId: t.taskId,
            name: t.taskName || t.name,
            progress: t.finishRate ?? t.progress ?? null,
            endTime: t.endTime ?? t.finishTime ?? null,
            raw: t,
          })),
        }
      },
    ),
    'tasks',
  )

  add(
    defineTool(
      'fif_task',
      '查任务单元、关卡、分数和题型。full 含文本预览。',
      {
        type: 'object',
        properties: { taskId: { type: 'string', description: '任务 id（来自 fif_tasks）' } },
        required: ['taskId'],
        additionalProperties: false,
      },
      async (args) => {
        const { units } = await fif.taskDetail(args.taskId)
        const out = []
        for (const unit of units) {
          const info = await fif.unitInfo(unit.unitid || unit.unitId || unit.id, args.taskId)
          const levels = []
          for (const level of info.levelList || []) {
            let detail = null
            try {
              detail = await fif.describeLevel(level)
            } catch (err) {
              detail = { error: describeError(err) }
            }
            levels.push({
              levelId: level.levelId,
              name: level.levelName,
              score: level.levelScore,
              kind: detail?.kind,
              segments: detail?.segments?.length ?? null,
              questions: detail?.questions?.length ?? null,
              preview: detail?.segments?.slice(0, 2) || null,
              error: detail?.error,
            })
          }
          out.push({ unit: unit.unitName, unitId: unit.unitid || unit.unitId || unit.id, levels })
        }
        return { taskId: args.taskId, units: out }
      },
    ),
    'task',
  )

  add(
    defineTool(
      'fif_probe',
      '调试关卡页面，返回控件、文本和题目原始数据。',
      {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '任务 id' },
          unitId: { type: 'string', description: '单元 id' },
          levelId: { type: 'string', description: '关卡 id（gId）' },
          screenshot: { type: 'boolean', description: '是否截图并返回路径' },
          start: { type: 'boolean', description: '是否自动点「挑战 → 开始挑战」（默认 false）' },
        },
        required: ['taskId', 'unitId', 'levelId'],
        additionalProperties: false,
      },
      async (args) => {
        const user = await fif.userInfo()
        const page = await ui.openTest({
          userId: user.userId,
          taskId: args.taskId,
          unitId: args.unitId,
          levelId: args.levelId,
        })
        try {
          const before = await ui.snapshot(page)
          let started = null
          if (args.start) {
            let frame = ui.pickFrame(page)
            await ui.clickTab(frame, ['挑战'])
            await new Promise((r) => setTimeout(r, 1200))
            frame = ui.pickFrame(page)
            started = await ui.clickButton(frame, ['开始挑战', '开始答题', '开始'])
            await new Promise((r) => setTimeout(r, 3000))
          }
          const after = await ui.snapshot(page)
          const shot = args.screenshot ? await ui.screenshot(page, `${config.workDir}/probe-${args.levelId}-${Date.now()}.png`) : null
          let levelInfo = null
          try {
            levelInfo = await fif.levelInfo(args.levelId)
          } catch (err) {
            levelInfo = { error: describeError(err) }
          }
          return { started, before, after, screenshot: shot, levelInfo }
        } finally {
          await page.close().catch(() => {})
        }
      },
    ),
    'probe',
  )

  add(
    defineTool(
      'fif_run',
      '后台执行 FiF 任务并提交。默认只做听力，朗读使用 TTS。用 fif_status 查进度。',
      {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['all', 'listening', 'reading'], description: 'listening 听力，reading 朗读，all 两者' },
          taskId: { type: 'string', description: '只跑指定任务；省略则跑所有进行中任务' },
        },
        additionalProperties: false,
      },
      async (args) => {
        await browser.ensureContext()
        const { auth, authOk } = await readLogin()
        if (!authOk) return { started: false, reason: auth?.error || '未登录，请先 fif_open 手动登录或 fif_login' }
        return runner.start({ mode: args.mode, taskId: args.taskId })
      },
    ),
    'run',
  )

  add(
    defineTool(
      'fif_stop',
      '当前关卡结束后停止。',
      { type: 'object', properties: {}, additionalProperties: false },
      async () => {
        runner.stop()
        return { ok: true, status: runner.status() }
      },
    ),
    'stop',
  )

  add(
    defineTool(
      'fif_log',
      '查看 FiF 运行日志。',
      {
        type: 'object',
        properties: { tail: { type: 'integer', description: '返回条数，默认 80' } },
        additionalProperties: false,
      },
      async (args) => ({ lines: log.tail(args.tail || 80) }),
    ),
    'log',
  )

  add(
    defineTool(
      'fif_voices',
      '查看 TTS 可用音色。',
      { type: 'object', properties: {}, additionalProperties: false },
      async () => ({ voices: await tts.listVoices() }),
    ),
    'voices',
  )

  add(
    defineTool(
      'fif_doctor',
      '检查浏览器、登录和 TTS。MiniMax 探测可能计费。',
      { type: 'object', properties: {}, additionalProperties: false },
      async () => {
        const ttsInfo = await tts.doctor()
        const { auth, authOk } = await readLogin()
        return {
          // 只做听力不依赖 TTS，所以 ok 只看登录态；TTS 探测结果单独看 tts 字段
          ok: authOk,
          browser: { alive: browser.isAlive(), channel: browser.channel, profile: config.profileDir },
          tts: ttsInfo,
          login: { ok: authOk, error: auth?.error },
          dataDir: config.dataDir,
          ffmpeg: '不需要',
        }
      },
    ),
    'doctor',
  )

  add(
    defineTool(
      'fif_close',
      '停止任务并关闭 FiF 浏览器。',
      { type: 'object', properties: {}, additionalProperties: false },
      async () => {
        runner.stop()
        await browser.close(runner.wait())
        return { ok: true }
      },
    ),
    'close',
  )
}
