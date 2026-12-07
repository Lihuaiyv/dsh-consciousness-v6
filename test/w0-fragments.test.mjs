// W0-A 回归：碎片按「轮 + 文本」去重——同轮两段不同文本都留，同轮同文本重放只留一条。
// 运行：node test/w0-fragments.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { appendTurn } from '../src/modules/archive.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w0-frag-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_w0_a'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'W0A', 'daily', 'active', now())

const count = (turnId) => db.prepare('SELECT COUNT(*) n FROM fragments WHERE agent_id=? AND turn_id=?').get(aid, turnId).n

// 1. 同一轮、同一角色、两段不同文本：两段都要留下（M-01 的复现点）
{
  const a = appendTurn(db, aid, { sessionId: 's1', role: 'assistant', text: '第一段回话。', turnId: 't_seg' })
  const b = appendTurn(db, aid, { sessionId: 's1', role: 'assistant', text: '第二段回话，在工具调用之后。', turnId: 't_seg' })
  check('同轮两段回话都进碎片', a.duplicate === false && b.duplicate === false && a.id !== b.id && count('t_seg') === 2, { a, b, n: count('t_seg') })
}

// 2. 同一轮、同一角色、同一文本：重放只算一条
{
  const before = count('t_seg')
  const again = appendTurn(db, aid, { sessionId: 's1', role: 'assistant', text: '第一段回话。', turnId: 't_seg' })
  check('同轮同文本重放只算一条', again.duplicate === true && count('t_seg') === before, { again, n: count('t_seg') })
}

// 3. 用户同一轮连发三句：三句都留下（M-02 的复现点）
{
  appendTurn(db, aid, { sessionId: 's2', role: 'user', text: '第一句。', turnId: 't_user' })
  appendTurn(db, aid, { sessionId: 's2', role: 'user', text: '第二句，接着补一句。', turnId: 't_user' })
  appendTurn(db, aid, { sessionId: 's2', role: 'user', text: '第三句，再补一句。', turnId: 't_user' })
  check('同轮连发三句都进碎片', count('t_user') === 3, count('t_user'))
}

// 4. 跨轮说了同一句话：两轮都要留（text 条件只加在 turn_id 相等的查询里）
{
  const one = appendTurn(db, aid, { sessionId: 's3', role: 'user', text: '好', turnId: 't_a' })
  const two = appendTurn(db, aid, { sessionId: 's3', role: 'user', text: '好', turnId: 't_b' })
  check('跨轮同文本不去重', one.id !== two.id && two.duplicate === false && count('t_a') === 1 && count('t_b') === 1, { one, two })
}

try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* windows 锁 */ }
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
