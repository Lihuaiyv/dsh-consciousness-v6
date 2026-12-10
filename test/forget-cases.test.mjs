/** W6 忘口反例（第一批）：整件藏 / 边任一头藏 / 事实支撑全藏 / 读口不吐。 */
import { eventHidden, edgeHidden, seedsV2, readLineV2, traceOf } from '../src/modules/event_causal_read.js'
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

const edge = { from_id: 'evA', to_id: 'evB' }
ok('边任一头藏：这条边判藏', edgeHidden(edge, fg) === true)

const seeds = seedsV2(db, AID, '红烧肉', { nowMs: Date.now(), forgotten: fg })
ok('读口种子不含藏件', (seeds.items || seeds.rows || []).every((s) => String(s.id || s.event_id) !== 'evB'), seeds)

const line = readLineV2(db, AID, '红烧肉', { nowMs: Date.now(), forgotten: fg })
ok('读口成句不吐藏件标题', !String(line.text || '').includes('红烧肉多放糖'), line)

T.close()
done()
