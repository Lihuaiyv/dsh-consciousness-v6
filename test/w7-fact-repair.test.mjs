// 回归：frag_id 洗澡（[raw_x] / 写错）+ 按 quote 回查本批碎片；subject 空的提示词要求。
// 运行：node test/w7-fact-repair.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { runFactCandidateStep, buildSystem } from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w7-repair-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_repair'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'R', 'daily', 'active', now())
const day = '2026-12-09'
db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('fraw_1', aid, 's1', 't1', 1, 'user', '我以后都8点起，晚上11点前睡。', day + 'T10:00:00Z', day)

const q = '我以后都8点起，'
const makeFake = (fragId) => async () => ({
  text: JSON.stringify({
    facts: [{
      frag_id: fragId, quote: q, occurrence: 1, subject: '我', predicate: 'time_rule',
      value: '8点起', kind: 'boundary', polarity: '+',
    }],
  }),
})

// 1. frag_id 带方括号 -> 洗干净后通过
{
  const r = await runFactCandidateStep({ db, aid, day, complete: makeFake('[fraw_1]'), params: { shadow: 'on', setFlag: () => {} } })
  check('bracketed frag_id accepted', r.ok && r.candidates === 1, r)
  check('badJson 0', r.stats.badJson === 0, r.stats)
}

// 2. frag_id 写错 -> 按 quote 回查本批碎片
{
  const r = await runFactCandidateStep({ db, aid, day, complete: makeFake('wrong_id'), params: { shadow: 'on', setFlag: () => {} } })
  check('wrong frag_id repaired by quote', r.ok && r.candidates === 1, r)
}

// 3. 提示词要求 subject 必填、命令句不收
{
  const s = buildSystem('2026-12-09')
  check('prompt requires subject', s.includes('subject 必填'), s.slice(0, 400))
  check('prompt rejects bare commands', s.includes('任务口令一律不收'), s.slice(0, 400))
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
