// 用本机 Chromium 验证页面复用与关闭。所有网页请求均在本地拦截。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createBrowserHost, H5_URL, LOGIN_URL } from '../lib/browser.js'

test('读取登录态保留登录页，只读取口语首页，卸载后释放 profile', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-browser-'))
  const launch = chromium.launchPersistentContext.bind(chromium)
  t.mock.method(chromium, 'launchPersistentContext', (dir, options) =>
    launch(dir, { ...options, executablePath: process.env.CHROMIUM_PATH, serviceWorkers: 'block' }))
  const host = createBrowserHost({ config: { profileDir, headless: true, channel: 'chromium' } })
  t.after(async () => {
    await host.dispose()
    await rm(profileDir, { force: true, recursive: true })
  })
  const ctx = await host.ensureContext()
  assert.equal(host.isAlive(), true)
  await ctx.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<input>' }))
  const login = ctx.pages()[0]
  await login.goto(LOGIN_URL + '?redirect=student-h5')
  await login.fill('input', 'still editing')
  await login.evaluate(() => localStorage.setItem('Authorization', 'wrong-origin'))
  assert.equal((await host.readAuth()).token, '')
  assert.equal(await login.inputValue('input'), 'still editing')
  const page = await host.ensureH5Page()
  assert.equal(page.url(), H5_URL)
  await page.evaluate(() => localStorage.setItem('Authorization', 'fixture'))
  assert.equal((await host.readAuth()).token, 'fixture')
  assert.equal(ctx.pages().length, 2)
  await host.close()
  assert.equal(host.isAlive(), false)
  const reopening = host.ensureContext()
  await host.dispose()
  await reopening
  assert.equal(host.isAlive(), false)
})
