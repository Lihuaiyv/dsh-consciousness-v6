// W1-deep 回归：忘口按层查（mem / raw / far）+ ev2 件经 event_members 追轮次。
// 运行：node test/w1-deep-forget.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { hideMemory } from '../src/modules/timeline.js'
import { forgottenItemIds, turnRefsOfCandidate } from '../src/modules/visibility.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w1-deep-')), 'app.db'))
const aid = 'agt_w1_deep'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)

// 三层各一条，都指向 turn_deep
db.prepare(`INSERT INTO memory_items(id,agent_id,type,mark,text,source,w0,weight,stability,difficulty,
  last_decay_at,valid_at,invalid_at,status,source_turn_id,created_at,deleted_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('mem_deep', aid, 'fact', 'normal', '记忆层', 'manual', 0.5, 0.5, 1, 5, nowIso, null, null, 'active', 'turn_deep', nowIso, null, 1)
db.prepare(`INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day)
  VALUES(?,?,?,?,?,?,?,?,?)`)
  .run('raw_deep', aid, 's_deep', 'turn_deep', 1, 'user', '原文层', nowIso, nowIso.slice(0, 10))
db.prepare(`INSERT INTO fact_archive(id,memory_id,agent_id,text,type,created_at,source_turn_id)
  VALUES(?,?,?,?,?,?,?)`)
  .run('far_deep', 'mem_deep', aid, '存根层', 'fact', nowIso, 'turn_deep')

// 件：ev2 + 成员指向同一碎片
db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,quality,created_at,turn_ids)
  VALUES(?,?,?,?,?,?,?,?,?,?)`)
  .run('ev2_deep', aid, nowIso.slice(0, 10), '那件旧事', '摘要', nowIso, nowIso, 'model', nowIso, '["turn_deep"]')
db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)')
  .run('ev2_deep', 'raw_deep', aid, nowIso.slice(0, 10))

// HIDE 一条记忆 → turn_deep 进忘集
hideMemory(db, aid, 'mem_deep', { reason: 'user' })
const drop = forgottenItemIds(db, aid, [{ id: 'mem_deep' }, { id: 'raw_deep' }, { id: 'far_deep' }, { id: 'mem_other' }])
check('三层都被判要丢', drop.has('mem_deep') && drop.has('raw_deep') && drop.has('far_deep') && !drop.has('mem_other'), [...drop])

const refs = turnRefsOfCandidate(db, aid, { source: 'loop', id: 'ev2_deep' })
check('ev2 件经 event_members 追到轮次', refs.has('turn_deep'), [...refs])

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
