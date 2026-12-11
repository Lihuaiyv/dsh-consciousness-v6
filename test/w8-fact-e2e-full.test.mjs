// 整体模拟：候选影子 → manifest → 升格（实体/terms/FTS）→ 注入（实体前排 + hits）→ 忘口。
// 运行：node test/w8-fact-e2e-full.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { getFlag } from '../src/kernel.js'
import { factCandidateStep } from '../src/modules/nightly.js'
import { candidateFlagKey } from '../src/modules/fact_candidate.js'
import { promoteShadow } from '../src/modules/fact_promote.js'
import { factOf } from '../src/modules/fact_store.js'
import { buildInjection, attachContextBlock } from '../src/modules/injection.js'
import { forgottenItemIds } from '../src/modules/visibility.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-e2efull-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_e2efull'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'E2E', 'daily', 'active', now())
const setParam = (k, v) => db.prepare(
  'INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
).run(aid, k, String(v), now())
setParam('memory.facts.candidate.shadow', 'on')
setParam('memory.facts.v2', 'on')
setParam('memory.facts.touch', 'on')

const T1 = '我以后都8点起，晚上11点前睡。'
const T2 = '我以后都8点起，别再熬夜了。'
const addFrag = (id, turn, text, day) => db.prepare(
  `INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)`,
).run(id, aid, 's1', turn, 1, 'user', text, day + 'T10:00:00Z', day)
addFrag('f1', 't1', T1, '2026-12-09')
addFrag('f2', 't2', T2, '2026-12-10')

const fakeFor = (fid, text) => async () => ({
  text: JSON.stringify({
    facts: [{
      frag_id: fid, start: 0, len: 8, occurrence: 1,
      subject: '小汐', predicate: 'time_rule', value: '8点起', kind: 'boundary', polarity: '+',
    }],
  }),
})

// 1. 候选影子（两天各跑一次，同 fp 跨天合并）
{
  const a = await factCandidateStep(db, aid, '2026-12-09', { opt: { factComplete: fakeFor('f1', T1) } })
  const b = await factCandidateStep(db, aid, '2026-12-10', { opt: { factComplete: fakeFor('f2', T2) } })
  check('candidate step day1', a.ok && a.candidates === 1, a)
  check('candidate step day2', b.ok && b.candidates === 1, b)
  const snap = JSON.parse(getFlag(db, candidateFlagKey('2026-12-10')))
  check('manifest recorded', !!snap.manifest && !!snap.manifest.key, snap.manifest)
}

// 2. 两个件（观测门要两个不同件）
for (const [id, day, title] of [['ev_1', '2026-12-09', '定作息'], ['ev_2', '2026-12-10', '再确认']]) {
  db.prepare('INSERT INTO events_v2(id,agent_id,day,start_at,end_at,turn_ids,title,summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id, aid, day, day + 'T10:00:00Z', day + 'T10:05:00Z', '[]', title, 'x', now())
}
db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)').run('ev_1', 'f1', aid, '2026-12-09')
db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)').run('ev_2', 'f2', aid, '2026-12-10')

// 3. 升格：只升新批 → 观测门 → 实体 + terms + FTS
{
  const dry = promoteShadow(db, aid, { day: '2026-12-10', days: 7, dryRun: true })
  check('dry run observe', dry.promoted.length === 1 && dry.promoted[0].channel === 'observe', dry.promoted)
  const r = promoteShadow(db, aid, { day: '2026-12-10', days: 7, dryRun: false })
  check('real promote one fact', r.promoted.length === 1, r.promoted)
  const mid = r.promoted[0].memory_id
  const row = db.prepare('SELECT text, terms, entity_id FROM memory_items WHERE id=?').get(mid)
  check('fact text written', row.text === '8点起', row)
  check('terms written', String(row.terms).includes('time_rule'), row.terms)
  check('entity bridged', !!row.entity_id && !!factOf(db, mid).entity_id, row.entity_id)
  const fts = db.prepare('SELECT id FROM memory_fts WHERE id=?').get(mid)
  check('fts indexed', !!fts, fts)
}

// 4. 注入：实体被提到 → 事实出；hits 记一次
{
  // 挂一个最小 builder（生产里是 consciousnessBlock），把 extraLines 原样排出来。
  attachContextBlock((_db, _aid, opts) => (opts.extraLines || [])
    .map((l) => (typeof l === 'string' ? l : String((l && l.text) || '')))
    .filter(Boolean).join('\n'))
  const r = buildInjection(db, aid, { text: '小汐今天怎么样', main: 'event', mainEventId: 'ev_1' }, 'web')
  check('injection shows fact', String(r.text).includes('8点起'), String(r.text).slice(0, 200))
  check('injection shows source line', String(r.text).includes('来自《'), String(r.text).slice(0, 200))
  const hits = db.prepare("SELECT hits FROM memory_items WHERE type='fact'").get()
  check('hits bumped by injection', Number(hits.hits) === 1, hits)
}

// 5. 忘口：两条支撑轮都被忘 → 事实被丢
{
  for (const t of ['t1', 't2']) {
    db.prepare('INSERT INTO forgotten_turn(agent_id,turn_id,actor,at,undone_at) VALUES(?,?,?,?,NULL)').run(aid, t, 'user', now())
  }
  const ids = db.prepare("SELECT id FROM memory_items WHERE type='fact'").all().map((x) => x.id)
  const drop = forgottenItemIds(db, aid, ids.map((id) => ({ id })))
  check('fact dropped when all supports forgotten', ids.every((id) => drop.has(id)), [...drop])
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
