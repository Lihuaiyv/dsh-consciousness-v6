// P1-2 回归：升格时写 terms（类/谓词/主语）并进 FTS（否则事实搜不到）。
// 运行：node test/w8-fact-terms.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { promoteCandidate } from '../src/modules/fact_promote.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-terms-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_terms'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'T', 'daily', 'active', now())

const cand = {
  fp: 'fp_terms', frag_id: 'f1', quote: '我以后都8点起，', subject: '小汐',
  predicate: 'time_rule', value: '8点起', kind: 'boundary', polarity: '+',
}
const r = promoteCandidate(db, aid, {
  cand, support: { event_ids: ['ev_1'], fragment_ids: ['f1'] }, day: '2026-12-10', dryRun: false,
})
check('promote ok', r.ok === true, r)

const row = db.prepare('SELECT terms, search_text, text FROM memory_items WHERE id=?').get(r.memory_id)
check('terms written', String(row.terms).includes('time_rule') && String(row.terms).includes('boundary'), row.terms)
check('search_text includes value and terms', String(row.search_text).includes('8点起') && String(row.search_text).includes('小汐'), row.search_text)

const fts = db.prepare('SELECT id FROM memory_fts WHERE id=?').get(r.memory_id)
check('fts row exists', !!fts, fts)

// FTS 真能搜到（trigram ≥3 字）
const hit = db.prepare("SELECT id FROM memory_fts WHERE memory_fts MATCH ?").all('8点起')
check('fts match finds the fact', hit.some((x) => x.id === r.memory_id), hit)

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
