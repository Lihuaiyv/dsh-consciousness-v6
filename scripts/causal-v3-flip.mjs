#!/usr/bin/env node
/**
 * 因果判边 v3 翻正式 / 影子开关（2026-12-09）
 *
 * 默认只读（--dry-run 的行为），加 --yes 才写库。写库只做三件事：
 *   1) 清掉影子期记的 done（payload.shadow=true），让这些件能被正式重判
 *   2) 关 shadow
 *   3) revise / vote 开关按参数设置（默认保持不变）
 *
 * 用法：
 *   node scripts/causal-v3-flip.mjs                 # 只看现状
 *   node scripts/causal-v3-flip.mjs --yes           # 清影子 done + 关 shadow（revise/vote 不动）
 *   node scripts/causal-v3-flip.mjs --yes --revise=off --vote=0   # 连 revise/vote 一起关
 *   node scripts/causal-v3-flip.mjs --shadow=on --revise=on --vote=3 --yes  # 重新开影子
 */
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'

const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.split('=').slice(1).join('=') : d }
const YES = process.argv.includes('--yes')
const db = new DatabaseSync(dbPath())
const AID = db.prepare("SELECT id FROM agents WHERE status='active' LIMIT 1").get()?.id
const get = (k) => { const r = db.prepare('SELECT value FROM flags WHERE key=?').get(k); return r ? r.value : '' }
const set = (k, v) => db.prepare('INSERT INTO flags(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v))
const del = (k) => db.prepare('DELETE FROM flags WHERE key=?').run(k)

const KEYS = ['event.causal.write', 'event.causal.inject', 'event.causal.shadow', 'event.causal.revise', 'event.causal.vote']
const before = Object.fromEntries(KEYS.map((k) => [k, get(k) || '(空)']))

// 影子账
const shadowRows = db.prepare("SELECT key, value FROM flags WHERE key LIKE 'event.causal.shadow.%'").all()
const byDay = {}
let pairs = 0
const byStatus = {}
for (const r of shadowRows) {
  const o = JSON.parse(r.value)
  const id = r.key.split('.').pop()
  const ev = db.prepare('SELECT day FROM events_v2 WHERE id=?').get(id)
  const day = (ev && ev.day) || String(o.at || '').slice(0, 10)
  byDay[day] = (byDay[day] || 0) + 1
  for (const p of o.pairs || []) { pairs++; byStatus[p.status] = (byStatus[p.status] || 0) + 1 }
}

// 正式边现状
const edges = db.prepare("SELECT status, kind, COUNT(*) n FROM event_edges WHERE agent_id=? AND valid_to IS NULL GROUP BY status, kind").all(AID)

console.log('== 开关 ==')
for (const k of KEYS) console.log(`  ${k} = ${before[k]}`)
console.log('== 影子账 ==', JSON.stringify({ events: shadowRows.length, pairs, byDay, byStatus }))
console.log('== 活边 ==', JSON.stringify(edges))

if (!YES) {
  console.log('\n（只读。要执行加 --yes：清影子 done → 关 shadow → 按参数设 revise/vote）')
  db.close()
  process.exit(0)
}

const shadowDone = db.prepare("SELECT key, value FROM flags WHERE key LIKE ?").all(`event.causal.link.r8.done.%`)
let cleared = 0
for (const r of shadowDone) {
  try { if (JSON.parse(r.value).shadow === true) { del(r.key); cleared++ } } catch { /* 坏值不动 */ }
}
// 新影子账（shadowdone）也清掉，免得翻正式后还挡着影子
const shadowDoneNew = db.prepare("DELETE FROM flags WHERE key LIKE 'event.causal.link.r8.shadowdone.%'").run().changes
set('event.causal.shadow', arg('shadow', 'off'))
if (arg('revise', null) !== null) set('event.causal.revise', arg('revise'))
if (arg('vote', null) !== null) set('event.causal.vote', arg('vote'))

const after = Object.fromEntries(KEYS.map((k) => [k, get(k) || '(空)']))
console.log('\n== 写完了 ==')
console.log('  清掉影子 done:', cleared, '件；清掉 shadowdone:', shadowDoneNew, '件')
for (const k of KEYS) console.log(`  ${k}: ${before[k]} → ${after[k]}`)
db.close()
