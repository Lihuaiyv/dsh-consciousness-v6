// P0-1 回归：候选批 manifest（同索引才合并；换索引分桶升格）。
// 运行：node test/w8-fact-manifest.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { manifestOf, candidateFlagKey } from '../src/modules/fact_candidate.js'
import { manifestsOf, promoteShadow } from '../src/modules/fact_promote.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

// 1. manifestOf：同输入同 key，换任一项换 key
{
  const a = manifestOf({ model: 'local', prompt_sha: 'p1', temperature: 0 })
  const b = manifestOf({ model: 'local', prompt_sha: 'p1', temperature: 0 })
  const c = manifestOf({ model: 'local', prompt_sha: 'p2', temperature: 0 })
  const d = manifestOf({ model: 'local', prompt_sha: 'p1', temperature: 0.3 })
  check('same input same key', a.key === b.key, [a.key, b.key])
  check('different prompt -> different key', a.key !== c.key)
  check('different temperature -> different key', a.key !== d.key)
  check('manifest carries schema', a.schema === 1 && Array.isArray(a.preds) && Array.isArray(a.kinds), a)
}

function mkDb(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-man-' + tag + '-'))
  const db = openDb(path.join(dir, 'app.db'))
  const aid = 'agt_' + tag
  db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
    .run(aid, tag, 'daily', 'active', now())
  return { db, aid }
}
const mkEv = (db, aid, id, day, title) => db.prepare(
  'INSERT INTO events_v2(id,agent_id,day,start_at,end_at,turn_ids,title,summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
).run(id, aid, day, day + 'T10:00:00Z', day + 'T10:05:00Z', '[]', title, 'x', now())
const mkMember = (db, aid, eid, fid, day) => db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)')
  .run(eid, fid, aid, day)
const cand = (o = {}) => ({
  fp: 'fp_x', frag_id: 'f1', quote: '我以后都8点起，', subject: '我',
  predicate: 'time_rule', value: '8点起', kind: 'boundary', polarity: '+', ...o,
})
const flagWith = (db, day, cands, manifestKey) => db.prepare('INSERT OR REPLACE INTO flags(key,value) VALUES(?,?)')
  .run(candidateFlagKey(day), JSON.stringify({ day, manifest: { key: manifestKey }, candidates: cands, rejected: [] }))

// 2. 两个索引混在一起：只升新批
{
  const { db, aid } = mkDb('mix')
  mkEv(db, aid, 'ev_1', '2026-12-09', '旧批'); mkEv(db, aid, 'ev_2', '2026-12-10', '新批')
  mkMember(db, aid, 'ev_1', 'f1', '2026-12-09'); mkMember(db, aid, 'ev_2', 'f2', '2026-12-10')
  flagWith(db, '2026-12-09', [cand({ fp: 'fp_old', frag_id: 'f1' })], 'OLDKEY')
  flagWith(db, '2026-12-10', [cand({ fp: 'fp_new', frag_id: 'f2' })], 'NEWKEY')
  const m = manifestsOf(db, { day: '2026-12-10', days: 7 })
  check('manifestsOf sees two days', m['2026-12-09'] === 'OLDKEY' && m['2026-12-10'] === 'NEWKEY', m)
  const r = promoteShadow(db, aid, { day: '2026-12-10', days: 7, dryRun: true })
  check('mixed batch -> only newest promoted', r.promoted.length === 1 && r.promoted[0].fp === 'fp_new', r.promoted)
  check('mixed batch -> old skipped', r.batch.skippedOldBatch === 1 && r.batch.mixed === true, r.batch)
}

// 3. 同一索引跨两天：同 fp 合并，按观测门升
{
  const { db, aid } = mkDb('same')
  mkEv(db, aid, 'ev_1', '2026-12-09', '第一件'); mkEv(db, aid, 'ev_2', '2026-12-10', '第二件')
  mkMember(db, aid, 'ev_1', 'f1', '2026-12-09'); mkMember(db, aid, 'ev_2', 'f2', '2026-12-10')
  flagWith(db, '2026-12-09', [cand({ fp: 'fp_same', frag_id: 'f1' })], 'SAMEKEY')
  flagWith(db, '2026-12-10', [cand({ fp: 'fp_same', frag_id: 'f2', quote: '我以后都8点起床，' })], 'SAMEKEY')
  const r = promoteShadow(db, aid, { day: '2026-12-10', days: 7, dryRun: true })
  check('same index -> merged one candidate', r.candidates === 1, r)
  check('same index -> observe channel', r.promoted.length === 1 && r.promoted[0].channel === 'observe', r.promoted)
  check('same index -> not mixed', r.batch.mixed === false && r.batch.skippedOldBatch === 0, r.batch)
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
