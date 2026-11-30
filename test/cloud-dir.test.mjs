/**
 * 云备份目录只跟注册表里的 OneDrive 走。空的就停，不许退回用户目录下的同名文件夹。
 */
import assert from 'node:assert'
import path from 'node:path'
import { cloudBackupDir, readOneDriveUserFolder } from '../scripts/lib/cloud-dir.mjs'

assert.equal(cloudBackupDir('D:\\OneDrive'), path.join('D:\\OneDrive', '小汐备份'))
assert.throws(() => cloudBackupDir(''), /UserFolder/)
assert.throws(() => cloudBackupDir('   '), /UserFolder/)

const folder = readOneDriveUserFolder(() => '    UserFolder    REG_SZ    D:\\OneDrive\r\n')
assert.equal(folder, 'D:\\OneDrive')
assert.equal(readOneDriveUserFolder(() => { throw new Error('no key') }), '')
assert.equal(readOneDriveUserFolder(() => 'no value here'), '')
console.log('通过 6 / 6')
