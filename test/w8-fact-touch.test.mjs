// P1-3 回归：事实被注入时记命中（memory.facts.touch 默认关；开了才写计数）。
// 运行：node test/w8-fact-touch.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { putFactStruct, addSupport } from '../src/modules/fact_store.js'
import { factLinesForInjection } from '../src/modules/fact_read.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-touch-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_touch'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'H', 'daily', 'active', now())
db.prepare('INSERT INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .run('mem_1', aid, 'fact', '8点起', 'nightly-candidate', now(), now())
putFactStruct(db, {
  memory_id: 'mem_1', subject: '我', subject_key: '我', predicate: 'time_rule',
  value: '8点起', value_key: '8点起', kind: 'boundary', polarity: '+', recorded_at: now(),
})
addSupport(db, { memory_id: 'mem_1', fragment_id: 'f1', quote: '我以后都8点起，' })

const ctx = { main: 'thread', text: '在吗' }
const hits = () => db.prepare('SELECT hits, last_hit_at FROM memory_items WHERE id=?').get('mem_1')

// 1. 默认（touch=false）：不写
factLinesForInjection(db, aid, ctx)
check('touch off -> no hits', Number(hits().hits) === 0, hits())

// 2. touch=true：记一次
factLinesForInjection(db, aid, ctx, { touch: true })
check('touch on -> hits=1', Number(hits().hits) === 1, hits())
check('touch on -> last_hit_at set', !!hits().last_hit_at, hits())

// 3. 再读一次：累加
factLinesForInjection(db, aid, ctx, { touch: true })
check('touch twice -> hits=2', Number(hits().hits) === 2, hits())

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
