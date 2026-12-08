// W2-2 回归：件 id 去 title（改标题/重切沿用同一 id）；重切不删行、状态不降；成员重写不悬空。
// 运行：node test/w2-event-id.test.mjs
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

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w2-ev-')), 'app.db'))
const aid = 'agt_w2_ev'
const day = '2026-12-01'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)
const ins = db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
ins.run('raw_a1', aid, 's1', 't1', 1, 'user', '第一句', day + 'T10:00:00.000Z', day)
ins.run('raw_a2', aid, 's1', 't1', 2, 'assistant', '第二句', day + 'T10:01:00.000Z', day)

const ev1 = writeEventsV2(db, aid, {
  day,
  events: [{ title: '旧标题', summary: '摘要一', fragmentIds: ['raw_a1', 'raw_a2'] }],
  replace: true,
})
const id1 = ev1.ids[0]
check('第一次切出件', !!id1 && ev1.added === 1, ev1)

// 改标题重切：同首末碎片 → 沿用同一 id
const ev2 = writeEventsV2(db, aid, {
  day,
  events: [{ title: '新标题', summary: '摘要二', fragmentIds: ['raw_a1', 'raw_a2'] }],
  replace: true,
})
check('改标题重切沿用同一 id', ev2.ids[0] === id1, { id1, ids2: ev2.ids })
const row = db.prepare('SELECT title, status FROM events_v2 WHERE id=?').get(id1)
check('内容更新了', row && row.title === '新标题', row)
check('行数没有变（不删行）', db.prepare('SELECT COUNT(*) n FROM events_v2 WHERE agent_id=? AND day=?').get(aid, day).n === 1)
check('成员没有悬空/重复', db.prepare('SELECT COUNT(*) n FROM event_members WHERE event_id=?').get(id1).n === 2)

// 2026-12-07（W2-2b）：件能带 feel_id（情绪接缝）
const ev3 = writeEventsV2(db, aid, {
  day,
  events: [{ title: '带情绪的件', summary: '摘要三', fragmentIds: ['raw_a1', 'raw_a2'], feelId: 'afe_1' }],
  replace: true,
})
check('件写入 feel_id', db.prepare('SELECT feel_id FROM events_v2 WHERE id=?').get(id1)?.feel_id === 'afe_1', ev3)

// 2026-12-07（W2-2 修）：重切后配不上的旧件要封口（保留行）
ins.run('raw_b1', aid, 's1', 't2', 1, 'user', '另一段的第一句', day + 'T12:00:00.000Z', day)
ins.run('raw_b2', aid, 's1', 't2', 2, 'assistant', '另一段的第二句', day + 'T12:01:00.000Z', day)
const ev4 = writeEventsV2(db, aid, {
  day,
  events: [{ title: '另一件', summary: '另一件的摘要', fragmentIds: ['raw_b1', 'raw_b2'] }],
  replace: true,
})
// 2026-12-08（W3 横审）：封口值从 '收起' 改成 'closed'（避免和业务占位值撞车）
const ghost = db.prepare("SELECT id, status FROM events_v2 WHERE id=? AND id<>?").get(id1, ev4.ids[0])
check('配不上的旧件被标 closed', ghost && ghost.status === 'closed', { ghost, ev4 })

// 2026-12-08（复查）：replace=off 时同 id 不再静默 skipped——内容（标题/摘要/抓手）要更新，成员重写。
const evOff = writeEventsV2(db, aid, {
  day,
  events: [{ title: '只追加模式的更新', summary: '摘要 off', fragmentIds: ['raw_a1', 'raw_a2'] }],
  replace: false,
})
const rowOff = db.prepare('SELECT title FROM events_v2 WHERE id=?').get(id1)
check('replace=off 同 id 也更新内容（不静默跳过）', evOff.ids[0] === id1 && rowOff && rowOff.title === '只追加模式的更新', { evOff, rowOff })
check('replace=off 不增行', db.prepare('SELECT COUNT(*) n FROM events_v2 WHERE agent_id=? AND day=?').get(aid, day).n === 2, db.prepare('SELECT COUNT(*) n FROM events_v2 WHERE agent_id=? AND day=?').get(aid, day).n)

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
