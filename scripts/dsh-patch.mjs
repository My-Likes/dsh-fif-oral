// 仅修改安装脚本生成的标记块，保留用户配置、注释、BOM 和原有换行。
import { copyFileSync, constants, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const plugin = fileURLToPath(new URL('../', import.meta.url))
const begin = '# >>> dsh-fif-oral'
const end = '# <<< dsh-fif-oral'
const toggle = '# fif-oral 开关：停用改 true，启用改 false。profile 的 patchReload=live 时保存即热生效。'
const disabledLine = /^(  disabled: +)(true|false)([ \t]*(?:#.*)?)$/

export function profileRoot(explicit) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return resolve(explicit || join(home, 'profiles', process.env.DSH_PROFILE || 'desktop'))
}

function editPatch(text, action) {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.slice(bom.length).split(/(?<=\n)/)
  const line = i => lines[i]?.trimEnd()
  const output = []
  let inside = false
  let insertAt, switchLines, disabled
  const invalid = () => { throw new Error('插件标记或开关不完整，请检查 cordis.patch.yml，未改动文件') }

  for (let i = 0; i < lines.length; i++) {
    if (line(i) === begin) {
      if (inside || insertAt !== undefined || line(i + 1) !== '- insert:' || line(i + 2) !== '    - id: fif-oral') invalid()
      inside = true
      if (action !== 'uninstall') output.push(lines[i])
    } else if (line(i)?.startsWith('# fif-oral 开关') && line(i + 1) === '- id: fif-oral') {
      // 1.1.0 的开关写在结束标记之后，多次安装可能留下多份，最后一份生效。
      const match = line(i + 2)?.match(disabledLine)
      if (!match) invalid()
      disabled = match[2]
      switchLines = lines.slice(i, i + 3)
      i += 2
      if (!inside && line(i + 1) === end) i++
    } else if (line(i) === end) {
      if (!inside) invalid()
      inside = false
      insertAt = output.length
    } else if (!inside || action !== 'uninstall') {
      output.push(lines[i])
    }
  }
  if (inside) invalid()
  if (action === 'uninstall') return { content: bom + output.join('') }
  if (action !== 'install' && (insertAt === undefined || !switchLines)) throw new Error('找不到开关，请先运行 scripts/install.ps1')
  if (action === 'status') return { content: text, disabled }

  if (insertAt === undefined) {
    const template = readFileSync(join(plugin, 'cordis.patch.yml'), 'utf8').trimEnd().replace(/\r?\n/g, eol)
    if (text && !text.endsWith('\n')) output.push(eol)
    output.push(begin + eol, template.slice(template.indexOf('- insert:')) + eol)
  }
  disabled = action === 'off' ? 'true' : action === 'on' ? 'false' : disabled || 'false'
  switchLines ??= [toggle + eol, '- id: fif-oral' + eol, '  disabled: false' + eol]
  switchLines[2] = switchLines[2].trimEnd().replace(disabledLine, '$1' + disabled + '$3') + eol
  output.splice(insertAt ?? output.length, 0, ...switchLines, end + eol)
  return { content: bom + output.join(''), disabled }
}

function writePatch(path, content) {
  try {
    copyFileSync(path, path + '.bak-fif-oral', constants.COPYFILE_EXCL)
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
  }
  const tmp = path + '.' + process.pid + '.tmp'
  writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 })
  try {
    renameSync(tmp, path)
  } catch (err) {
    unlinkSync(tmp)
    throw err
  }
}

export function updateProfile(root, action) {
  const path = realpathSync(join(root, 'cordis.patch.yml'))
  const text = readFileSync(path, 'utf8')
  const { content, disabled } = editPatch(text, action)
  const link = join(root, 'node_modules', 'dsh-fif-oral')
  const manageLink = action === 'install' || action === 'uninstall'
  const existing = manageLink && lstatSync(link, { throwIfNoEntry: false })
  if (existing && (!existing.isSymbolicLink() || realpathSync(link) !== realpathSync(plugin))) {
    throw new Error('已有同名目录或链接指向其他位置，未改动：' + link)
  }
  const create = action === 'install' && !existing
  if (create) {
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(plugin, link, 'junction')
  }
  try {
    if (text !== content) writePatch(path, content)
  } catch (err) {
    if (create) unlinkSync(link)
    throw err
  }
  if (action === 'uninstall' && existing) unlinkSync(link)
  return disabled === 'true'
}
