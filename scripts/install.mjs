import { profileRoot, updateProfile } from './dsh-patch.mjs'

try {
  const [, , action, explicit] = process.argv
  if (!['install', 'uninstall'].includes(action)) throw new Error('用法：node scripts/install.mjs install|uninstall [ProfileRoot]')
  const root = profileRoot(explicit)
  updateProfile(root, action)
  console.log(`fif-oral ${action === 'install' ? '安装' : '卸载'}完成（${root}），重启 DSH 生效。`)
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
}
