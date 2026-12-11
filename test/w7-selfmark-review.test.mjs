// 夜里统一判自标事实（2026-12-11，shadow）：规则筛 keep/drop，只写 review flags，不写 fact_struct。
// 键带 aid；只比 live 事实；空日不写账；开关 off 步进跳过；带 predicate。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now, localDayAt } from '../src/db.js'
import { reviewSelfMarks, selfmarkReviewStep, pruneSelfmarkFlags } from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-selfmark-review-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_review'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'R', 'daily', 'active', now())
const day = localDayAt(new Date(), 4)
db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('frag_rv', aid, 's1', 'turn_rv', 1, 'user', '记住我不吃辣。以后别放香菜。每天八点起。遇到熊先是害怕，然后才能思考解决方法。别催我睡觉。不要催我睡觉。', now(), day)

const put = (n, v) => db.prepare('INSERT INTO flags(key,value) VALUES(?,?)')
  .run('memory.fact.selfmark.' + aid + '.' + day + '.' + n, JSON.stringify(v))
put(1, { text: '我不吃辣', quote: '记住我不吃辣。', kind: 'preference', subject: '主人', turn_id: 'turn_rv' })
put(2, { text: '每天八点起', quote: '每天八点起。', kind: 'behavior', subject: '主人', turn_id: 'turn_rv' })
put(3, { text: '我不吃辣', quote: '记住我不吃辣。', kind: 'preference', subject: '主人', turn_id: 'turn_missing' })
put(4, { text: '我不吃辣', quote: '记住我不吃辣。', kind: 'preference', subject: '主人', turn_id: 'turn_rv' })
// live 事实：同 subject+value → duplicate-existing
db.prepare('INSERT INTO fact_struct(memory_id,subject,subject_key,predicate,value,value_key,kind,polarity,valid_from,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
  .run('mem_old', '主人', '主人', 'boundary', '别放香菜', '别放香菜', 'boundary', '+', day, now())
// 已过期事实：同 value 但 expired_at 有值 → 不算 duplicate
db.prepare('INSERT INTO fact_struct(memory_id,subject,subject_key,predicate,value,value_key,kind,polarity,valid_from,recorded_at,expired_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
  .run('mem_exp', '主人', '主人', 'preference', '我不吃辣', '我不吃辣', 'preference', '+', day, now(), now())
put(5, { text: '别放香菜', quote: '以后别放香菜。', kind: 'boundary', subject: '主人', turn_id: 'turn_rv' })
put(6, { text: '别催我睡觉', quote: '别催我睡觉。', kind: 'boundary', subject: '主人', turn_id: 'turn_rv' })
put(7, { text: '不要催我睡觉', quote: '不要催我睡觉。', kind: 'boundary', subject: '主人', turn_id: 'turn_rv' })
put(8, { text: '遇到熊先是害怕', quote: '遇到熊先是害怕，然后才能思考解决方法。', kind: 'world', subject: '世界', turn_id: 'turn_rv' })
// 前一天记过「别催我睡觉」→ 今天两条都算 duplicate-prior（跨天同义）
db.prepare('INSERT INTO flags(key,value) VALUES(?,?)')
  .run('memory.fact.selfmark.' + aid + '.2026-12-01.1', JSON.stringify({ text: '别催我睡觉', quote: '别催我睡觉。', kind: 'boundary', subject: '主人', day: '2026-12-01', turn_id: 'turn_old' }))

const r = reviewSelfMarks(db, aid, day)
check('总数 8', r.total === 8, r)
check('留下 3 条（含 world；跨天/同义都不挡新）', r.kept === 3, r)
check('丢 5 条：不在轮次 / 批内重复 / live 重复 / 跨天同义 2', r.dropped === 5 && r.reasons['quote-not-in-turn'] === 1 && r.reasons['duplicate-batch'] === 1 && r.reasons['duplicate-existing'] === 1 && r.reasons['duplicate-prior'] === 2, r.reasons)

const snap = JSON.parse(db.prepare('SELECT value FROM flags WHERE key=?').get('memory.fact.review.' + aid + '.' + day).value)
const keepItems = snap.items.filter((x) => x.verdict === 'keep')
check('review 账带 aid，keep 含 world/predicate', snap.agent === aid && keepItems.length === 3 && keepItems.some((x) => x.kind === 'world' && x.predicate === 'world'), snap)
check('不写 fact_struct：还是那 2 条旧事实', db.prepare('SELECT COUNT(1) n FROM fact_struct').get().n === 2)

const empty = reviewSelfMarks(db, aid, '2026-11-15')
const emptyFlag = db.prepare('SELECT COUNT(1) n FROM flags WHERE key=?').get('memory.fact.review.' + aid + '.2026-11-15').n
check('空日不写 review 账', empty.total === 0 && emptyFlag === 0, { empty, emptyFlag })

db.prepare("INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)")
  .run(aid, 'memory.facts.selfmark', JSON.stringify('off'), now())
const step = selfmarkReviewStep(db, aid, day)
check('开关 off：夜巡步跳过', step.ok === true && step.skipped === 'off', step)

// prune：7 天前的自标/判账清掉，今天的留着
db.prepare('INSERT INTO flags(key,value) VALUES(?,?)').run('memory.fact.selfmark.' + aid + '.2026-11-01.1', '{"text":"旧"}')
db.prepare('INSERT INTO flags(key,value) VALUES(?,?)').run('memory.fact.review.' + aid + '.2026-11-01', '{"kept":0}')
const pruned = pruneSelfmarkFlags(db, day, 7)
check('prune 删掉 7 天前 3 条', pruned === 3, { pruned })
check('prune 不动今天的账', db.prepare('SELECT COUNT(1) n FROM flags WHERE key=?').get('memory.fact.review.' + aid + '.' + day).n === 1)

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
