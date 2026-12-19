import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { updateProfile } from '../scripts/dsh-patch.mjs'

function fixture(t, original) {
  const home = mkdtempSync(join(tmpdir(), 'dsh test-'))
  t.after(() => rmSync(home, { force: true, recursive: true }))
  const root = join(home, 'profiles', 'desktop')
  mkdirSync(root, { recursive: true })
  const path = join(root, 'cordis.patch.yml')
  writeFileSync(path, original)
  const read = () => readFileSync(path, 'utf8')
  const link = join(root, 'node_modules', 'dsh-fif-oral')
  const run = (script, ...args) => execFileSync(process.execPath, ['scripts/' + script + '.mjs', ...args], {
    env: { ...process.env, DSH_HOME: home, DSH_PROFILE: '' }, encoding: 'utf8',
  })
  return { root, path, read, link, run }
}

test('安装、开关共享 desktop，重装保留停用状态和用户配置，卸载只移除插件', t => {
  const original = '\uFEFF# 保留\r\n- id: another\r\n  disabled: false\r\n'
  const { path, read, link, run } = fixture(t, original)
  run('install', 'install')
  assert.equal(realpathSync(link), realpathSync(resolve('.')))
  assert.doesNotMatch(read(), /(?<!\r)\n/)
  writeFileSync(path, read().replace('targetScore: 60', 'targetScore: 88') + '# after\r\n')
  run('toggle', 'off')
  const off = read()
  assert.match(off, /disabled: true/)
  assert.match(run('toggle'), /停用/)
  run('install', 'install')
  assert.equal(read(), off)
  run('toggle', 'on')
  assert.equal(read(), off.replace('disabled: true', 'disabled: false'))
  assert.equal(readFileSync(path + '.bak-fif-oral', 'utf8'), original)
  run('install', 'uninstall')
  assert.equal(read(), original + '# after\r\n')
  assert.equal(existsSync(link), false)
})

test('旧版多个开关只保留最后的有效值，移除多余结束标记', t => {
  const prefix = '# fif-oral 开关：停用改 true\n- id: fif-oral\n  disabled: '
  const old = '# >>> dsh-fif-oral\n- insert:\n    - id: fif-oral\n      name: dsh-fif-oral\n# <<< dsh-fif-oral\n'
  const { root, read } = fixture(t, prefix + 'false\n' + old + prefix + 'true\n# <<< dsh-fif-oral\n')
  assert.equal(updateProfile(root, 'install'), true)
  assert.equal(read().match(/disabled:/g).length, 1)
  assert.equal(read().match(/# <<</g).length, 1)
  assert.equal(updateProfile(root, 'on'), false)
  updateProfile(root, 'uninstall')
  assert.equal(read(), '')
})

test('标记缺失时拒绝截断后续配置', t => {
  const original = '# >>> dsh-fif-oral\n- insert:\n    - id: fif-oral\n- id: other\n'
  const { root, read, link } = fixture(t, original)
  for (const action of ['install', 'uninstall']) assert.throws(() => updateProfile(root, action), /不完整/)
  assert.equal(read(), original)
  assert.equal(existsSync(link), false)
})

test('不覆盖或删除已有同名目录', t => {
  const { root, read, link } = fixture(t, '# other')
  mkdirSync(link, { recursive: true })
  for (const action of ['install', 'uninstall']) assert.throws(() => updateProfile(root, action), /同名目录/)
  assert.ok(existsSync(link))
  assert.equal(read(), '# other')
})
