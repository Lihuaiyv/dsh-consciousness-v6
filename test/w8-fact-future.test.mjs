// P2-1 回归：未来时事实标 future=1，且不进注入（只当提醒，不当现状）。
// 运行：node test/w8-fact-future.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { promoteCandidate } from '../src/modules/fact_promote.js'
import { factOf } from '../src/modules/fact_store.js'
import { factLinesForInjection } from '../src/modules/fact_read.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-future-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_future'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'F', 'daily', 'active', now())

const mk = (o) => ({
  fp: 'fp_' + o.value, frag_id: 'f1', quote: '我以后都8点起，', subject: '我',
  predicate: 'time_rule', value: o.value, kind: 'boundary', polarity: '+', ...o,
})
// 1. 未来时：valid_from 在观测日之后 -> future=1
const r1 = promoteCandidate(db, aid, {
  cand: mk({ value: '明天8点起', valid_from: '2030-01-01', fp: 'fp_future' }),
  support: { event_ids: ['ev_1'], fragment_ids: ['f1'] }, day: '2026-12-10', dryRun: false,
})
check('future fact promoted', r1.ok === true, r1)
check('future=1', Number(factOf(db, r1.memory_id).future) === 1, factOf(db, r1.memory_id))

// 2. 非未来：valid_from 就是观测日 -> future=0
const r2 = promoteCandidate(db, aid, {
  cand: mk({ value: '今天8点起', valid_from: '2026-12-10', fp: 'fp_today' }),
  support: { event_ids: ['ev_2'], fragment_ids: ['f2'] }, day: '2026-12-10', dryRun: false,
})
check('normal fact future=0', Number(factOf(db, r2.memory_id).future) === 0, factOf(db, r2.memory_id))

// 3. 注入：未来那条不出，今天那条出
{
  const lines = factLinesForInjection(db, aid, { main: 'thread', text: '在吗' })
  const texts = lines.map((l) => String(l.text))
  check('future fact not injected', !texts.some((t) => t.includes('明天')), texts)
  check('normal fact injected', texts.some((t) => t.includes('今天')), texts)
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
