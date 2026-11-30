/**
 * 2026-11-29：收口之后的「重开」不再卡人。
 * - 收口版（closed=1）之后，交一版「只摘 close、台面不动」的 = 重开，不再吃 note-required；
 * - 交一版「不带 close、台面换成本轮要做的活」的 = 一步重开，不再被 lateOpen 拦；
 * - 但这一版还带 close 时，不许顺手加没勾的新活（原意保留）；
 * - 英文码的回执都能翻成「哪里不对 + 下一步」。
 */
import assert from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import { ensureMotivationSchema, rememberMotivationTurn, submitPlan, planStage, logPlanTool } from '../src/modules/motivation.js'
import { planFailText } from '../src/modules/plan_fail_text.js'

const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE events(
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, type TEXT NOT NULL,
  payload TEXT NOT NULL, created_at TEXT NOT NULL)`)
ensureMotivationSchema(db)

const aid = 'agt_reopen'
rememberMotivationTurn(aid, { turnId: 'tr1', text: '重开测试', step: 0 })
const submit = (extra = {}) => submitPlan(db, aid, { motive: '同前', source: 'user', ...extra })
const lastRow = () => db.prepare('SELECT * FROM plan WHERE turn_id=? ORDER BY seq DESC LIMIT 1').get('tr1')

// 一、正常走一轮：开口 → 勾完 → 动手 → 收口
const p1 = submit({ motive: '先把重开这条路走通', items: [{ id: 'a', text: '先把这一条做完', done: false }] })
assert.equal(p1.ok, true, p1.reason)
const p2 = submit({ items: [{ id: 'a', text: '先把这一条做完', done: true }] })
assert.equal(p2.ok, true, p2.reason)
logPlanTool(db, aid, { turnId: 'tr1', tool: 'read' })
const p3 = submit({ items: [{ id: 'a', text: '先把这一条做完', done: true }], close: true })
assert.equal(p3.ok, true, p3.reason)
assert.equal(Number(lastRow().closed), 1)

// 二、只摘 close、台面不动、不写 note：这是重开，不该被 note-required 拦
const p4 = submit({ items: [{ id: 'a', text: '先把这一条做完', done: true }] })
assert.equal(p4.ok, true, p4.reason)
const row4 = lastRow()
assert.equal(Number(row4.closed), 0)
assert.ok(!String(row4.note || '').trim(), '重开这一版不该被逼着编 note')
assert.equal(planStage(row4), 'settle')

// 三、不带 close，直接把台面换成新活：一步重开，不再被 lateOpen 拦
const p5 = submit({
  items: [
    { id: 'a', text: '先把这一条做完', done: true },
    { id: 'b', text: '接着做下一件事', done: false },
  ],
  note: '重开这一轮，接着做下一件',
})
assert.equal(p5.ok, true, p5.reason)
assert.equal(planStage(lastRow()), 'open')

// 四、原意保留：这一版还带 close 时，不许顺手加没勾的新活
const p6 = submit({
  items: [
    { id: 'a', text: '先把这一条做完', done: true },
    { id: 'b', text: '接着做下一件事', done: true },
  ],
  close: true,
})
assert.equal(p6.ok, true, p6.reason)
assert.equal(Number(lastRow().closed), 1)
const p7 = submit({
  items: [
    { id: 'a', text: '先把这一条做完', done: true },
    { id: 'b', text: '接着做下一件事', done: true },
    { id: 'c', text: '又想顺手加一件新活', done: false },
  ],
  close: true,
  note: '想收口还加活',
})
assert.equal(p7.ok, false)
assert.ok(String(p7.reason).startsWith('收口之后又加'), p7.reason)

// 五、拒收回执：每个码都能翻成中文下一步
assert.ok(planFailText('note-required').includes('note'))
assert.ok(planFailText('same-text-mismatch:2').includes('第 2 段'))
assert.ok(planFailText('id-not-inherited:b7->c2').includes('b7->c2'))
assert.ok(planFailText('defer-or-check：先勾掉或延后 x').includes('x'))
assert.ok(planFailText('defer-or-check').includes('deferred'))
assert.ok(planFailText('defer-or-check').includes('原因'))
assert.equal(planFailText('收口之后又加了一条要动手的新活：x'), '收口之后又加了一条要动手的新活：x')
assert.ok(planFailText('no-turn').includes('内部问题'))

db.close()
console.log('通过 19 / 19')
