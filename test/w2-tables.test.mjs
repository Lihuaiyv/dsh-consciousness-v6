// W2/W0 补表回归：event_state / turn_bridge / pipeline_runs 三张表存在且写口接上
// 运行：node test/w2-tables.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { writeEventsV2 } from '../src/modules/event_split_v2.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w2t-')), 'app.db'))
const aid = 'agt_w2t'
const day = '2026-12-01'
const now = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)').run(aid, '小表', 'daily', 'active', now)
const ins = db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
ins.run('raw_t1', aid, 's1', 'turn_t1', 1, 'user', '第一句话', day + 'T10:00:00.000Z', day)
ins.run('raw_t2', aid, 's1', 'turn_t2', 2, 'assistant', '第二句话', day + 'T10:01:00.000Z', day)

const has = (t) => { try { db.prepare('SELECT 1 FROM ' + t + ' LIMIT 1').get(); return true } catch { return false } }
check('pipeline_runs 表存在', has('pipeline_runs'))
check('event_state 表存在', has('event_state'))
check('turn_bridge 表存在', has('turn_bridge'))

const ev = writeEventsV2(db, aid, { day, events: [{ title: '一件事', summary: '摘要', fragmentIds: ['raw_t1', 'raw_t2'], status: '过去了', weight: 0.7 }] })
const id = ev.ids[0]
const st = db.prepare('SELECT status, weight FROM event_state WHERE event_id=?').get(id)
check('件写了 event_state（状态+权重）', st && st.status === '过去了' && Number(st.weight) === 0.7, st)
const tb = db.prepare('SELECT turn_id, event_id FROM turn_bridge WHERE agent_id=? ORDER BY turn_id').all(aid)
check('件写了 turn_bridge（轮 → 件）', tb.length === 2 && tb.every((r) => r.event_id === id), tb)

// 重切（同首末）应更新 event_state 而不是炸
const ev2 = writeEventsV2(db, aid, { day, events: [{ title: '改名', summary: '摘要2', fragmentIds: ['raw_t1', 'raw_t2'], status: '没过去' }], replace: true })
const st2 = db.prepare('SELECT status FROM event_state WHERE event_id=?').get(id)
check('重切后 event_state 跟着更新', ev2.ids[0] === id && st2 && st2.status === '没过去', { ev2, st2 })

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
