// 只读体检：chat_turns 的用户行有没有对应的碎片（M-02 的长期观测口）。
// 口径（2026-12-08）：
//   - 真漏 = 同一 turn_id 下连 role='user' 的碎片都没有——这一句原话真的没落进碎片库；
//   - 口径差异 = 同 turn 有 user 碎片、但文本和 chat_turns 不完全一致（chat_turns 记整段拼接、
//     碎片按句记），这类不算漏。
// 运行：node scripts/check-fragment-coverage.mjs
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dbPath = process.env.DSH_DB || path.join(root, '..', 'runtime', 'consciousness', 'app.db')
const db = new DatabaseSync(dbPath, { readOnly: true })
const one = (sql, ...a) => db.prepare(sql).get(...a) || {}
const all = (sql, ...a) => db.prepare(sql).all(...a)

const missing = `SELECT ct.* FROM chat_turns ct
  WHERE ct.role='user' AND ct.turn_id IS NOT NULL AND length(trim(ct.text))>0 AND NOT EXISTS (
    SELECT 1 FROM fragments f WHERE f.agent_id=ct.agent_id AND f.turn_id=ct.turn_id AND f.role='user' AND f.text=ct.text)`

const total = one(`SELECT COUNT(*) n FROM chat_turns WHERE role='user' AND turn_id IS NOT NULL AND length(trim(text))>0`).n
const miss = one(`SELECT COUNT(*) n FROM (${missing})`).n
const noUser = one(`SELECT COUNT(*) n FROM (${missing}) m
  WHERE NOT EXISTS (SELECT 1 FROM fragments f WHERE f.turn_id=m.turn_id AND f.role='user')`).n
const shape = miss - noUser
const recent = one(`SELECT COUNT(*) n FROM (${missing}) m
  WHERE NOT EXISTS (SELECT 1 FROM fragments f WHERE f.turn_id=m.turn_id AND f.role='user')
    AND m.created_at >= ?`, new Date(Date.now() - 7 * 86400000).toISOString()).n

console.log('用户行（带轮号）:', total, '| 同轮同文找不到碎片:', miss)
console.log('  真漏（同轮连 user 碎片都没有）:', noUser, '| 口径差异（文本形状不同）:', shape)
console.log('  真漏中最近 7 天:', recent)
console.log('真漏按日 top（最近 12 天）:', all(`SELECT substr(m.created_at,1,10) d, COUNT(*) n FROM (${missing}) m
  WHERE NOT EXISTS (SELECT 1 FROM fragments f WHERE f.turn_id=m.turn_id AND f.role='user')
  GROUP BY d ORDER BY d DESC LIMIT 12`))
// 判据：口径差异正常；真漏最近 7 天 > 0 才值得查（历史集中期不计）
console.log((recent === 0 ? 'PASS' : 'WARN') + ' 最近 7 天无新增真漏（历史真漏已登记）')
db.close()
process.exit(0)
