// W8-1 回归：事实结构层与出处（fact_struct / memory_support）。
// 运行：node test/w8-fact-store.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { factOf, supportOf, supportsByFragment, putFactStruct, addSupport } from '../src/modules/fact_store.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-store-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_w8_store'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'W8', 'daily', 'active', now())

// 1. 表与索引存在
{
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
  check('fact_struct exists', tables.includes('fact_struct'), tables)
  check('memory_support exists', tables.includes('memory_support'), tables)
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name)
  check('fragment index exists', idx.includes('idx_support_frag'), idx)
}

// 2. 写结构、读回
{
  const rec = {
    memory_id: 'mem_1', subject: '我', subject_key: '我', predicate: 'time_rule',
    value: '8点起', value_key: '8点起', kind: 'boundary', polarity: '+',
    valid_from: '2026-12-10', recorded_at: now(),
  }
  const row = putFactStruct(db, rec)
  check('put returns row', row && row.memory_id === 'mem_1', row)
  const got = factOf(db, 'mem_1')
  check('read back value', got.value === '8点起', got)
  check('approx defaults 0', got.approx === 0, got)
}

// 3. 覆盖写（同 memory_id 改值）
{
  putFactStruct(db, {
    memory_id: 'mem_1', subject: '我', subject_key: '我', predicate: 'time_rule',
    value: '9点起', value_key: '9点起', kind: 'boundary', polarity: '+', recorded_at: now(),
  })
  check('upsert replaces value', factOf(db, 'mem_1').value === '9点起')
}

// 4. 出处：加、去重、反查
{
  addSupport(db, { memory_id: 'mem_1', fragment_id: 'f1', quote: '我以后都8点起，', via: 'candidate' })
  addSupport(db, { memory_id: 'mem_1', fragment_id: 'f1', quote: '我以后都8点起，', via: 'candidate' })
  addSupport(db, { memory_id: 'mem_1', fragment_id: 'f2', quote: '以后别在十点后叫我。', via: 'candidate' })
  const rows = supportOf(db, 'mem_1')
  check('support dedup', rows.length === 2, rows.length)
  const byFrag = supportsByFragment(db, 'f1')
  check('reverse lookup by fragment', byFrag.length === 1 && byFrag[0].memory_id === 'mem_1', byFrag)
}

// 5. 不碰 memory_items（W8-1 只建表挂结构）
{
  check('memory_items untouched', db.prepare('SELECT COUNT(*) n FROM memory_items').get().n === 0)
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
