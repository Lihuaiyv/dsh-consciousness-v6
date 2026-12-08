// W1-6c 回归：注入读口（retrieve）出口过忘口——被忘轮次对应的记忆不进结果。
// 运行：node test/w1-retrieve-forget.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { hideMemory } from '../src/modules/timeline.js'
import { retrieve } from '../src/modules/retrieve.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w1-ret-')), 'app.db'))
const aid = 'agt_w1_ret'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)
db.prepare(`INSERT INTO memory_items(id,agent_id,type,mark,text,source,w0,weight,stability,difficulty,
  last_decay_at,valid_at,invalid_at,status,source_turn_id,created_at,deleted_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('mem_ret', aid, 'fact', 'normal', '那件要忘的事', 'manual', 0.5, 0.8, 1, 5, nowIso, null, null, 'active', 'turn_ret', nowIso, null, 1)
db.prepare('INSERT INTO memory_fts(id, text) VALUES(?,?)').run('mem_ret', '那件要忘的事')

const r1 = retrieve(db, aid, '那件要忘的事', { k: 5 })
check('忘之前检索得到', (r1.items || []).some((x) => x.id === 'mem_ret'), (r1.items || []).map((x) => x.id))

hideMemory(db, aid, 'mem_ret', { reason: 'user' })
const r2 = retrieve(db, aid, '那件要忘的事', { k: 5 })
check('忘之后检索不到', !(r2.items || []).some((x) => x.id === 'mem_ret'), (r2.items || []).map((x) => x.id))

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
