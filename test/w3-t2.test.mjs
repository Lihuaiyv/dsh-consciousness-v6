// W3-2 回归：T2 = 件（read.port.v2=on 读 events_v2，off 读 episodes）。
// 运行：node test/w3-t2.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { searchEpisodes } from '../src/modules/retrieve.js'
import { setFlag } from '../src/kernel.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w3t2-')), 'app.db'))
const aid = 'agt_w3t2'
const day = '2026-12-01'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小件', 'daily', 'active', nowIso)
db.prepare(`INSERT INTO episodes(id,agent_id,day,session_id,start_at,end_at,turns,title,summary,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?)`).run('ep_seed', aid, day, 's1', day + 'T09:00:00.000Z', day + 'T09:30:00.000Z', 2, '海水很凉', '旧纪要：去海边踩水。', nowIso)
db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,cues,quality,confidence,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run('ev2_wave', aid, day, '海边散步', '件：去海边走了一圈。', day + 'T10:00:00.000Z', day + 'T10:30:00.000Z', '["t1"]', '["海边散步"]', 'model', 0.8, nowIso)

setFlag(db, 'read.port.v2', 'on')
const on = searchEpisodes(db, aid, '海边')
check('on：T2 来自件（ev2_）', on.length >= 1 && on.every((r) => String(r.id).startsWith('ev2_')), on.map((r) => r.id))
check('on：件带 start_at 当时间（不是 day 的零点）', (on.find((r) => r.id === 'ev2_wave') || {}).created_at === day + 'T10:00:00.000Z', on)

setFlag(db, 'read.port.v2', 'off')
const off = searchEpisodes(db, aid, '海边')
check('off：T2 仍读旧纪要（ep_）', off.length >= 1 && off.every((r) => String(r.id).startsWith('ep_')), off.map((r) => r.id))

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
