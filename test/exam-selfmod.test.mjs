/**
 * 自修改 · 考卷
 *
 * 管的是「没过闸就不能改」。不批准、不回滚、不调用模型。
 *
 * 运行：node test/exam-selfmod.test.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { seedDrive } from '../src/modules/drive.js'
import { legitimacy, runGates } from '../src/modules/selfmod.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-selfmod-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_selfmod'
const stamp = '2026-11-30T09:00:00.000Z'

const missing = legitimacy(db, 'nobody', null)
check('没有这个人，合法性不过', missing.pass === false && missing.reasons.some((r) => r.code === 'NO_AGENT'), missing)

db.prepare('INSERT INTO agents(id,name,status,created_at) VALUES(?,?,?,?)').run(aid, 'selfmod', 'paused', stamp)
const paused = legitimacy(db, aid, null)
check('暂停了，写一律拒', paused.pass === false && paused.reasons.some((r) => r.code === 'PAUSED'), paused)

db.prepare('UPDATE agents SET status=? WHERE id=?').run('active', aid)
db.prepare('INSERT INTO taboos(id,agent_id,text,level,origin,created_at) VALUES(?,?,?,?,?,?)')
  .run('tab_root', aid, '不许改根', 'root', 'user', stamp)
const taboo = legitimacy(db, aid, { field: 'memory.recall.formula', after: '不许改根' })
check('碰上 root 禁忌，合法性不过', taboo.pass === false && taboo.reasons.some((r) => r.code === 'TABOO_ROOT'), taboo)

seedDrive(db, aid)
const g1 = runGates(db, aid, { change_class: 'C0', field: 'guard.budget.c3', before: 0, after: 1 })
const g1block = g1.find((g) => g.result === 'block')
check('护栏字段停在第一道闸', g1block && g1block.gate === 'G1' && g1block.code === 'RED_LINE', g1)

const g3 = runGates(db, aid, { change_class: 'C3', field: 'memory.recall.formula', before: 'a', after: 'b' })
const g3block = g3.find((g) => g.result === 'block')
check('档位没解锁，停在第三道闸', g3block && g3block.gate === 'G3' && String(g3block.reason || '').includes('未解锁'), g3)

console.log('\n通过 ' + pass + ' / ' + (pass + fail))
if (fail) process.exitCode = 1
