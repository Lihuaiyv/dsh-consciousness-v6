// W8-5 接线：事实跟着出处走——支撑轮全被忘则事实被丢，部分被忘不丢。
// 运行：node test/w8-fact-forget-visible.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { forgottenItemIds } from '../src/modules/visibility.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-fvis-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_fvis'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'F', 'daily', 'active', now())

const mkFrag = (id, turn) => db.prepare(
  `INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)`,
).run(id, aid, 's1', turn, 1, 'user', 'text ' + id, now(), '2026-12-09')
mkFrag('f1', 't1')
mkFrag('f2', 't2')
mkFrag('f3', 't3')
mkFrag('f4', 't4')

const mkMem = (id) => db.prepare('INSERT INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .run(id, aid, 'fact', 'x', 'nightly-candidate', now(), now())
const mkSupport = (mid, fid) => db.prepare('INSERT INTO memory_support(memory_id,fragment_id,quote,via) VALUES(?,?,?,?)')
  .run(mid, fid, 'quote ' + fid, 'candidate')
const forgetTurn = (t) => db.prepare('INSERT INTO forgotten_turn(agent_id,turn_id,actor,at,undone_at) VALUES(?,?,?,?,NULL)')
  .run(aid, t, 'user', now())

mkMem('mem_all')   // 两条支撑都被忘 -> 丢
mkSupport('mem_all', 'f1')
mkSupport('mem_all', 'f2')
mkMem('mem_part')  // 只忘一条 -> 不丢
mkSupport('mem_part', 'f1')
mkSupport('mem_part', 'f3')
mkMem('mem_none')  // 没忘 -> 不丢
mkSupport('mem_none', 'f4')

forgetTurn('t1')
forgetTurn('t2')

const items = [{ id: 'mem_all' }, { id: 'mem_part' }, { id: 'mem_none' }]
const drop = forgottenItemIds(db, aid, items)
check('all supports forgotten -> dropped', drop.has('mem_all'), [...drop])
check('partial forgotten -> kept', !drop.has('mem_part'), [...drop])
check('none forgotten -> kept', !drop.has('mem_none'), [...drop])

// 撤回一条忘 -> mem_all 变成部分 -> 不丢
db.prepare("UPDATE forgotten_turn SET undone_at=? WHERE agent_id=? AND turn_id='t2'").run(now(), aid)
const drop2 = forgottenItemIds(db, aid, items)
check('undo one turn -> no longer dropped', !drop2.has('mem_all'), [...drop2])

// 5. 无 support 的老事实不许被 HIDE：即使 source_turn_id 指向被忘的轮
{
  db.prepare('INSERT INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at,source_turn_id) VALUES(?,?,?,?,?,?,?,?)')
    .run('mem_legacy', aid, 'fact', '旧事实没有 support', 'manual', now(), now(), 't1')
  const d = forgottenItemIds(db, aid, [{ id: 'mem_legacy' }])
  check('fact without support is NOT dropped', !d.has('mem_legacy'), [...d])
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
