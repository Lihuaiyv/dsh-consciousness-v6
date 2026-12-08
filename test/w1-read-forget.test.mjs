// W1-6b 回归：被忘的那一轮不许被事件联想带出来。
// 运行：node test/w1-read-forget.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { hideMemory } from '../src/modules/timeline.js'
import { pickReadLine } from '../src/modules/read_port.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w1-rf-')), 'app.db'))
const aid = 'agt_w1_rf'
const old = new Date(Date.now() - 2 * 24 * 3600e3).toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', old)
db.prepare(`INSERT INTO cold_events
  (id,agent_id,title,story,who,start_at,end_at,turn_ids,quotes,cues,status,weight,quality,cut_rev,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('cev_rf', aid, '那件要忘的事', '那件事发生过。', '主人', old, old, '["turn_forget"]', '["x"]', '["双层麦辣鸡"]', '过去了', 0.5, 'model', 1, old)
db.prepare(`INSERT INTO hot_events
  (id,agent_id,title,story,cues,source_cold_ids,op,reason,version,active,state,want,ceiling,mentions,quality,created_at,changed_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('hev_rf', aid, '那件要忘的事', '那件事发生过。', '["双层麦辣鸡"]', JSON.stringify(['cev_rf']), 'born', 'x', 1, 1, '待联想', 0.8, 1.0, 0, 'model', old, old)
db.prepare(`INSERT INTO memory_items(id,agent_id,type,mark,text,source,w0,weight,stability,difficulty,
  last_decay_at,valid_at,invalid_at,status,source_turn_id,created_at,deleted_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('mem_rf', aid, 'fact', 'normal', '那件要忘的事', 'manual', 0.5, 0.5, 1, 5, old, null, null, 'active', 'turn_forget', old, null, 1)

const before = pickReadLine(db, aid, { query: '晚上想吃双层麦辣鸡' })
check('没忘之前能联想出来', !!before, before)

hideMemory(db, aid, 'mem_rf', { reason: 'user' })
const after = pickReadLine(db, aid, { query: '晚上想吃双层麦辣鸡' })
check('忘掉后不再被联想带出来', after == null, after)

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
