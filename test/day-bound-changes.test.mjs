// 每日变更上限按本地日算，不按 UTC 日期前缀。
import { DatabaseSync } from 'node:sqlite'
import { localDay } from '../src/db.js'
import { countChangesOnDay } from '../src/modules/selfmod_store.js'

const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE changes(
  id TEXT, proposal_id TEXT, agent_id TEXT, field TEXT,
  before TEXT, after TEXT, applied_at TEXT, actor TEXT, source TEXT, reason TEXT, status TEXT, note TEXT)`)

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail))) }
}

const one = new Date(2026, 10, 30, 1, 30, 0)
const day = localDay(one)
db.prepare('INSERT INTO changes VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
  .run('c1', '', 'a', 'x', null, null, one.toISOString(), 'system', 'system', 'auto', null, null)

check('凌晨那笔算进本地日', countChangesOnDay(db, 'a', day) === 1, { day, at: one.toISOString(), n: countChangesOnDay(db, 'a', day) })
const utc = one.toISOString().slice(0, 10)
if (utc !== day) {
  check('不按 UTC 日期前缀算', countChangesOnDay(db, 'a', utc) === 0, { utc, n: countChangesOnDay(db, 'a', utc) })
} else {
  check('这台机器本地日和 UTC 日相同，前缀检查跳过', true)
}

console.log('\n通过 ' + pass + ' / ' + (pass + fail))
if (fail) process.exit(1)
