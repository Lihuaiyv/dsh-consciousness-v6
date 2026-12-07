// W0-D 回归：硬清单条记忆时，HIDE / UNHIDE 的时效记录不跟着删；purge.keep_hide=off 回旧行为。
// 运行：node test/w0-purge-hide.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { attachDb } from '../src/algo/index.js'
import { setFlag } from '../src/kernel.js'
import { purgeExpired } from '../src/modules/ops.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w0-purge-'))
const db = openDb(path.join(dir, 'app.db'))
attachDb(db)
const aid = 'agt_w0_d'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'W0D', 'daily', 'active', now())

const old = new Date(Date.now() - 8 * 86400000).toISOString()
const insMem = db.prepare(`INSERT INTO memory_items(id,agent_id,type,mark,text,source,w0,weight,stability,difficulty,
  last_decay_at,valid_at,invalid_at,status,created_at,deleted_at,version)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
const insTl = db.prepare('INSERT INTO memory_timeline(agent_id,memory_id,op,at,reason) VALUES(?,?,?,?,?)')

function seed (mid) {
  insMem.run(mid, aid, 'fact', 'normal', '要被清掉的记忆', 'manual',
    0.5, 0.9, 1, 5, old, null, null, 'soft_deleted', old, old, 1)
  insTl.run(aid, mid, 'HIDE', old, 'manual')
  insTl.run(aid, mid, 'ADD', old, 'birth')
}
seed('mem_hide_a')
purgeExpired(db)
check('正文被硬清', !db.prepare('SELECT 1 FROM memory_items WHERE id=?').get('mem_hide_a'))
check('HIDE 记录不跟着删', db.prepare("SELECT COUNT(*) n FROM memory_timeline WHERE memory_id=? AND op='HIDE'").get('mem_hide_a').n === 1)
check('非 HIDE 记录照常清', db.prepare("SELECT COUNT(*) n FROM memory_timeline WHERE memory_id=? AND op='ADD'").get('mem_hide_a').n === 0)

// 开关关掉：回旧行为，连 HIDE 记录一起删
setFlag(db, 'purge.keep_hide', 'off')
seed('mem_hide_b')
purgeExpired(db)
check('keep_hide=off 回旧行为（HIDE 也删）',
  db.prepare("SELECT COUNT(*) n FROM memory_timeline WHERE memory_id=? AND op='HIDE'").get('mem_hide_b').n === 0)

try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* windows 锁 */ }
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
