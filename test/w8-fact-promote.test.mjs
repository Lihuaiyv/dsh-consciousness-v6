// 升格 writer 回归：跨天按 fp 合并 → 双门 → 写 memory_items + 结构 + 出处；dryRun 不写。
// 运行：node test/w8-fact-promote.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { collectShadowCandidates, supportFor, promoteShadow } from '../src/modules/fact_promote.js'
import { factOf, supportOf } from '../src/modules/fact_store.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-promote-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_promote'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'P', 'daily', 'active', now())

const mkEv = (id, day, title) => db.prepare(
  'INSERT INTO events_v2(id,agent_id,day,start_at,end_at,turn_ids,title,summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
).run(id, aid, day, day + 'T10:00:00Z', day + 'T10:05:00Z', '[]', title, 'x', now())
const mkMember = (eid, fid, day) => db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)')
  .run(eid, fid, aid, day)

mkEv('ev_1', '2026-12-09', '定作息')
mkEv('ev_2', '2026-12-10', '再确认一次')
mkEv('ev_3', '2026-12-10', '单条明说')
mkMember('ev_1', 'f1', '2026-12-09')
mkMember('ev_2', 'f2', '2026-12-10')
mkMember('ev_3', 'f3', '2026-12-10')

const cand = (o = {}) => ({
  fp: 'fp_8am', frag_id: 'f1', quote: '我以后都8点起，', subject: '我',
  predicate: 'time_rule', value: '8点起', kind: 'boundary', polarity: '+', ...o,
})
const flag = (day, cands) => db.prepare('INSERT OR REPLACE INTO flags(key,value) VALUES(?,?)')
  .run('memory.fact.candidates.shadow.' + day, JSON.stringify({ day, candidates: cands, rejected: [] }))
const setParam = (k, v) => db.prepare(
  'INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
).run(aid, k, String(v), now())

// 同 fp 出现在两天、两个碎片
flag('2026-12-09', [cand({ frag_id: 'f1' })])
flag('2026-12-10', [cand({ frag_id: 'f2' })])

// 1. 合并
{
  const items = collectShadowCandidates(db, { day: '2026-12-10', days: 7 })
  check('merged one fp', items.length === 1, items.map((x) => x.cand.fp))
  check('merged two fragments', items[0].frag_ids.length === 2, items[0].frag_ids)
}

// 2. 支撑：两个碎片 -> 两个件
{
  const s = supportFor(db, ['f1', 'f2'])
  check('support has 2 events', s.event_ids.length === 2, s)
}

// 3. dryRun 不写
{
  const r = promoteShadow(db, aid, { day: '2026-12-10', dryRun: true })
  check('dryRun promotes 1', r.promoted.length === 1 && r.promoted[0].channel === 'observe', r)
  check('dryRun writes no memory_items', db.prepare('SELECT COUNT(*) n FROM memory_items').get().n === 0)
}

// 3b. W8 的 shadow→on 闸：没开 memory.facts.v2，真写不许动
{
  const g = promoteShadow(db, aid, { day: '2026-12-10', dryRun: false })
  check('real promote blocked without facts.v2', g.skipped === 'need-facts-v2', g)
  check('no memory_items written while blocked', db.prepare('SELECT COUNT(*) n FROM memory_items').get().n === 0)
  setParam('memory.facts.v2', 'on')
}

// 4. 真写：memory_items + 结构 + 两条出处
{
  const r = promoteShadow(db, aid, { day: '2026-12-10', dryRun: false })
  check('real promotes 1', r.promoted.length === 1, r)
  const rows = db.prepare("SELECT * FROM memory_items WHERE type='fact'").all()
  check('one fact row', rows.length === 1, rows.length)
  const mid = rows[0].id
  check('fact struct written', factOf(db, mid) && factOf(db, mid).value === '8点起', factOf(db, mid))
  check('two supports written', supportOf(db, mid).length === 2, supportOf(db, mid))
  const before = db.prepare("SELECT COUNT(*) n FROM memory_items WHERE type='fact'").get().n
  promoteShadow(db, aid, { day: '2026-12-10', dryRun: false })
  check('second run no duplicate', db.prepare("SELECT COUNT(*) n FROM memory_items WHERE type='fact'").get().n === before)
}

// 4b. 近重复：同主语同谓词、措辞相似 ≥0.85 且指纹不同 -> 合并（Mem0 两级去重）
{
  const items = collectShadowCandidates(db, { day: '2026-12-10', days: 7 })
  const before = items.length
  flag('2026-12-10', [
    cand({ fp: 'fp_a', frag_id: 'f1', value: '我以后都8点起', quote: '我以后都8点起，' }),
    cand({ fp: 'fp_b', frag_id: 'f2', value: '我以后都8点起床', quote: '我以后都8点起床，' }),
  ])
  const merged = collectShadowCandidates(db, { day: '2026-12-10', days: 0 })
  check('near-duplicate merged into one', merged.length === 1, merged.map((x) => x.cand.fp))
  check('merged keeps both fragments', merged[0].frag_ids.length === 2, merged[0].frag_ids)
  // 还原，免得影响后面的用例
  flag('2026-12-10', [cand({ frag_id: 'f2' })])
}

// 5. 宣告门：单件 + rule/boundary + 明说词 + 第一人称 -> 过（只看当天）
{
  flag('2026-12-11', [cand({ fp: 'fp_single2', frag_id: 'f3', kind: 'boundary' })])
  const r = promoteShadow(db, aid, { day: '2026-12-11', days: 0, dryRun: true })
  check('explicit channel passes', r.promoted.length === 1 && r.promoted[0].channel === 'explicit', r)
}

// 6. 观测门没过、又不是宣告类 -> 拒
{
  db.prepare('DELETE FROM flags WHERE key=?').run('memory.fact.candidates.shadow.2026-12-11')
  flag('2026-12-11', [cand({ fp: 'fp_pref', frag_id: 'f3', kind: 'preference', predicate: 'preference', quote: '我以后都8点起，' })])
  const r = promoteShadow(db, aid, { day: '2026-12-11', days: 0, dryRun: true })
  check('preference single event rejected', r.promoted.length === 0 && r.rejected[0].reason === 'single-event', r)
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
