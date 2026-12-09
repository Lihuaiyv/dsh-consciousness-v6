/**
 * 因果库·读 · F 多跳集（W4.6，2026-12-09）
 * 20 条 A→B→C 链，验 traceDeep 的方向性遍历：
 *   - 追问 why 从 C 逆箭头 3 跳回到 A；after 从 A 顺箭头走到 C
 *   - 分高优先、跳数上限、孤立件回退空
 * 假库、不联网。
 */
import { traceDeep } from '../src/modules/event_causal_read.js'
import { makeDb, addEvent, addEdge, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('fmultihop')
const { db } = T

const N = 20
const chains = []
for (let i = 1; i <= N; i++) {
  const h = String(8 + (i % 10)).padStart(2, '0')
  addEvent(db, { id: `A${i}`, day: '2026-11-20', start: `${h}:00`, end: `${h}:20`, title: `起因${i}` })
  addEvent(db, { id: `B${i}`, day: '2026-11-20', start: `${h}:30`, end: `${h}:50`, title: `经过${i}` })
  addEvent(db, { id: `C${i}`, day: '2026-11-21', start: `${h}:00`, end: `${h}:20`, title: `结果${i}` })
  addEdge(db, { from: `A${i}`, to: `B${i}`, kind: 'cause', pull: 0.9, confidence: 0.9 })
  addEdge(db, { from: `B${i}`, to: `C${i}`, kind: 'cause', pull: 0.7, confidence: 0.8 })
  chains.push({ a: `A${i}`, b: `B${i}`, c: `C${i}` })
}

const ids = (path) => path.map((p) => p.ev.id)
const why = chains.map((c) => ids(traceDeep(db, AID, c.c, { dir: 'why' })[0] || []))
const after = chains.map((c) => ids(traceDeep(db, AID, c.a, { dir: 'after' })[0] || []))

ok('why：从结果件逆箭头 3 跳，20 条链都走回起因（最近的在前）',
  why.every((p, i) => p.length === 2 && p[0] === chains[i].b && p[1] === chains[i].a), why.slice(0, 3))
ok('after：从起因件顺箭头 3 跳，20 条链都走到结果（最近的在前）',
  after.every((p, i) => p.length === 2 && p[0] === chains[i].b && p[1] === chains[i].c), after.slice(0, 3))
ok('跳数上限：hops=1 只走一跳', (() => {
  const p = ids(traceDeep(db, AID, chains[0].c, { dir: 'why', hops: 1 })[0] || [])
  return p.length === 1 && p[0] === chains[0].b
})())

// 同一件两个因：分高的排前面
addEvent(db, { id: 'X1', day: '2026-11-22', start: '09:00', end: '09:10', title: '强因' })
addEvent(db, { id: 'X2', day: '2026-11-22', start: '09:20', end: '09:30', title: '弱因' })
addEvent(db, { id: 'Y1', day: '2026-11-22', start: '10:00', end: '10:10', title: '果' })
addEdge(db, { from: 'X1', to: 'Y1', kind: 'cause', pull: 0.9, confidence: 0.9 })
addEdge(db, { from: 'X2', to: 'Y1', kind: 'cause', pull: 0.5, confidence: 0.6 })
ok('多路径打分：两个因，分高的那条排第一', (() => {
  const p = ids(traceDeep(db, AID, 'Y1', { dir: 'why' })[0] || [])
  return p[0] === 'X1'
})())

// 孤立件：没有边 → 空
addEvent(db, { id: 'ISO', day: '2026-11-22', start: '11:00', end: '11:10', title: '孤立' })
ok('孤立件：没有边 → 返回空（不编）', traceDeep(db, AID, 'ISO', { dir: 'why' }).length === 0 && traceDeep(db, AID, 'ISO', { dir: 'after' }).length === 0)

// 封口的件不走进来
addEvent(db, { id: 'Z1', day: '2026-11-22', start: '12:00', end: '12:10', title: '已收起的因', status: 'closed' })
addEvent(db, { id: 'Z2', day: '2026-11-22', start: '12:30', end: '12:40', title: '果' })
addEdge(db, { from: 'Z1', to: 'Z2', kind: 'cause', pull: 0.8, confidence: 0.8 })
ok('封口的件（closed）不进线', traceDeep(db, AID, 'Z2', { dir: 'why' }).length === 0)

T.close()
done()
