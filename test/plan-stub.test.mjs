/**
 * 自动占位「待补」不算交。
 * 换成第一份真计划时不要求 note；对占位写「同前」不算动机。
 * 工具名探针：motivation.on 才记账，并且从不拒绝。
 */
import assert from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import { ensureMotivationSchema, rememberMotivationTurn, submitPlan, planNeedsMotive } from '../src/modules/motivation.js'
import { makeNameProbeGuard } from '../src/modules/owner_gate.js'

const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE events(
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, type TEXT NOT NULL,
  payload TEXT NOT NULL, created_at TEXT NOT NULL)`)
ensureMotivationSchema(db)

const aid = 'agt_stub'
assert.equal(planNeedsMotive(null), true)

rememberMotivationTurn(aid, { turnId: 'turn_stub', text: '看看闸', step: 0 })
// 2026-11-29：非系统提交不许写「待补」；这里模拟的是系统占位
const stub = submitPlan(db, aid, { motive: '待补', source: 'self', items: [], note: '自动占位', pathSkip: '测试占位，不挂树', system: true })
assert.equal(stub.ok, true, stub.reason)
const stubRow = db.prepare('SELECT motive FROM plan WHERE turn_id=? ORDER BY seq DESC LIMIT 1').get('turn_stub')
assert.equal(planNeedsMotive(stubRow), true)

const same = submitPlan(db, aid, {
  motive: '同前',
  source: 'user',
  items: [{ id: 'a', text: '读闸的代码', done: false }],
})
assert.equal(same.ok, false)
assert.equal(same.reason, 'motive-required')

const real = submitPlan(db, aid, {
  motive: '看闸为什么把占位当成已交',
  source: 'user',
  items: [{ id: 'a', text: '读闸的代码', done: false }],
})
assert.equal(real.ok, true, real.reason)
assert.equal(real.seq, 2)
const realRow = db.prepare('SELECT motive FROM plan WHERE turn_id=? ORDER BY seq DESC LIMIT 1').get('turn_stub')
assert.equal(planNeedsMotive(realRow), false)

const checked = submitPlan(db, aid, {
  motive: '同前',
  source: 'user',
  items: [{ id: 'a', text: '读闸的代码', done: true }],
})
assert.equal(checked.ok, true, checked.reason)
const renamed = submitPlan(db, aid, {
  motive: '同前',
  source: 'user',
  items: [{ id: 'a', text: '改了这几个字', done: true }],
})
assert.equal(renamed.ok, false)
assert.equal(renamed.reason, 'note-required')

const probeOff = makeNameProbeGuard({
  getDb: () => db,
  getAid: () => aid,
  param: () => 'off',
})
assert.equal(probeOff({ name: 'write', agent: { id: 's1' } }), undefined)
assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE type='gate.probe'").get().n, 0)

const probeOn = makeNameProbeGuard({
  getDb: () => db,
  getAid: () => aid,
  param: (k) => (k === 'motivation.on' ? 'on' : 'off'),
})
assert.equal(probeOn({ name: 'write', agent: { id: 's1' } }), undefined)
const hit = db.prepare("SELECT payload FROM events WHERE type='gate.probe'").get()
assert.ok(hit && JSON.parse(hit.payload).name === 'write', hit)
console.log('通过 15 / 15')
