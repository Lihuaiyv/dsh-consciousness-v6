// 整体模拟（W7→W8）：候选影子 → 双门升格 → 两跳读 → 忘口级联。
// 运行：node test/w8-e2e-sim.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { getFlag } from '../src/kernel.js'
import { factCandidateStep } from '../src/modules/nightly.js'
import { candidateFlagKey } from '../src/modules/fact_candidate.js'
import { shouldPromote, promoteCaps } from '../src/modules/fact_gate.js'
import { putFactStruct, addSupport, factOf, supportOf } from '../src/modules/fact_store.js'
import { twoHop, formatSubline } from '../src/modules/fact_read.js'
import { planForget } from '../src/modules/fact_forget.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-e2e-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_e2e'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'E2E', 'daily', 'active', now())
db.prepare('INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)')
  .run(aid, 'memory.facts.candidate.shadow', 'on', now())

const day = '2026-12-09'
const TEXT1 = '我以后都8点起，晚上11点前睡。'
const TEXT2 = '以后别在十点后叫我。'
const addFrag = (id, text) => db.prepare(
  `INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)`,
).run(id, aid, 's1', 't_' + id, 1, 'user', text, day + 'T10:00:00.000Z', day)
addFrag('f1', TEXT1)
addFrag('f2', TEXT2)

// 1. W7：候选影子
const q1 = '我以后都8点起，'
const fake = async () => ({
  text: JSON.stringify({
    facts: [{
      frag_id: 'f1', start: TEXT1.indexOf(q1), len: q1.length, occurrence: 1,
      subject: '我', predicate: 'time_rule', value: '8点起', kind: 'boundary', polarity: '+',
    }],
  }),
})
const step = await factCandidateStep(db, aid, day, { opt: { factComplete: fake } })
check('W7 step ok', step.ok === true && step.candidates === 1, step)
const snap = JSON.parse(getFlag(db, candidateFlagKey(day)))
const cand = snap.candidates[0]
check('candidate has quote from source', cand.quote === q1, cand)

// 2. W8：两门升格（造两个件、两条碎片）
db.prepare('INSERT INTO events_v2(id,agent_id,day,start_at,end_at,turn_ids,title,summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('ev_1', aid, day, day + 'T10:00:00Z', day + 'T10:05:00Z', '[]', '定作息规则', 'x', now())
db.prepare('INSERT INTO events_v2(id,agent_id,day,start_at,end_at,turn_ids,title,summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('ev_2', aid, day, day + 'T23:00:00Z', day + 'T23:10:00Z', '[]', '补一句别叫太晚', 'x', now())
db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)').run('ev_1', 'f1', aid, day)
db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)').run('ev_2', 'f2', aid, day)

const gate = shouldPromote({ cand, support: { event_ids: ['ev_1', 'ev_2'], fragment_ids: ['f1', 'f2'] } })
check('gate passes via observe', gate.ok && gate.channel === 'observe', gate)
const caps = promoteCaps(gate.channel)
check('observe caps', caps.confidence === 0.8 && caps.injectWeight === 1, caps)

// 升格：写入 memory_items（模拟记忆模块那一步）+ 结构 + 出处
db.prepare('INSERT INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .run('mem_e2e', aid, 'fact', cand.value, 'nightly-candidate', now(), now())
putFactStruct(db, {
  memory_id: 'mem_e2e', subject: cand.subject, subject_key: cand.subject.toLowerCase(),
  predicate: cand.predicate, value: cand.value, value_key: cand.value, kind: cand.kind,
  polarity: cand.polarity, valid_from: day, recorded_at: now(),
})
addSupport(db, { memory_id: 'mem_e2e', fragment_id: 'f1', quote: cand.quote })
addSupport(db, { memory_id: 'mem_e2e', fragment_id: 'f2', quote: TEXT2 })
check('fact struct written', factOf(db, 'mem_e2e') && factOf(db, 'mem_e2e').value === '8点起')
check('two supports', supportOf(db, 'mem_e2e').length === 2, supportOf(db, 'mem_e2e'))
check('memory_items has 1 fact row', db.prepare("SELECT COUNT(*) n FROM memory_items WHERE type='fact'").get().n === 1)

// 3. 读：两跳 + 副句
const rows = twoHop(db, ['mem_e2e'])
check('read two-hop title', rows[0] && rows[0].title === '定作息规则', rows[0])
const line = formatSubline({ fact: rows[0].fact, title: rows[0].title, quote: rows[0].quote })
check('subline source <= 30', line.source.length <= 30, line.source)

// 4. 忘：全部碎片被藏 -> 事实被藏
const supports = supportOf(db, 'mem_e2e')
check('forget all hidden -> hide', planForget({ supports, forgotten: new Set(['f1', 'f2']) }).action === 'hide')
check('forget none -> keep', planForget({ supports, forgotten: new Set() }).action === 'keep')

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
