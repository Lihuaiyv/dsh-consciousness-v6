// 横竖交叉回归：忘口要管到「件」层。
// - forgottenItemIds 认 ev2_（件里任一成员轮被忘 → 整件丢）
// - 切事 loadRows 不读已忘轮
// - 日记素材不读含已忘轮的件
// 运行：node test/w2-forget-cross.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, localDay } from '../src/db.js'
import { writeEventsV2, loadRows } from '../src/modules/event_split_v2.js'
import { forgottenItemIds, forgottenTurnIds } from '../src/modules/visibility.js'
import { collectCandidates } from '../src/modules/diary.js'
import { recentDiaryLines } from '../src/modules/archive.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w2-fx-')), 'app.db'))
const aid = 'agt_w2_fx'
const day = '2026-12-01'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小叉', 'daily', 'active', nowIso)
const ins = db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
ins.run('raw_x1', aid, 'session-y', 't_keep', 1, 'user', '留着的这句话', day + 'T10:00:00.000Z', day)
ins.run('raw_x2', aid, 'session-y', 't_keep', 2, 'assistant', '留着的回答', day + 'T10:01:00.000Z', day)
ins.run('raw_x3', aid, 'session-y', 't_gone', 3, 'user', '要忘掉的这句话', day + 'T11:00:00.000Z', day)
ins.run('raw_x4', aid, 'session-y', 't_gone', 4, 'assistant', '要忘掉的回答', day + 'T11:01:00.000Z', day)
// 记忆里的忘口：忘掉 t_gone
db.prepare('INSERT INTO forgotten_turn(memory_id,agent_id,turn_id,at,actor,undone_at) VALUES(?,?,?,?,?,NULL)')
  .run('mem_x', aid, 't_gone', nowIso, 'user')
const evKeep = writeEventsV2(db, aid, { day, events: [{ title: '留着的件', summary: '留着', fragmentIds: ['raw_x1', 'raw_x2'] }], replace: false })
const evGone = writeEventsV2(db, aid, { day, events: [{ title: '要忘的件', summary: '忘掉', fragmentIds: ['raw_x3', 'raw_x4'] }], replace: false })

const forget = forgottenTurnIds(db, aid)
check('忘口集合里有 t_gone', forget.has('t_gone') && !forget.has('t_keep'), [...forget])

const drop = forgottenItemIds(db, aid, [{ id: evKeep.ids[0] }, { id: evGone.ids[0] }])
check('件层忘口：含已忘轮的件被丢', drop.has(evGone.ids[0]), [...drop])
check('件层忘口：干净件不被丢', !drop.has(evKeep.ids[0]), [...drop])

const loaded = loadRows(db, aid, day).clean.map((r) => r.id)
check('切事不读已忘轮', !loaded.includes('raw_x3') && !loaded.includes('raw_x4'), loaded)
check('切事仍读干净轮', loaded.includes('raw_x1') && loaded.includes('raw_x2'), loaded)

const cands = collectCandidates(db, aid, day).map((c) => c.id)
check('日记素材排掉含已忘轮的件', !cands.includes(evGone.ids[0]), cands)
check('日记素材保留干净件', cands.includes(evKeep.ids[0]), cands)

// 2026-12-08（横审 J3）：日记注入也要过忘口——含已忘轮的日子降级成「有一部分已经不说了」
const dToday = localDay()
db.prepare(`INSERT INTO diaries(id,agent_id,day,text,highlights,refs,source,version,late,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
  .run('di_x', aid, dToday, '2026年12月1日\n这一天写了一点事。', '[]',
    JSON.stringify({ v: 2, day: dToday, events: [evGone.ids[0]] }), 'model', 1, 0, nowIso, nowIso)
const lines = recentDiaryLines(db, aid, 3, 200)
check('日记注入排掉含已忘轮的那天', lines.some((l) => l.includes('有一部分已经不说了')), lines)

// 旧篇没有 events。藏的时刻取本地凌晨 1 点（UTC 还在前一天），应按本地日藏起来。
const morning = new Date(dToday + 'T01:00:00').toISOString()
db.prepare('UPDATE diaries SET text=?, refs=? WHERE id=?').run('标题\n旧篇正文还在。', '{}', 'di_x')
db.prepare('UPDATE forgotten_turn SET at=?, undone_at=NULL WHERE memory_id=?').run(morning, 'mem_x')
const oldHidden = recentDiaryLines(db, aid, 3, 200)
check('旧篇按本地日藏起来（不拿 UTC 日期比）', oldHidden.some((l) => l.includes('有一部分已经不说了')), oldHidden)
db.prepare('UPDATE forgotten_turn SET undone_at=? WHERE memory_id=?').run(nowIso, 'mem_x')
const afterUndo = recentDiaryLines(db, aid, 3, 200)
check('撤销之后旧篇不再被藏', afterUndo.some((l) => l.includes('旧篇正文')) && !afterUndo.some((l) => l.includes('有一部分已经不说了')), afterUndo)

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
