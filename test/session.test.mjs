import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserHost } from '../lib/browser.js'
import { createFifClient } from '../lib/fif.js'
import { registerTools } from '../lib/tools.js'
import { createLog } from '../lib/log.js'

function session(status, body) {
  const tools = {}
  const ctx = { effect: fn => fn(), tools: { register: t => { tools[t.name] = t } } }
  const browser = {
    isAlive: () => true,
    channel: 'chrome',
    ensureContext: async () => ({}),
    ensureH5Page: async () => ({}),
    readAuth: async () => ({ token: 'private-token' }),
    request: async () => ({ status, body }),
  }
  const fif = createFifClient({ browser })
  const runner = { status: () => ({}), start: () => ({ started: true }) }
  registerTools({ ctx, browser, runner, config: {}, fif, log: createLog(), tts: { doctor: async () => ({}) } })
  return tools
}

test('本地存在失效令牌时体检失败，状态不泄露凭据，不启动后台任务', async () => {
  for (const code of [401, 200]) {
    const tools = session(code, { message: 'private-response' })
    const s = await tools.fif_status.execute()
    assert.equal(s.auth.hasToken, true)
    assert.equal(s.auth.ok, false)
    assert.ok(s.auth.error)
    assert.doesNotMatch(JSON.stringify(s), /private-/)
    assert.equal((await tools.fif_doctor.execute()).ok, false)
    assert.equal((await tools.fif_run.execute()).started, false)
  }
})

test('返回有效用户时报告已登录和实际浏览器通道', async () => {
  const tools = session(200, { data: { userId: 1 } })
  const s = await tools.fif_status.execute()
  assert.equal(s.auth.ok, true)
  assert.equal(s.browser.channel, 'chrome')
  assert.equal((await tools.fif_doctor.execute()).ok, true)
})

test('响应读取成功或抛错后都释放 Playwright 缓存', async () => {
  const host = createBrowserHost({ config: {} })
  let count = 0
  const response = { status: () => 200, text: async () => '{"ok":true}', dispose: async () => count++ }
  const page = { context: () => ({ request: { fetch: async () => response } }), evaluate: async () => ({}) }
  assert.deepEqual(await host.request(page, 'test'), { status: 200, body: { ok: true } })
  response.text = async () => { throw Error('断开') }
  await assert.rejects(host.request(page, 'test'), /断开/)
  assert.equal(count, 2)
})

test('关闭期间和插件卸载后阻止后台任务重新启动浏览器', async () => {
  const host = createBrowserHost({ config: {} })
  let finish
  const idle = new Promise(resolve => { finish = resolve })
  await host.close(idle)
  await assert.rejects(host.ensureContext(), /正在关闭/)
  finish()
  await host.dispose()
  await assert.rejects(host.ensureContext(), /停用/)
})

test('网络错误中隐藏令牌和 Playwright 请求头', async () => {
  const host = createBrowserHost({ config: {} })
  const request = { fetch: async () => { throw Error('断开 private-token\nCall log:\nAuthorization: Bearer private-token') } }
  const page = { context: () => ({ request }), evaluate: async () => ({ token: 'private-token' }) }
  await assert.rejects(host.request(page, 'test'), { message: '断开 [已隐藏]' })
})
