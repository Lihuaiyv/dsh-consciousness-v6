// W3-2 回归：recent 层——今天刚说、还没被切成件的原文。
// 运行：node test/w3-recent.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { recallTool, LAYERS } from '../src/modules/recall_tool.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w3rc-')), 'app.db'))
const aid = 'agt_w3rc'
const now = new Date().toISOString()
const nowIso = now
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小近', 'daily', 'active', nowIso)
const ins = db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
// 今天、没被切件
ins.run('raw_today', aid, 'session-a', 't1', 1, 'user', '今天说了一句海边的事', now, now.slice(0, 10))
// 今天、但已经是件成员（不该进 recent）
ins.run('raw_in_ev', aid, 'session-a', 't2', 2, 'user', '今天说了一句海边的另一件事', now, now.slice(0, 10))
db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,quality,confidence,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run('ev2_a', aid, now.slice(0, 10), '海边的事', '摘要', now, now, '["t2"]', 'model', 0.8, nowIso)
db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)').run('ev2_a', 'raw_in_ev', aid, now.slice(0, 10))

check('LAYERS 有 recent', LAYERS.includes('recent'), LAYERS)
const out = await recallTool(db, aid, { query: '海边的事情', layers: ['recent'], detail: 'brief' })
const ids = (out.items || []).map((i) => i.id)
check('recent 查得到今天没进件的碎片', ids.includes('raw_today'), ids)
check('recent 不重复给已进件的碎片', !ids.includes('raw_in_ev'), ids)
ins.run('raw_wild', aid, 'session-a', 't3', 3, 'user', 'ab', now, now.slice(0, 10))
ins.run('raw_lit', aid, 'session-a', 't4', 4, 'user', 'a_XY字面', now, now.slice(0, 10))
const wild = await recallTool(db, aid, { query: 'a_XY', layers: ['recent'], detail: 'brief' })
const wids = (wild.items || []).map((i) => i.id)
check('recent 的下划线按字面匹配', wids.includes('raw_lit') && !wids.includes('raw_wild'), wids)

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
