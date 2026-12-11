// 只读：自标事实（mark_fact）影子清单——给了什么、哪天、有多少条。
// 用法：node scripts/facts-selfmark-report.mjs [--json]
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'

const db = new DatabaseSync(dbPath(), { readOnly: true })
let rows = []
try {
  rows = db.prepare("SELECT key, value FROM flags WHERE key LIKE 'memory.fact.selfmark.%' ORDER BY key").all()
} catch { rows = [] }

const items = []
for (const r of rows) {
  try {
    const v = JSON.parse(String(r.value))
    items.push({ key: String(r.key), day: v.day, text: v.text, quote: v.quote, kind: v.kind, mode: v.mode, at: v.at, turn_id: v.turn_id })
  } catch {
    items.push({ key: String(r.key), raw: String(r.value).slice(0, 120) })
  }
}
const byDay = {}
for (const it of items) byDay[it.day || '(unknown)'] = (byDay[it.day || '(unknown)'] || 0) + 1
const out = { total: items.length, byDay, items }
if (process.argv.includes('--json')) console.log(JSON.stringify(out, null, 2))
else {
  console.log(`自标事实影子：${items.length} 条`)
  for (const [d, n] of Object.entries(byDay).sort()) console.log(`  ${d}: ${n}`)
  for (const it of items) console.log(`- [${it.day}) ${it.kind} :: ${it.text}  ← ${JSON.stringify(it.quote)}`)
}
