/** W6 忘口反例（第一批）：整件藏 / 边任一头藏 / 事实支撑全藏 / 读口不吐。 */
import { forgottenItemIds } from '../src/modules/visibility.js'
import { eventHidden, seedsV2, readLineV2, traceOf, lineOf } from '../src/modules/event_causal_read.js'
import { addEvent, makeDb, checker } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('forget-cases')
const { db } = T
const AID = 'a1'
const t0 = new Date(Date.now() - 72 * 3600e3).toISOString()

// 两件：A 可见、B 全藏（B 的轮次在 forgotten 里）
addEvent(db, { id: 'evA', startAt: t0, endAt: new Date(Date.parse(t0) + 60e3).toISOString(), title: '红烧肉', cues: ['红烧肉'], frags: [['user', '今天做红烧肉']] })
addEvent(db, { id: 'evB', startAt: t0, endAt: new Date(Date.parse(t0) + 60e3).toISOString(), title: '红烧肉做法', cues: ['红烧肉'], frags: [['user', '红烧肉多放糖']] })
const fg = new Set(['turn_evB_0'])

ok('整件藏：evB 被认成藏了', eventHidden(db, AID, 'evB', fg) === true)
ok('整件藏：evA 不藏', eventHidden(db, AID, 'evA', fg) === false)

const trace = traceOf(db, AID, 'evA', { forgotten: fg, edges: [{ from_id: 'evB', to_id: 'evA', kind: 'cause', direction: 'forward', pull: 0.9, level: 0, confidence: 0.9, status: 'confirmed', reason: '{}' }] })
ok('边任一头藏：藏端的边不读', !trace || !(trace.causes || []).length, trace && trace.causes)

const seeds = seedsV2(db, AID, '红烧肉', { nowMs: Date.now(), forgotten: fg })
ok('读口种子不含藏件', (seeds.items || seeds.rows || []).every((s) => String(s.id || s.event_id) !== 'evB'), seeds)

const line = readLineV2(db, AID, '红烧肉', { nowMs: Date.now(), forgotten: fg })
ok('读口成句不吐藏件标题', !String(line.text || '').includes('红烧肉多放糖'), line)

db.prepare("INSERT INTO forgotten_turn(memory_id,agent_id,turn_id,at,actor,undone_at,approx) VALUES(?,?,?,?,?,NULL,0)").run('mem_x', AID, 'turn_evB_0', t0, 'user')
// 事实支撑全藏：事实只认出处链（memory_support → 碎片的轮）——2026-12-10 地基 §8
db.prepare("INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)")
  .run('frag_x', AID, 's1', 'turn_evB_0', 1, 'user', '红烧肉要放糖', t0, t0.slice(0, 10))
db.prepare("INSERT INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at,source_turn_id,status) VALUES(?,?,?,?,?,?,?,?,?)")
  .run('mem_x', AID, 'fact', '红烧肉要放糖', 'chat', t0, t0, 'turn_evB_0', 'active')
db.prepare("INSERT INTO memory_support(memory_id,fragment_id,quote,via) VALUES(?,?,?,?)")
  .run('mem_x', 'frag_x', '红烧肉要放糖', 'candidate')
const drop = forgottenItemIds(db, AID, [{ id: 'mem_x' }])
ok('事实支撑全藏：被标 drop', drop.has('mem_x'), [...drop])

// 引语脱敏：件没整件藏（1/3 藏），但引语里藏轮那句不能当话头
addEvent(db, { id: 'evC', startAt: t0, endAt: new Date(Date.parse(t0) + 60e3).toISOString(), title: '', cues: ['红烧肉'], frags: [['user', '今天做红烧肉'], ['assistant', '好吃'], ['user', '红烧肉多放糖']] })
db.prepare("UPDATE events_v2 SET quotes=? WHERE id='evC'").run(JSON.stringify(['红烧肉多放糖', '今天做红烧肉']))
const fg2 = new Set(['turn_evC_1'])
const tr = traceOf(db, AID, 'evC', { forgotten: fg2 })
const lineC = tr ? lineOf(tr) : { text: '' }
ok('引语脱敏：藏轮引语不露', !String(lineC.text || '').includes('红烧肉多放糖'), lineC)

T.close()
done()
