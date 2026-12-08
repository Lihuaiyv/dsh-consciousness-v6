// 只读体检：门禁清单完整性（2026-12-08 整理时新增，不接进总门禁）
//   - 清单里登记的文件必须存在（缺 = FAIL）
//   - expect 必须是正整数（坏 = FAIL）
//   - 磁盘上的 test/*.test.mjs 有多少没单独登记（只报告、不判红：exam-* 由 run-inline 聚合跑，
//     其余是其它功能的历史测试，分类要单独一轮，不在这个脚本里凭感觉加）
// 运行：node scripts/check-gate-manifest.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'test', 'gate-counts.json'), 'utf8'))
const files = manifest.files || []
const listed = new Set(files.map((f) => f.file))

const missing = files.filter((f) => !fs.existsSync(path.join(root, f.file)))
const badExpect = files.filter((f) => !(Number.isInteger(f.expect) && f.expect > 0))

const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== '_retired') walk(p, out) }
    else if (/\.test\.mjs$/.test(e.name)) out.push(path.relative(root, p).replace(/\\/g, '/'))
  }
  return out
}
const onDisk = walk(path.join(root, 'test'))
const unlisted = onDisk.filter((f) => !listed.has(f))
const exam = unlisted.filter((f) => /\/exam-/.test(f))

console.log('清单条目:', files.length, '| 登记但文件不存在:', missing.length, '| expect 非正整数:', badExpect.length)
for (const m of missing) console.log('  MISSING', m.file)
for (const b of badExpect) console.log('  BAD', b.file, b.expect)
console.log('磁盘测试:', onDisk.length, '| 未单独登记:', unlisted.length, '（其中 exam-* 由 run-inline 聚合跑:', exam.length, '）')
console.log((missing.length === 0 && badExpect.length === 0 ? 'PASS' : 'FAIL') + ' 门禁清单可跑')
process.exit(missing.length === 0 && badExpect.length === 0 ? 0 : 1)
