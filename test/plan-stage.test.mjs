/**
 * 勾和交：连续动手不拦；加新条、悄悄删条、没收口就 close，都拒收且不落行。
 * 都勾完进入 settle，别的工具被拦，plan_note / close（收口本身）放行。
 */
import assert from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import { ensureMotivationSchema, rememberMotivationTurn, submitPlan, planStage, motivationBlock, logToolUsed } from '../src/modules/motivation.js'

const db = new DatabaseSync(':memory:')
ensureMotivationSchema(db)
// 2026-11-26：「收口要交账」会查 events（turnWorked / workedSincePlan）；这个用例库是空的，先建表。
db.exec(`CREATE TABLE IF NOT EXISTS events(
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, type TEXT NOT NULL,
  payload TEXT NOT NULL, created_at TEXT NOT NULL)`)
const aid = 'agt_stage'
rememberMotivationTurn(aid, { turnId: 'turn_s', text: '把勾和交补上', step: 0 })

// 2026-11-29：非系统提交不许写「待补」；这里模拟系统占位
const stub = submitPlan(db, aid, { motive: '待补', source: 'self', items: [], note: '自动占位', system: true })
assert.equal(stub.ok, true, stub.reason)
assert.equal(planStage(db.prepare('SELECT * FROM plan ORDER BY seq DESC LIMIT 1').get()), 'missing')
assert.ok(motivationBlock('missing', 'write'))
assert.ok(motivationBlock('missing', 'read'))
assert.equal(motivationBlock('missing', 'plan_note'), '')

const real = submitPlan(db, aid, {
  motive: '把勾和交接到同一道闸上',
  source: 'user',
  items: [{ id: 'a', text: '先看现有的闸', done: false }],
})
assert.equal(real.ok, true, real.reason)
let row = db.prepare('SELECT * FROM plan ORDER BY seq DESC LIMIT 1').get()
assert.equal(planStage(row), 'open')
assert.equal(motivationBlock('open', 'write'), '')

const n0 = db.prepare('SELECT count(*) AS n FROM plan').get().n
const added = submitPlan(db, aid, {
  motive: '同前',
  source: 'user',
  items: [
    { id: 'a', text: '先看现有的闸', done: false },
    { id: 'b', text: '再写拒收', done: false },
  ],
})
assert.equal(added.ok, false)
assert.equal(added.reason, 'check-off-first')
assert.equal(db.prepare('SELECT count(*) AS n FROM plan').get().n, n0)

const earlyClose = submitPlan(db, aid, {
  motive: '同前',
  source: 'user',
  items: [{ id: 'a', text: '先看现有的闸', done: false }],
  close: true,
})
assert.equal(earlyClose.ok, false)
assert.equal(earlyClose.reason, 'open-items')
assert.equal(db.prepare('SELECT count(*) AS n FROM plan').get().n, n0)

const dropped = submitPlan(db, aid, { motive: '同前', source: 'user', items: [], note: '不要了' })
assert.equal(dropped.ok, false)
assert.equal(dropped.reason, 'defer-or-check：先勾掉或延后 a：先看现有的闸')

const ticked = submitPlan(db, aid, {
  motive: '同前',
  source: 'user',
  items: [{ id: 'a', text: '先看现有的闸', done: true }],
})
assert.equal(ticked.ok, true, ticked.reason)
row = db.prepare('SELECT * FROM plan ORDER BY seq DESC LIMIT 1').get()
assert.equal(planStage(row), 'settle')
assert.ok(motivationBlock('settle', 'write'))
assert.equal(motivationBlock('settle', 'plan_note'), '')

// 2026-11-26（收口要交账）：勾了不等于做了。这一轮一件工具都没动（没有 tool.used 账）就收口，拒收。
const noWork = submitPlan(db, aid, {
  motive: '同前',
  source: 'user',
  items: [{ id: 'a', text: '先看现有的闸', done: true }],
  close: true,
})
assert.equal(noWork.ok, false)
assert.match(String(noWork.reason), /收不了口/)
// 真动过手，有了账，才允许收口。
logToolUsed(db, aid, { tool: 'read', turnId: 'turn_s', ok: true })

const closed = submitPlan(db, aid, {
  motive: '同前',
  source: 'user',
  items: [{ id: 'a', text: '先看现有的闸', done: true }],
  close: true,
})
assert.equal(closed.ok, true, closed.reason)
row = db.prepare('SELECT * FROM plan ORDER BY seq DESC LIMIT 1').get()
assert.equal(planStage(row), 'closed')
assert.equal(Number(row.closed), 1)
// 收口本身永远放行；别的工具在清单没做完时照旧挡着。
assert.equal(motivationBlock('closed', 'close'), '')

// 2026-11-26（后加=开新活）：同一轮收口之后再冒出一条要动手的新条，拒收，得重新开这一轮。
// 2026-11-29：这条闸只对「本版也带 close」的生效——不带 close 的版本本身就是重开这一轮，
// 是唯一能一步走通的路，不该再拦（否则收口后永远加不了新活）。所以这里必须带 close。
const lateAdd = submitPlan(db, aid, {
  motive: '同前',
  source: 'user',
  note: '补一条新活',
  close: true,
  items: [
    { id: 'a', text: '先看现有的闸', done: true },
    { id: 'late', text: '后加的一件要动手的事', done: false },
  ],
})
assert.equal(lateAdd.ok, false)
assert.match(String(lateAdd.reason), /开新活/)

// 后加但一交上来就勾了的（补账）不算开新活，放行。
const lateDone = submitPlan(db, aid, {
  motive: '同前',
  source: 'user',
  note: '把刚做完的补记一条',
  items: [
    { id: 'a', text: '先看现有的闸', done: true },
    { id: 'newdone', text: '刚做完补记的一条', done: true },
  ],
})
assert.equal(lateDone.ok, true, lateDone.reason)

rememberMotivationTurn(aid, { turnId: 'turn_idle', text: '聊聊', step: 0 })
// 2026-11-25：没有「空台」——说话也算一步，台上一条都没有的版本被拒。
const empty = submitPlan(db, aid, { motive: '这轮不办事，就说说话', source: 'user', items: [], note: '不办事' })
assert.equal(empty.reason, 'empty-needs-plan')

const tooMany = submitPlan(db, aid, {
  motive: '这轮不办事，就说说话',
  source: 'user',
  note: '多了',
  items: [
    { id: '1', text: '一件事啊', done: false },
    { id: '2', text: '两件事啊', done: false },
    { id: '3', text: '三件事啊', done: false },
    { id: '4', text: '四件事啊', done: false },
  ],
})
assert.equal(tooMany.ok, false)
assert.equal(tooMany.reason, 'too-many-items')
console.log('通过 34 / 34')
