// W7-2 回归：夜间 ②b 事实候选影子步——开关、幂等、只写 flags、不写 memory_items。
// 运行：node test/w7-nightly-step.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { getFlag } from '../src/kernel.js'
import { factCandidateStep, pruneFactCandidateFlags, localDay } from '../src/modules/nightly.js'
import { candidateFlagKey } from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w7-step-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_w7_step'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'W7', 'daily', 'active', now())

const day = '2026-12-09'
const addFrag = (text, id) => db.prepare(
  `INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day)
   VALUES(?,?,?,?,?,?,?,?,?)`,
).run(id, aid, 's1', 't_' + id, 1, 'user', text, day + 'T10:00:00.000Z', day)

const TEXT = '我以后都8点起，晚上11点前睡。'
addFrag(TEXT, 'f1')
addFrag('今天整理完事实库的文档。', 'f2')

const setParam = (k, v) => db.prepare('INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at').run(aid, k, String(v), now())

const miCount = () => db.prepare('SELECT COUNT(*) n FROM memory_items').get().n
const stepRow = () => db.prepare(`SELECT * FROM pipeline_runs WHERE step='fact-candidate'`).all()

// 假模型：只给指针，不给 quote（口径要求）
const fakeComplete = async () => {
  const q = '我以后都8点起，'
  const start = TEXT.indexOf(q)
  return {
    text: JSON.stringify({
      facts: [{
        frag_id: 'f1', start, len: q.length, occurrence: 1,
        subject: '我', predicate: 'time_rule', value: '8点起', kind: 'boundary', polarity: '+',
      }],
    }),
  }
}

// 1. 开关 off：整步跳过，不写 flags、不调模型
{
  let called = 0
  const wrapped = async (...a) => { called++; return fakeComplete(...a) }
  const r = await factCandidateStep(db, aid, day, { opt: { factComplete: wrapped } })
  check('off -> skipped off', r.ok === true && r.skipped === 'off', r)
  check('off -> no model call', called === 0, called)
  check('off -> no flags', getFlag(db, candidateFlagKey(day)) === null)
}

// 2. 打开：跑一次，出 1 条候选，落 flags + pipeline_runs，memory_items 不变
{
  setParam('memory.facts.candidate.shadow', 'on')
  const before = miCount()
  const r = await factCandidateStep(db, aid, day, { opt: { factComplete: fakeComplete } })
  check('on -> ok', r.ok === true, r)
  check('on -> 1 candidate (model only; explicit 另计)', r.candidates === 1, r)
  check('memory_items unchanged', miCount() === before, [before, miCount()])
  const raw = getFlag(db, candidateFlagKey(day))
  check('flags written', !!raw)
  let parsed = null
  try { parsed = JSON.parse(raw) } catch { parsed = null }
  check('flag has candidate span', parsed && parsed.candidates[0].span.length === 2, parsed && parsed.candidates[0])
  check('pipeline_runs has row', stepRow().length === 1, stepRow().length)
  check('doneAt set', !!getFlag(db, candidateFlagKey(day) + '.doneAt'))
}

// 3. 同日重跑：碎片没变 -> skipped done，不再调模型
{
  let called = 0
  const wrapped = async (...a) => { called++; return fakeComplete(...a) }
  const r = await factCandidateStep(db, aid, day, { opt: { factComplete: wrapped } })
  check('same day -> skipped done', r.skipped === 'done', r)
  check('same day -> no second call', called === 0, called)
}

// 4. 新碎片进来 -> 指纹变了，要重跑
{
  addFrag('再补一句：以后别在晚上十点后叫我。', 'f3')
  const r = await factCandidateStep(db, aid, day, { opt: { factComplete: fakeComplete } })
  check('new fragment -> runs again', r.ok === true && !r.skipped, r)
}

// 5. prune：只留最近 7 天
{
  const oldKey = 'memory.fact.candidates.shadow.2026-11-01'
  db.prepare('INSERT INTO flags(key,value) VALUES(?,?)').run(oldKey, '{}')
  db.prepare('INSERT INTO flags(key,value) VALUES(?,?)').run(oldKey + '.doneAt', '1')
  const removed = pruneFactCandidateFlags(db, '2026-12-10', 7)
  check('prune removes old day', removed >= 2, removed)
  check('prune keeps today', !!getFlag(db, candidateFlagKey(day)))
  check('today is localDay shape', /^\d{4}-\d{2}-\d{2}$/.test(localDay(new Date())))
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
