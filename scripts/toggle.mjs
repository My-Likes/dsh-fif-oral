import { profileRoot, updateProfile } from './dsh-patch.mjs'

try {
  const action = (process.argv[2] || 'status').toLowerCase()
  if (!['on', 'off', 'status'].includes(action)) throw new Error('用法：node scripts/toggle.mjs [on|off|status]')
  const root = profileRoot(process.argv[3])
  const disabled = updateProfile(root, action)
  console.log(`fif-oral 当前状态：${disabled ? '停用' : '启用'}（${root}）`)
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
}
