// W2 回归：feel 按时间窗贴件（不再按下标一对一——多会话会贴错）。
// 运行：node test/w2-feel-link.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { linkFeelEvents } from '../src/modules/feel_link.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w2-feel-')), 'app.db'))
const aid = 'agt_w2_feel'
const day = '2026-12-01'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)

const insEv = db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,quality,created_at,feel_id)
  VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
// 两件：A 在 10:00~10:30，B 在 12:00~12:30（故意让 A 在后、B 在前，按下标贴会贴反）
insEv.run('ev2_b', aid, day, '中午那件', '中午干的事', '2026-12-01T12:00:00.000Z', '2026-12-01T12:30:00.000Z', '["t2"]', 'model', nowIso, null)
insEv.run('ev2_a', aid, day, '上午那件', '上午干的事', '2026-12-01T10:00:00.000Z', '2026-12-01T10:30:00.000Z', '["t1"]', 'model', nowIso, null)
insEv.run('ev2_keep', aid, day, '已有 feel 的件', '不该被覆盖', '2026-12-01T14:00:00.000Z', '2026-12-01T14:30:00.000Z', '["t3"]', 'model', nowIso, 'feel_old')
const insFeel = db.prepare(`INSERT INTO affect_feel(id,agent_id,at,text,label,fast,slow,total,session_id,source,turn_id)
  VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
insFeel.run('feel_1010', aid, '2026-12-01T10:10:00.000Z', '上午的感觉', 'calm', 0.2, 0.3, 0.2, 's1', 'model', 't1')
insFeel.run('feel_1210', aid, '2026-12-01T12:10:00.000Z', '中午的感觉', 'joy', 0.2, 0.3, 0.2, 's2', 'model', 't2')
insFeel.run('feel_1500', aid, '2026-12-01T15:00:00.000Z', '下午的感觉', 'flat', 0.2, 0.3, 0.2, 's3', 'model', 't9')

const n = linkFeelEvents(db, aid, day)
const get = (id) => db.prepare('SELECT feel_id FROM events_v2 WHERE id=?').get(id).feel_id
check('按时间贴对（上午件 = 10:10 的 feel）', get('ev2_a') === 'feel_1010', { a: get('ev2_a'), n })
check('按时间贴对（中午件 = 12:10 的 feel）', get('ev2_b') === 'feel_1210', { b: get('ev2_b'), n })
check('已有 feel 的件不被覆盖', get('ev2_keep') === 'feel_old', get('ev2_keep'))
check('回填件数 = 2', n === 2, n)

// 幂等：再跑一次不重复填、件数 0
const n2 = linkFeelEvents(db, aid, day)
check('可重复跑，幂等', n2 === 0, n2)

// 窗口外（15:00 的 feel）不贴到 14:00~14:30 的件上（超过 30 分钟）
const db2 = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w2-feel2-')), 'app.db'))
db2.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run('agt2', '小测2', 'daily', 'active', nowIso)
db2.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,quality,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?)`).run('ev2_far', 'agt2', day, '上午的件', '上午', '2026-12-01T10:00:00.000Z', '2026-12-01T10:30:00.000Z', '["t1"]', 'model', nowIso)
db2.prepare(`INSERT INTO affect_feel(id,agent_id,at,text,label,fast,slow,total,session_id,source,turn_id)
  VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run('feel_pm', 'agt2', '2026-12-01T15:00:00.000Z', '下午', 'flat', 0.2, 0.3, 0.2, 's1', 'model', 't1')
linkFeelEvents(db2, 'agt2', day)
check('窗口外的 feel 不贴', db2.prepare("SELECT feel_id FROM events_v2 WHERE id='ev2_far'").get().feel_id == null, db2.prepare("SELECT feel_id FROM events_v2 WHERE id='ev2_far'").get())
db2.close()

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
