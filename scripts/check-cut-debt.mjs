// W2#3 欠账扫描（只读真库）：近 14 天「有碎片、但没有 done 章」的天 → 切事欠账
// 运行：node scripts/check-cut-debt.mjs
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const db = new DatabaseSync(process.env.DSH_DB || path.join(root, '..', 'runtime', 'consciousness', 'app.db'), { readOnly: true })
const aid = db.prepare("SELECT id FROM agents WHERE status='active' ORDER BY created_at LIMIT 1").get()?.id
const since = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10)
let days = []
try {
  days = db.prepare(`SELECT DISTINCT day FROM fragments WHERE agent_id=? AND day>=? ORDER BY day`).all(aid, since).map((r) => String(r.day))
} catch { days = [] }
const done = new Set()
const rows = []
try {
  for (const r of db.prepare(`SELECT key FROM flags WHERE key LIKE 'events.cut.v2.%doneAt'`).all()) {
    const m = String(r.key).match(/events\.cut\.v2\.(\d{4}-\d{2}-\d{2})\.doneAt/)
    if (m) done.add(m[1])
  }
  for (const r of db.prepare('SELECT day FROM pipeline_runs WHERE step=? AND ok=1').all('cut-v4')) done.add(String(r.day))
} catch { /* 老库没有账本 */ }
const debt = days.filter((d) => !done.has(d))
// 近 14 天切事失败账
let fails = 0
try { fails = db.prepare("SELECT COUNT(*) n FROM events WHERE type='events.cut.fail' AND created_at>=?").get(new Date(Date.now() - 14 * 864e5).toISOString()).n } catch { fails = 0 }
console.log('近 14 天有碎片的天:', days.length, '| 已盖 done 章:', days.length - debt.length, '| 欠账:', debt.length)
if (debt.length) console.log('欠账日（最多 10）:', debt.slice(0, 10).join(','))
console.log('近 14 天切事失败账:', fails)
db.close()
process.exit(debt.length && debt.length > 3 ? 1 : 0)
