/**
 * 因果库·读 · S6 接线（2026-12-07）：features.eventLineForTurn 的因果行。
 * 验：开关默认 off = 和今天一样 / on 时新种子（events_v2）单独能出线 / 和旧事件行并存 / 额度参数 / 记账 / 没撞上不出。
 */
import { eventLineForTurn } from '../src/features.js'
import { writeParam } from '../src/kernel.js'
import { makeDb, addEvent, addEdge, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('inject')
const { db } = T
db.prepare('INSERT INTO agents(id,name,created_at) VALUES(?,?,?)').run(AID, '小汐', new Date().toISOString())
const fr = [['user', '主人说的一句话'], ['assistant', '我回的一句话'], ['user', '再说一句'], ['assistant', '再回一句']]
addEvent(db, { id: 'A', title: '定新切法', cues: ['断崖规则'], day: '2026-12-03', frags: fr })
addEvent(db, { id: 'X', title: '调整起名和切分', cues: ['落差切分'], day: '2026-12-04', frags: fr })
addEdge(db, { from: 'A', to: 'X', kind: 'cause', pull: 0.9, confidence: 0.9, reason: JSON.stringify({ why: '追问刚定的规则', frag: 'raw_X_0' }) })
const setFlag = (k, v) => db.prepare('INSERT INTO flags(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v)
const injects = () => db.prepare("SELECT payload FROM events WHERE type='event.causal.inject'").all()

// 旧事件（冻结的冷热库）：用来验「并存」
db.prepare("INSERT INTO cold_events(id,agent_id,title,story,start_at,end_at,turn_ids,quotes,created_at) VALUES('c1',?,?,?,?,?,?,?,?)")
  .run(AID, '老事', '很久以前的一件老事，故事讲完了。', '2026-11-01T01:00:00Z', '2026-11-01T01:30:00Z', '[]', '[]', '2026-11-01T02:00:00Z')
db.prepare("INSERT INTO hot_events(id,agent_id,title,story,cues,source_cold_ids,state,active,created_at,changed_at) VALUES('h1',?,?,?,?,?,?,1,?,?)")
  .run(AID, '老事', '很久以前的一件老事，故事讲完了。', JSON.stringify(['老事专名乙']), '["c1"]', '待联想', '2026-11-01T02:00:00Z', '2026-11-01T02:00:00Z')

const Q = '说到落差切分这个事'
ok('开关默认 off：events_v2 的种子撞上了也不出线（和今天一样）', eventLineForTurn(db, AID, Q) === '' && injects().length === 0)

setFlag('event.causal.inject', 'on')
const r1 = eventLineForTurn(db, AID, Q)
ok('on：旧事件联想没撞上，新种子单独出一句线，点名说的是哪件事', r1.includes('「调整起名和切分」是接着「定新切法」来的') && !r1.includes('忽然想起'), r1)
ok('on：记读口账 event.causal.inject（seed / edges / channel）', injects().length === 1 && JSON.parse(injects()[0].payload).seed === 'X' && JSON.parse(injects()[0].payload).channel === 'chat', injects())

const r2 = eventLineForTurn(db, AID, '老事专名乙 和 落差切分 都想说')
ok('on：和旧事件行并存——旧行在前，线在后，换行隔开', r2.startsWith('（忽然想起：老事') && r2.includes('\n（「调整起名和切分」是接着'), r2)

ok('on：什么都没撞上 → 空串', eventLineForTurn(db, AID, '今天天气不错') === '')

writeParam(db, AID, 'event.causal.budget', 50)
const r3 = eventLineForTurn(db, AID, Q)
ok('额度参数 event.causal.budget=50：线不超 50 字，仍闭合', r3.length <= 50 && r3.endsWith('）'), r3)
writeParam(db, AID, 'event.causal.budget', 200)

setFlag('event.causal.inject', 'off')
const n = injects().length
ok('关回 off：立刻回到今天（不出线、不记账）', eventLineForTurn(db, AID, Q) === '' && injects().length === n)

setFlag('event.causal.inject', 'on')
db.prepare('DELETE FROM event_edges').run()
ok('on 但库里没有边：不出线（不编）', eventLineForTurn(db, AID, Q) === '')

T.close()
done()
