// W3-2 回归：memory_search 的「件」层（event）。
// 运行：node test/w3-recall-event.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { recallTool, LAYERS, DEFAULT_LAYERS } from '../src/modules/recall_tool.js'
import { searchEpisodes } from '../src/modules/retrieve.js'
import { setFlag } from '../src/kernel.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w3re-')), 'app.db'))
const aid = 'agt_w3re'
const day = '2026-12-01'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小搜', 'daily', 'active', nowIso)
db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,cues,quality,confidence,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run('ev2_sea', aid, day, '海边散步', '去海边走了一圈，风很大。', day + 'T10:00:00.000Z', day + 'T10:30:00.000Z', '["t1"]', '["海边散步"]', 'model', 0.8, nowIso)

check('LAYERS 有件层', LAYERS.includes('event'), LAYERS)
check('默认层含件层', DEFAULT_LAYERS.includes('event'), DEFAULT_LAYERS)

const out = await recallTool(db, aid, { query: '海边散步', layers: ['event'], detail: 'brief' })
const items = out.items || []
check('件层能查回 ev2 件', items.length >= 1 && items.every((i) => String(i.id).startsWith('ev2_')), items.map((i) => i.id))
check('件层带时间（不是空）', items.length >= 1 && !!items[0].at, items[0])
db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,quality,confidence,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run('ev2_wild', aid, day, 'ab', '', day + 'T11:00:00.000Z', day + 'T11:10:00.000Z', '[]', 'model', 0.5, nowIso)
db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,quality,confidence,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run('ev2_lit', aid, day, 'a_XY字面', '', day + 'T12:00:00.000Z', day + 'T12:10:00.000Z', '[]', 'model', 0.5, nowIso)
const wild = await recallTool(db, aid, { query: 'a_XY', layers: ['event'], detail: 'brief' })
const wids = (wild.items || []).map((i) => i.id)
check('件层的下划线按字面匹配', wids.includes('ev2_lit') && !wids.includes('ev2_wild'), wids)
db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,quality,confidence,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run('ev2_shut', aid, day, '封口专名甲', '', day + 'T13:00:00.000Z', day + 'T13:10:00.000Z', '[]', 'model', 0.5, nowIso)
db.prepare('INSERT INTO event_state(event_id,agent_id,day,status,updated_at) VALUES(?,?,?,?,?)').run('ev2_shut', aid, day, 'closed', nowIso)
const shut = await recallTool(db, aid, { query: '封口专名甲', layers: ['event'], detail: 'brief' })
check('件层不返回只在 event_state 封口的件', !(shut.items || []).some((i) => i.id === 'ev2_shut'), (shut.items || []).map((i) => i.id))
setFlag(db, 'read.port.v2', 'on')
const ep = searchEpisodes(db, aid, '封口专名甲')
check('searchEpisodes 同样不返回只在 event_state 封口的件', !ep.some((i) => i.id === 'ev2_shut'), ep.map((i) => i.id))

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
