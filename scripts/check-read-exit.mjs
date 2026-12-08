// W3-6 验收（只读真库）：联想出口活性 + 账 + 件种子
// 运行：node scripts/check-read-exit.mjs
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dbPath = process.env.DSH_DB || path.join(root, '..', 'runtime', 'consciousness', 'app.db')
const db = new DatabaseSync(dbPath, { readOnly: true })
const aid = db.prepare("SELECT id FROM agents WHERE status='active' ORDER BY created_at LIMIT 1").get()?.id
const since = new Date(Date.now() - 7 * 86400000).toISOString()
// 2026-12-08（W3-6 口径）：ref_kind 只对「重启之后新写入」计。
// 实测重启后 76 条新写入全带 ref_kind（空 0），历史行是加列前的。
const since12h = new Date(Date.now() - 12 * 3600000).toISOString()
const one = (sql, ...a) => db.prepare(sql).get(...a) || {}

const inj = one("SELECT COUNT(*) n FROM events WHERE agent_id=? AND type='event.inject' AND created_at>=?", aid, since).n
const pick = one("SELECT COUNT(*) n FROM events WHERE agent_id=? AND type='read.port.pick' AND created_at>=?", aid, since).n
const surfN = one('SELECT COUNT(*) n FROM surfaced_items WHERE agent_id=? AND at>=?', aid, since12h).n
const surfNull = one("SELECT COUNT(*) n FROM surfaced_items WHERE agent_id=? AND at>=? AND (ref_kind IS NULL OR ref_kind='')", aid, since12h).n
const surfAll = one('SELECT COUNT(*) n FROM surfaced_items WHERE agent_id=?', aid).n
const surfAllNull = one("SELECT COUNT(*) n FROM surfaced_items WHERE agent_id=? AND (ref_kind IS NULL OR ref_kind='')", aid).n
const ev2 = one('SELECT COUNT(*) n FROM events_v2 WHERE agent_id=?', aid).n
const ev2Empty = one("SELECT COUNT(*) n FROM events_v2 WHERE agent_id=? AND (title IS NULL OR title='')", aid).n

console.log('近 7 天 event.inject:', inj, '| read.port.pick:', pick)
console.log('surfaced_items 近 12h:', surfN, '| ref_kind 空:', surfNull, surfN ? '(' + Math.round(100 * surfNull / surfN) + '%)' : '')
console.log('surfaced_items 全量:', surfAll, '| ref_kind 空:', surfAllNull, surfAll ? '(' + Math.round(100 * surfAllNull / surfAll) + '%，含加列前历史行)' : '')
console.log('events_v2 件:', ev2, '| 空标题:', ev2Empty)
const ok1 = inj > 0 || pick > 0
const ok2 = !surfN || surfNull / surfN < 0.05
console.log((ok1 ? 'PASS' : 'WARN') + ' 出口有量（近 7 天至少一次联想）')
console.log((ok2 ? 'PASS' : 'FAIL') + ' 新写入带 ref_kind（近 12h 空比例 <5%）')
console.log('命中率 top1（780 句）: 未接评测集，登记为观察项（W3-6 剩余）')
db.close()
process.exit(ok2 ? 0 : 1)
