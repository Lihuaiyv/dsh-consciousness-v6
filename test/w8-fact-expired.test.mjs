// P1-1 回归：fact_struct.expired_at（系统失效时间）与 valid_to（事实失效时间）分开。
// 运行：node test/w8-fact-expired.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { putFactStruct, factOf, markFactExpired } from '../src/modules/fact_store.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-exp-'))
const db = openDb(path.join(dir, 'app.db'))

// 1. 列存在（新库）
{
  const cols = db.prepare('PRAGMA table_info(fact_struct)').all().map((r) => r.name)
  check('expired_at column exists', cols.includes('expired_at'), cols)
}

// 2. 写结构时可不带 expired_at
{
  putFactStruct(db, {
    memory_id: 'mem_1', subject: '我', subject_key: '我', predicate: 'time_rule',
    value: '8点起', value_key: '8点起', kind: 'boundary', polarity: '+', recorded_at: now(),
  })
  check('new fact has no expired_at', factOf(db, 'mem_1').expired_at === null, factOf(db, 'mem_1'))
}

// 3. 标记系统失效：只写 expired_at，不动 valid_to
{
  const at = '2026-12-11T00:00:00.000Z'
  markFactExpired(db, 'mem_1', { at })
  const f = factOf(db, 'mem_1')
  check('expired_at written', f.expired_at === at, f.expired_at)
  check('valid_to untouched', f.valid_to === null, f.valid_to)
}

// 4. 同时给 validTo：valid_to 补上，expired_at 仍是系统时间
{
  markFactExpired(db, 'mem_1', { at: '2026-12-12T00:00:00.000Z', validTo: '2026-12-10' })
  const f = factOf(db, 'mem_1')
  check('expired_at moved', f.expired_at === '2026-12-12T00:00:00.000Z', f.expired_at)
  check('valid_to filled', f.valid_to === '2026-12-10', f.valid_to)
  // 再标一次不会覆盖已有 valid_to
  markFactExpired(db, 'mem_1', { at: '2026-12-13T00:00:00.000Z', validTo: '2026-12-09' })
  check('valid_to not overwritten', factOf(db, 'mem_1').valid_to === '2026-12-10', factOf(db, 'mem_1').valid_to)
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
