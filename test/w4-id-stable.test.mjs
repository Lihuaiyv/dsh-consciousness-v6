// W4 前置门②：同一天重切两次，件 id diff = 0；event_state 覆盖 = 件数；业务状态不被重切冲掉。
// 运行：node test/w4-id-stable.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { writeEventsV2 } from '../src/modules/event_split_v2.js'

let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w4-id-')), 'app.db'))
const aid = 'agt_w4_id'
const day = '2026-12-01'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)
const ins = db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
for (let i = 1; i <= 6; i++) ins.run('f' + i, aid, 's1', 't' + i, i, i % 2 ? 'user' : 'assistant', '第' + i + '句原话', day + 'T10:0' + i + ':00.000Z', day)

const eventsOf = () => db.prepare('SELECT id FROM events_v2 WHERE agent_id=? AND day=? ORDER BY id').all(aid, day).map((r) => r.id)
// 用现有成员反推「切好的两件」，模拟同一天重切
const groupsOf = () => db.prepare(`SELECT e.id, e.title, e.summary,
  (SELECT GROUP_CONCAT(m.fragment_id) FROM (SELECT fragment_id FROM event_members WHERE event_id=e.id ORDER BY fragment_id) m) fids
  FROM events_v2 e WHERE e.agent_id=? AND e.day=? ORDER BY e.start_at`).all(aid, day)
const eventsForRecut = () => groupsOf().map((g) => ({
  title: g.title, summary: g.summary,
  fragmentIds: String(g.fids || '').split(',').filter(Boolean),
}))

// 第一次切：两件
const r1 = writeEventsV2(db, aid, { day, replace: true, events: [
  { title: '第一件', summary: '第一件的事', fragmentIds: ['f1', 'f2', 'f3'] },
  { title: '第二件', summary: '第二件的事', fragmentIds: ['f4', 'f5', 'f6'] },
] })
const ids1 = eventsOf()
check('首次切出两件', ids1.length === 2 && r1.added === 2, { r1, ids1 })

// 重切两次（同内容）：id 必须一模一样
const r2 = writeEventsV2(db, aid, { day, replace: true, events: eventsForRecut() })
const ids2 = eventsOf()
const r3 = writeEventsV2(db, aid, { day, replace: true, events: eventsForRecut() })
const ids3 = eventsOf()
check('重切两次 id diff = 0', JSON.stringify(ids1) === JSON.stringify(ids2) && JSON.stringify(ids2) === JSON.stringify(ids3), { ids1, ids2, ids3, r2, r3 })
check('event_state 覆盖 = 件数', db.prepare('SELECT COUNT(*) n FROM event_state WHERE agent_id=? AND day=?').get(aid, day).n === ids3.length, db.prepare('SELECT COUNT(*) n FROM event_state WHERE agent_id=? AND day=?').get(aid, day).n)

// 业务状态（挂着）在重切后仍保留（不传 status 时不清空）
db.prepare("UPDATE events_v2 SET status='挂着' WHERE id=?").run(ids1[0])
db.prepare("UPDATE event_state SET status='挂着' WHERE event_id=?").run(ids1[0])
writeEventsV2(db, aid, { day, replace: true, events: eventsForRecut() })
const st = db.prepare('SELECT status FROM events_v2 WHERE id=?').get(ids1[0])
const st2 = db.prepare('SELECT status FROM event_state WHERE event_id=?').get(ids1[0])
check('重切不清空业务状态（events_v2）', st && st.status === '挂着', st)
check('重切不清空业务状态（event_state）', st2 && st2.status === '挂着', st2)

// 成员不悬空、无重复
check('成员不悬空', db.prepare('SELECT COUNT(*) n FROM event_members m WHERE NOT EXISTS (SELECT 1 FROM fragments f WHERE f.id=m.fragment_id)').get().n === 0)
check('成员无重复', db.prepare('SELECT COUNT(*) n FROM (SELECT event_id,fragment_id,COUNT(*) c FROM event_members GROUP BY event_id,fragment_id HAVING c>1)').get().n === 0)

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
