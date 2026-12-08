// W1-6 回归：forgotten_turn 只追加账——HIDE 写、UNHIDE 撤、门禁不算、旧反推仍兼容。
// 运行：node test/w1-forget-v2.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { hideMemory, unhideMemory } from '../src/modules/timeline.js'
import { forgottenTurnIds, forgottenMemoryIds } from '../src/modules/visibility.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w1-forget-')), 'app.db'))
const aid = 'agt_w1_f'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)
const ins = db.prepare(`INSERT INTO memory_items(id,agent_id,type,mark,text,source,w0,weight,stability,difficulty,
  last_decay_at,valid_at,invalid_at,status,source_turn_id,created_at,deleted_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
ins.run('mem_a', aid, 'fact', 'normal', '该忘的那件事', 'manual', 0.5, 0.5, 1, 5, nowIso, null, null, 'active', 'turn_a', nowIso, null, 1)
ins.run('mem_b', aid, 'fact', 'normal', '门禁拒收的那条', 'manual', 0.5, 0.5, 1, 5, nowIso, null, null, 'active', 'turn_b', nowIso, null, 1)

hideMemory(db, aid, 'mem_a', { reason: 'user' })
check('HIDE 写进只追加账', forgottenTurnIds(db, aid).has('turn_a'), [...forgottenTurnIds(db, aid)])
check('账里一行且未撤销', db.prepare("SELECT COUNT(*) n FROM forgotten_turn WHERE memory_id='mem_a' AND undone_at IS NULL").get().n === 1)
check('已忘记忆集合含它', forgottenMemoryIds(db, aid).has('mem_a'))

unhideMemory(db, aid, 'mem_a', { reason: 'user' })
check('UNHIDE 后轮次恢复', !forgottenTurnIds(db, aid).has('turn_a'), [...forgottenTurnIds(db, aid)])
check('UNHIDE 后记忆恢复', !forgottenMemoryIds(db, aid).has('mem_a'), [...forgottenMemoryIds(db, aid)])
check('账里留下 undone_at（不删行）', db.prepare("SELECT undone_at FROM forgotten_turn WHERE memory_id='mem_a'").get().undone_at != null)

// 门禁拒收不算用户要忘
hideMemory(db, aid, 'mem_b', { reason: 'gate', actor: 'gate' })
check('actor=gate 不进只追加账', !forgottenTurnIds(db, aid).has('turn_b'), [...forgottenTurnIds(db, aid)])
check('actor=gate 也不算已忘', !forgottenMemoryIds(db, aid).has('mem_b'))

// 老账兼容：只有 memory_timeline，没有 forgotten_turn 行，也要能反推出来
db.prepare("INSERT INTO memory_timeline(agent_id,memory_id,op,at,reason) VALUES(?,?,?,?,?)").run(aid, 'mem_b', 'HIDE', nowIso, 'legacy')
check('旧反推仍兼容', forgottenTurnIds(db, aid).has('turn_b'), [...forgottenTurnIds(db, aid)])

// 无链记忆：source_turn_id 为空，±12h 内有碎片 → 按最近轮次近似进账（判官 D 判-1）
const day = new Date().toISOString().slice(0, 10)
ins.run('mem_nolink', aid, 'fact', 'normal', '没有轮次链的记忆', 'manual', 0.5, 0.5, 1, 5, nowIso, null, null, 'active', null, nowIso, null, 1)
db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('raw_near', aid, 's_near', 'turn_near', 1, 'user', '附近那句', nowIso, day)
hideMemory(db, aid, 'mem_nolink', { reason: 'user' })
check('无链记忆也能进账（approx=1）', db.prepare("SELECT approx FROM forgotten_turn WHERE memory_id='mem_nolink'").get()?.approx === 1)
check('无链记忆近似轮次能查到', forgottenTurnIds(db, aid).has('turn_near'))

// UNHIDE 不覆盖 HIDE 时间（判-2）
const atH = db.prepare("SELECT at FROM forgotten_turn WHERE memory_id='mem_nolink'").get().at
unhideMemory(db, aid, 'mem_nolink', { reason: 'user' })
const atU = db.prepare("SELECT at FROM forgotten_turn WHERE memory_id='mem_nolink'").get().at
check('UNHIDE 不覆盖 HIDE 时间', atH === atU)

// 非 user 的 UNHIDE 不算撤销（判-2）
ins.run('mem_gateundo', aid, 'fact', 'normal', '别人撤的不算', 'manual', 0.5, 0.5, 1, 5, nowIso, null, null, 'active', 'turn_gateundo', nowIso, null, 1)
hideMemory(db, aid, 'mem_gateundo', { reason: 'user' })
db.prepare('INSERT INTO memory_timeline(agent_id,memory_id,op,at,actor) VALUES(?,?,?,?,?)').run(aid, 'mem_gateundo', 'UNHIDE', nowIso, 'gate')
check('非 user 的 UNHIDE 不清掉已忘', forgottenMemoryIds(db, aid).has('mem_gateundo'))

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
