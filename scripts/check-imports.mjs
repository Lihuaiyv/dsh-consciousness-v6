/**
 * 导入卫生：不许留下空的具名导入。
 *
 * 括号里一个名字都不写的具名导入，模块还是会加载。
 * 旁边的 QQ 桥和 Harness 包都不这么写：要副作用就 `import './x.js'`，
 * 不用就删掉。空括号留着，以后没人敢动，依赖图也看不出谁真用了它。
 *
 * 只扫会进插件的源码和测试，不扫 node_modules / scratch。
 *
 * 用法：node scripts/check-imports.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SKIP = new Set(['node_modules', '.git', 'scratch', 'var', 'docs'])
const EXTS = new Set(['.js', '.mjs'])
const EMPTY = /import\s*\{[\s,]*\}\s*from\s*['"][^'"]+['"]/g

const hits = []
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { walk(p); continue }
    if (!EXTS.has(path.extname(e.name))) continue
    let text = ''
    try { text = fs.readFileSync(p, 'utf8') } catch { continue }
    const found = text.match(EMPTY)
    if (found) hits.push(path.relative(root, p) + '  ' + found.length + ' 处')
  }
}
walk(root)

if (hits.length) {
  console.error('空的具名导入 ' + hits.length + ' 个文件：')
  for (const h of hits) console.error('  ' + h)
  console.error('\n要加载副作用写成 import \'./文件.js\'；没人用就删掉。')
  process.exit(1)
}
console.log('导入卫生 ok — 没有空的具名导入')
console.log('通过 1 / 1')
