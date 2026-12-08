// W1-6d 回归（加强版）：memory_search 默认 brief 模式也必须过忘口。
// 关键：不再靠 hideMemory 改状态（那样「召回不到」会假绿），而是让记忆 active、只插 forgotten_turn 行。
// 运行：node test/w1-recall-forget.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { recallTool } from '../src/modules/recall_tool.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w1-rc-')), 'app.db'))
const aid = 'agt_w1_rc'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)
db.prepare(`INSERT INTO memory_items(id,agent_id,type,mark,text,source,w0,weight,stability,difficulty,
  last_decay_at,valid_at,invalid_at,status,source_turn_id,created_at,deleted_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('mem_rc', aid, 'fact', 'normal', '那件要忘的事', 'manual', 0.5, 0.8, 1, 5, nowIso, null, null, 'active', 'turn_rc', nowIso, null, 1)
db.prepare('INSERT INTO memory_fts(id, text) VALUES(?,?)').run('mem_rc', '那件要忘的事')

// 记忆仍是 active，只在只追加账里标「这轮被藏了」
db.prepare('INSERT INTO forgotten_turn(memory_id,agent_id,turn_id,at,actor,undone_at) VALUES(?,?,?,?,?,NULL)')
  .run('mem_rc', aid, 'turn_rc', nowIso, 'user')

const r1 = await recallTool(db, aid, { query: '那件要忘的事', layers: ['memory'], k: 5 })
check('brief 模式：忘得掉', !(r1.items || []).some((x) => x.id === 'mem_rc'), (r1.items || []).map((x) => x.id))
const r2 = await recallTool(db, aid, { query: '那件要忘的事', layers: ['memory'], k: 5, detail: 'full' })
check('full 模式：也忘得掉', !(r2.items || []).some((x) => x.id === 'mem_rc'), (r2.items || []).map((x) => x.id))

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
