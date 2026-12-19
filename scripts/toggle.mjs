// dsh-fif-oral 启停开关（改 profile 的 cordis.patch.yml 里 id: fif-oral 覆盖行的 disabled 字段）。
// 用法：
//   node scripts/toggle.mjs off   停用
//   node scripts/toggle.mjs on    启用
//   node scripts/toggle.mjs       查看状态
// 可选环境变量：DSH_HOME（默认 ~/.dsh）、DSH_PROFILE（默认 web）。
// profile 的 patchReload=live 时保存即热生效，无需重启 DSH。
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const profile = process.env.DSH_PROFILE || 'web'
const patch = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', profile, 'cordis.patch.yml')
if (!existsSync(patch)) { console.error('找不到 ' + patch); process.exit(1) }
const text = readFileSync(patch, 'utf8')
const re = /(# fif-oral [^\n]*\n- id: fif-oral\n  disabled: )(true|false)/
const m = text.match(re)
if (!m) { console.error('找不到开关行（需先由 scripts/install.ps1 写入开关块）: ' + patch); process.exit(1) }
const current = m[2]
const action = (process.argv[2] || '').toLowerCase()
const write = (value) => writeFileSync(patch, text.replace(re, '$1' + value), 'utf8')

if (action === 'off') {
  if (current === 'true') { console.log('已经是停用状态'); process.exit(0) }
  write('true')
  console.log(`fif-oral 已停用（profile=${profile}，fif_* 工具即刻移除，浏览器随之关闭）`)
} else if (action === 'on') {
  if (current === 'false') { console.log('已经是启用状态'); process.exit(0) }
  write('false')
  console.log(`fif-oral 已启用（profile=${profile}，fif_* 工具即刻可用）`)
} else {
  console.log(`当前状态：${current === 'true' ? '停用' : '启用'}（profile=${profile}）`)
}