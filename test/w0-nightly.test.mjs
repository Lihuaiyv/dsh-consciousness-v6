// W0-B 回归：夜间巩固返回不再引用未定义的 episodes；steps 末尾有 _summary（real / skipped / work_skipped）。
// 运行：node test/w0-nightly.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { attachDb } from '../src/algo/index.js'
import { runNightly, localDay } from '../src/modules/nightly.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w0-nightly-'))
const db = openDb(path.join(dir, 'app.db'))
attachDb(db)
const aid = 'agt_w0'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'W0', 'daily', 'active', now())

const yDay = localDay(new Date(Date.now() - 86400000))
const ins = db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,tool,meta,created_at,day) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
ins.run('raw_w0_1', aid, 's_w0', null, 1, 'user', '昨天去看了海，风很大', null, null, yDay + 'T10:00:00.000Z', yDay)
ins.run('raw_w0_2', aid, 's_w0', null, 2, 'assistant', '记得多穿一件', null, null, yDay + 'T10:01:00.000Z', yDay)

const out = await runNightly(db, aid, {
  day: yDay,
  force: true,
  merge: false,
  chat: async () => '昨天去看了海。风很大，回来的时候还想着那阵风。',
})

check('返回里不再引用未定义的 episodes', !Object.prototype.hasOwnProperty.call(out, 'episodes'), Object.keys(out))
const sum = (out.steps || []).find((s) => s.step === '_summary')
check('steps 末尾有 _summary（real / skipped / work_skipped）',
  !!sum && Number.isFinite(sum.real) && Number.isFinite(sum.skipped) && Number.isFinite(sum.work_skipped), sum)

// 汇总只加一笔，不重复
check('_summary 只有一笔', (out.steps || []).filter((s) => s.step === '_summary').length === 1)

try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* windows 锁 */ }
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
