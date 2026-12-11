// 批次分片回归：默认 3 条/调用；7 条碎片 -> 3 次调用，候选合并。
// 运行：node test/w7-fact-batch.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { runFactCandidateStep } from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w7-batch-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_batch'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'B', 'daily', 'active', now())
db.prepare('INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)')
  .run(aid, 'memory.facts.candidate.shadow', 'on', now())

const day = '2026-12-09'
for (let i = 1; i <= 7; i++) {
  db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(`f${i}`, aid, 's1', `t${i}`, i, 'user', `我以后都${8 + i}点起，晚上别叫我。`, day + `T10:0${i}:00Z`, day)
}

let calls = 0
const seen = []
const fake = async ({ text }) => {
  calls++
  const ids = [...String(text).matchAll(/^\[(f\d+)\]/gm)].map((m) => m[1])
  seen.push(ids)
  // 每个批次只回批次里的第一条（合法 quote）
  const q = '我以后都9点起，'
  const first = ids[0]
  const frag = db.prepare('SELECT text FROM fragments WHERE id=?').get(first).text
  const quote = String(frag).slice(2, 10)
  return {
    text: JSON.stringify({
      facts: [{
        frag_id: first, quote, occurrence: 1, subject: '我', predicate: 'time_rule',
        value: quote.slice(0, 3), kind: 'boundary', polarity: '+',
      }],
    }),
  }
}

const r = await runFactCandidateStep({ db, aid, day, complete: fake, params: { shadow: 'on', setFlag: () => {} } })
check('ok', r.ok === true, r)
check('calls = ceil(7/3) = 3', calls === 3, calls)
check('batches are 3/3/1', JSON.stringify(seen.map((x) => x.length)) === '[3,3,1]', seen.map((x) => x.length))
check('candidates merged = 3 (model only; explicit 另计)', r.candidates === 3, r.candidates)
check('badJson = 0', r.stats.badJson === 0, r.stats)

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
