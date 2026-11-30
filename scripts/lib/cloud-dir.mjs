// OneDrive 的同步根只认注册表。用户目录下同名的 OneDrive 文件夹
// 可能是脚本自己 mkdir 出来的，文件放进去不会上云。
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const PERSONAL = 'HKCU\\Software\\Microsoft\\OneDrive\\Accounts\\Personal'

export function cloudBackupDir(userFolder) {
  const root = String(userFolder || '').trim()
  if (!root) throw new Error('没有登录的 OneDrive（注册表里没有 UserFolder），不在用户目录下另建文件夹')
  return path.join(root, '小汐备份')
}

/** @param {(cmd: string, args: string[], opts: object) => string} [execFile] */
export function readOneDriveUserFolder(execFile = execFileSync) {
  let out = ''
  try {
    out = execFile('reg.exe', ['query', PERSONAL, '/v', 'UserFolder'], { encoding: 'utf8' })
  } catch {
    return ''
  }
  const m = String(out).match(/REG_SZ\s+(.+)\s*$/m)
  return m ? m[1].trim() : ''
}
