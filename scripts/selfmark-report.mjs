// 只读报表：自标事实当天入料 + 夜里统一判的结果（keep/drop 与理由）。
// 用法：node scripts/selfmark-report.mjs [--days=7] [--json] [--aid=agt_xxx]
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (k, d) => { const p = process.argv.find((x) => x.startsWith('--' + k + '=')); return p ? p.split('=').slice(1).join('=') : d }
const days = Math.max(1, Number(arg('days', 7)) || 7)
const onlyAid = String(arg('aid', '') || '')
const asJson = process.argv.includes('--json')

const db = new DatabaseSync(dbPath(), { readOnly: true })
const since = new Date()
since.setDate(since.getDate() - days)
const sinceDay = since.getFullYear() + '-' + String(since.getMonth() + 1).padStart(2, '0') + '-' + String(since.getDate()).padStart(2, '0')

const rows = db.prepare("SELECT key, value FROM flags WHERE key LIKE 'memory.fact.selfmark.%' OR key LIKE 'memory.fact.review.%' ORDER BY key").all()
const byDay = new Map() // day -> { marks:[], review:null }
for (const r of rows) {
  const m = String(r.key).match(/^memory\.fact\.(selfmark|review)\.([^.]+)\.(\d{4}-\d{2}-\d{2})/)
  if (!m) continue
  const [, kind, aid, day] = m
  if (day < sinceDay) continue
  if (onlyAid && aid !== onlyAid) continue
  if (!byDay.has(day)) byDay.set(day, { day, aid, marks: [], review: null })
  const bucket = byDay.get(day)
  let v = null
  try { v = JSON.parse(String(r.value)) } catch { v = null }
  if (kind === 'review') bucket.review = v
  else bucket.marks.push(v)
}

const out = [...byDay.values()].sort((a, b) => String(b.day).localeCompare(String(a.day)))
if (asJson) {
  console.log(JSON.stringify({ sinceDay, days, entries: out.map((x) => ({ day: x.day, aid: x.aid, marks: x.marks.length, review: x.review })) }, null, 2))
} else if (!out.length) {
  console.log(`（近 ${days} 天没有自标/判账）`)
} else {
  console.log(`近 ${days} 天（${sinceDay} 起）· 共 ${out.length} 天有账\n`)
  for (const x of out) {
    const rv = x.review || {}
    const kept = Array.isArray(rv.items) ? rv.items.filter((i) => i.verdict === 'keep') : []
    const reasons = rv.reasons || {}
    const why = Object.entries(reasons).map(([k, n]) => `${k}×${n}`).join('、') || '—'
    console.log(`[${x.day}] ${x.aid} · 入料 ${x.marks.length} 条 · 判：留 ${rv.kept || 0} / 丢 ${rv.dropped || 0}（${why}）`)
    for (const i of kept) {
      console.log(`  ✓ ${i.text}  ←「${i.quote}」  [${i.kind}/${i.predicate || '-'}] ${i.subject || ''}`)
    }
  }
}
process.exit(0)
