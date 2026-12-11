// 20 条盲审（只读）：自动校验 + 人审列 + usable_rate。
// 用法：node scripts/facts-audit20.mjs [--file=scratch/w7/eval/sample20.json]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (k, d) => { const p = process.argv.find((x) => x.startsWith('--' + k + '=')); return p ? p.split('=')[1] : d }
const file = path.resolve(root, arg('file', 'scratch/w7/eval/sample20.json'))
if (!fs.existsSync(file)) { console.error('没有 sample20.json，先跑 facts-eval sample'); process.exit(1) }
const data = JSON.parse(fs.readFileSync(file, 'utf8'))
const items = Array.isArray(data) ? data : data.items || []
const TASK = /^(让|先|去|计算|确保|统一|看看|检查|查|跑|修|改|删|加|提取|整理|列|输出|实现|把|往)/
const DEIXIS = /(这轮|这次|现在要|上面|接下来|刚才|待会|这一个|这一版)/

let autoPass = 0
let manualPass = 0
let judged = 0
const rows = items.map((it, i) => {
  const quote = String(it.quote || '')
  const value = String(it.value || '')
  const problems = []
  if (!String(it.subject || '').trim()) problems.push('no-subject')
  if (!quote || !quote.includes(value)) problems.push('value_not_in_quote')
  if (/[？?吗呢么嘛]\s*$/.test(quote.trim())) problems.push('question')
  const len = quote.replace(/\s+/g, '').length
  if (len < 8 || len > 80) problems.push('len')
  if (TASK.test(value) || DEIXIS.test(value)) problems.push('task-ish')
  const autoOk = problems.length === 0
  if (autoOk) autoPass++
  const j = String(it.judgment || '').trim()
  if (j) {
    judged++
    if (j === '过') manualPass++
  }
  return { no: i + 1, day: it.day, subject: it.subject, value: value.slice(0, 30), problems, judgment: j || '(未审)' }
})

const out = {
  file,
  denominator: items.length,
  unit: 'candidate',
  autoUsable: autoPass,
  autoUsableRate: items.length ? +(autoPass / items.length).toFixed(3) : 0,
  judged,
  manualUsable: manualPass,
  manualUsableRate: judged ? +(manualPass / judged).toFixed(3) : null,
  rows,
}
const outFile = path.join(root, 'scratch', 'w7', 'eval', 'audit20.json')
fs.writeFileSync(outFile, JSON.stringify(out, null, 2), 'utf8')
console.log(JSON.stringify({ ...out, rows: undefined, outFile, zeroProblem: rows.filter((r) => !r.problems.length).length }, null, 2))
