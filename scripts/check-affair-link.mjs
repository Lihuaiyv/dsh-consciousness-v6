import { dbPath } from '../src/paths.js'
import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync(dbPath(), { readOnly: true })
const aid = db.prepare("SELECT id FROM agents WHERE status='active' LIMIT 1").get().id
const t = db.prepare("SELECT COUNT(*) n, SUM(CASE WHEN event_id IS NOT NULL AND event_id<>'' THEN 1 ELSE 0 END) l FROM affair_rows WHERE agent_id=?").get(aid)
const byDay = db.prepare("SELECT day, COUNT(*) n, SUM(CASE WHEN event_id IS NOT NULL AND event_id<>'' THEN 1 ELSE 0 END) l FROM affair_rows WHERE agent_id=? GROUP BY day ORDER BY day DESC LIMIT 5").all(aid)
console.log(`事行 ${t.l}/${t.n} = ${(t.l / t.n * 100).toFixed(1)}% 已连件`)
for (const r of byDay) console.log(`  ${r.day}: ${r.l}/${r.n}`)
db.close()
