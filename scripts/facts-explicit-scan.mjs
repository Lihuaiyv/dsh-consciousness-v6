// 只读：用显式入口规则扫真库近 N 天 user 碎片，看会捞到多少条“明说记住”。
// 用法：node scripts/facts-explicit-scan.mjs [--days=7] [--limit=3000]
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'
import { matchExplicit } from '../src/modules/fact_explicit.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (k, d) => { const p = process.argv.find((x) => x.startsWith('--' + k + '=')); return p ? Number(p.split('=')[1]) : d }
const days = arg('days', 14)
const limit = arg('limit', 3000)

const db = new DatabaseSync(dbPath(), { readOnly: true })
const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
const rows = db.prepare(`SELECT id, day, text FROM fragments WHERE role='user' AND day>=? ORDER BY created_at DESC LIMIT ?`).all(since, limit)
const seen = new Set()
const hits = []
for (const r of rows) {
  const text = String(r.text || '')
  const key = text.slice(0, 60)
  if (seen.has(key)) continue
  const m = matchExplicit(text)
  if (!m.ok) continue
  seen.add(key)
  hits.push({ day: r.day, quote: m.quote, frag: r.id.slice(0, 12) })
}
const out = {
  days, scanned: rows.length,
  matched: hits.length,
  byDay: hits.reduce((a, h) => { a[h.day] = (a[h.day] || 0) + 1; return a }, {}),
  sample: hits.slice(0, 15),
}
console.log(JSON.stringify(out, null, 2))
