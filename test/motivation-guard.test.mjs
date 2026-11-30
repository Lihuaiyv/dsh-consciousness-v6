/**
 * 动机的“自由 + 强制”边界：
 * - 没交：write 这类动手工具被拒，read / plan_note / feel 放行；
 * - 交了未勾完：动手放行；
 * - 勾完未收口：动手被拒，plan_note 放行；
 * - 声明收口：close 永远放行；清单项（emotion）放行；读、查、写都拒，清单空了也拒；
 * - 清单按“成功”算；affect-off 算不适用；空清单就是空；
 * - mode=record 只记账不拒，mode=remind 连账都不记；
 * - 跨轮：同一段会话的上一版要能查到，没勾完的编号要继承。
 */
import assert from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import {
  ensureMotivationSchema, rememberMotivationTurn, submitPlan, planStage,
  motivationVerdict, motivationGuard, pendingChecklist, checklistOf, logToolUsed,
  currentMotivationTurn, latestPlanForConversation, logPlanTool,
} from '../src/modules/motivation.js'

const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE events(
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, type TEXT NOT NULL,
  payload TEXT NOT NULL, created_at TEXT NOT NULL)`)
db.exec(`CREATE TABLE agent_params(agent_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT, PRIMARY KEY(agent_id,key))`)
ensureMotivationSchema(db)

const aid = 'agt_guard'
const setParam = (k, v) => db.prepare('INSERT OR REPLACE INTO agent_params(agent_id,key,value) VALUES(?,?,?)').run(aid, k, JSON.stringify(v))
setParam('motivation.on', 'on')
setParam('motivation.mode', 'block')

const submit = (motive, items, extra = {}) => submitPlan(db, aid, { motive, source: 'user', items, ...extra })
const verdict = (tool) => motivationVerdict(db, aid, tool)

// 一、没交：动手被拒，读和计划工具放行
rememberMotivationTurn(aid, { turnId: 't1', text: '第一轮', step: 0 })
assert.equal(verdict('write').block, true)
assert.equal(verdict('pwsh').block, true)
assert.equal(verdict('read').block, false) // 2026-11-25：没交也放读，读没有副作用
assert.equal(verdict('grep').block, false)
assert.equal(verdict('plan_note').block, false)
assert.equal(verdict('feel').block, false)

const q1 = submit('先把边界定清楚，再动手改代码', [{ id: 'a', text: '先写这一条', done: false }])
assert.equal(q1.ok, true, q1.reason)
assert.equal(planStage(db.prepare('SELECT * FROM plan WHERE turn_id=? ORDER BY seq DESC LIMIT 1').get('t1')), 'open')
assert.equal(verdict('write').block, false)

// 二、勾完未收口：动手被拒，plan_note 放行
const ticked = submit('同前', [{ id: 'a', text: '先写这一条', done: true }])
assert.equal(ticked.ok, true, ticked.reason)
assert.equal(verdict('write').block, true)
assert.equal(verdict('plan_note').block, false)

// 三、声明收口：close 永远放行；清单项放行，别的动手被拒
// 2026-11-26（收口要交账）：先记一笔动手账，否则收口会被拒（这版勾了 a，就当看过一眼）。
logPlanTool(db, aid, { tool: 'read', turnId: 't1' })
const closed = submit('同前', [{ id: 'a', text: '先写这一条', done: true }], { close: true })
assert.equal(closed.ok, true, closed.reason)
assert.equal(verdict('close').block, false)
assert.equal(verdict('emotion').block, false)
assert.equal(verdict('write').block, true)
// 2026-11-26 主人定：收口之后催已经在跑的子代理算收尾，放行；拉新子代理照旧拦。
assert.equal(verdict('send_message').block, false)
assert.equal(verdict('subagent').block, true)
assert.equal(pendingChecklist(db, aid, 't1'), 'emotion')

// 四、清单按成功算：失败不算、affect-off 算不适用
logToolUsed(db, aid, { tool: 'emotion', turnId: 't1', ok: false, reason: 'not-ready' })
assert.equal(pendingChecklist(db, aid, 't1'), 'emotion')
logToolUsed(db, aid, { tool: 'emotion', turnId: 't1', ok: false, reason: 'affect-off' })
assert.equal(pendingChecklist(db, aid, 't1'), null)
// 2026-11-25：收口后只拦动手，读放行——收尾要确认清单、回看数据，不该被自己的闸关在门外。
assert.equal(verdict('read').block, false)
assert.equal(verdict('grep').block, false)
assert.equal(verdict('write').block, true)

// 五、清单空 = 真的空
setParam('motivation.close.list', [])
assert.deepEqual(checklistOf(db, aid), [])
assert.equal(pendingChecklist(db, aid, 't1'), null)

// 六、mode=record：只记账不拒；mode=remind：连账都不记
setParam('motivation.close.list', ['emotion'])
rememberMotivationTurn(aid, { turnId: 't2', text: '第二轮', step: 0 })
const guard = motivationGuard({ getDb: () => db, getAid: () => aid, getAidForSession: () => aid })
setParam('motivation.mode', 'record')
const n0 = db.prepare("SELECT count(*) AS n FROM events WHERE type='plan.check'").get().n
assert.equal(guard({ name: 'write', agent: { id: 's1' } }), undefined)
assert.ok(db.prepare("SELECT count(*) AS n FROM events WHERE type='plan.check'").get().n > n0)
setParam('motivation.mode', 'remind')
const n1 = db.prepare("SELECT count(*) AS n FROM events WHERE type='plan.check'").get().n
assert.equal(guard({ name: 'write', agent: { id: 's1' } }), undefined)
assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE type='plan.check'").get().n, n1)
setParam('motivation.mode', 'block')
assert.equal(typeof guard({ name: 'write', agent: { id: 's1' } }), 'string')
assert.equal(guard({ name: 'read', agent: { id: 's1' } }), undefined) // 2026-11-25：没交也放读

// 七、质量门槛
rememberMotivationTurn(aid, { turnId: 't3', text: '第三轮', step: 0 })
assert.equal(submitPlan(db, aid, { motive: '短', source: 'user', items: [{ id: 'a', text: '这一条够长', done: false }] }).reason, 'motive-too-short')
assert.equal(submitPlan(db, aid, { motive: '这一条动机够长了', source: 'user', items: [{ id: 'a', text: '短', done: false }] }).reason, 'item-too-short')
assert.equal(submitPlan(db, aid, { motive: '这一条动机够长了', items: [{ id: 'a', text: '这一条够长', done: false }] }).reason, 'source-required')
assert.equal(submitPlan(db, aid, { motive: '这一条动机够长了', source: 'user', items: [] }).reason, 'empty-needs-plan') // 2026-11-25：没有空台，说话也算一条
// 2026-11-25：说话也算一条——带一条「陪他说两句」的版本能交，做完就是 settle。
const idle = submitPlan(db, aid, { motive: '这轮先陪他说两句', source: 'user', items: [{ id: 'c', text: '陪他说两句', done: true }], note: '换了说法' })
assert.equal(idle.ok, true, idle.reason)
assert.equal(planStage(db.prepare('SELECT * FROM plan WHERE turn_id=? ORDER BY seq DESC LIMIT 1').get('t3')), 'settle')

// 八、按会话分开：另一个窗口的计划不能把这边打开，也不能把这边锁死
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 't1s', text: '窗口一', step: 0 })
rememberMotivationTurn(aid, { sessionId: 's2', turnId: 't2s', text: '窗口二', step: 0 })
assert.equal(currentMotivationTurn(aid, 's1').turnId, 't1s')
assert.equal(currentMotivationTurn(aid, 's2').turnId, 't2s')
assert.equal(motivationVerdict(db, aid, 'write', 's1').block, true)
const p2 = submitPlan(db, aid, {
  sessionId: 's2', motive: '窗口二先交一版计划再动手', source: 'user',
  items: [{ id: 'x', text: '窗口二要做的事', done: false }],
})
assert.equal(p2.ok, true, p2.reason)
assert.equal(motivationVerdict(db, aid, 'write', 's2').block, false)
assert.equal(motivationVerdict(db, aid, 'write', 's1').block, true)

// 九、跨轮许可证：同一段会话里，取当前轮之前的最新一版；宿主工具放行要留账
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 'tc1', conversationId: 'conv1', step: 0 })
const c1 = submitPlan(db, aid, {
  sessionId: 's1', motive: '跨轮许可证先交第一版', source: 'user',
  items: [{ id: 'old', text: '旧轮没做完的事', done: false }],
})
assert.equal(c1.ok, true, c1.reason)
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 'tc2', conversationId: 'conv1', step: 0 })
const prev = latestPlanForConversation(db, aid, 'conv1', 'tc2')
assert.ok(prev && prev.turn_id === 'tc1', 'latestPlanForConversation returns previous turn')
assert.equal(latestPlanForConversation(db, aid, '', 'tc2'), null)
logPlanTool(db, aid, { sessionId: 's1', turnId: 'tc2', tool: 'read' })
const pt = db.prepare("SELECT payload FROM events WHERE type='plan.tool' AND payload LIKE '%tc2%'").get()
assert.ok(pt && JSON.parse(pt.payload).turnId === 'tc2', 'plan.tool records turn')

// 十、跨轮许可证：新一轮第一版必须继承上一轮没勾完的编号
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 'td1', conversationId: 'conv2', step: 0 })
const d1 = submitPlan(db, aid, {
  sessionId: 's1', motive: '跨轮继承先交第一版', source: 'user',
  items: [{ id: 'x', text: '旧轮没做完的事', done: false }],
})
assert.equal(d1.ok, true, d1.reason)
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 'td2', conversationId: 'conv2', step: 0 })
const dropX = submitPlan(db, aid, {
  sessionId: 's1', motive: '换一件新的事来做', source: 'user',
  items: [{ id: 'y', text: '新的一件事啊', done: false }], note: '换事',
})
assert.equal(dropX.ok, false)
assert.equal(dropX.reason, 'defer-or-check：先勾掉或延后 x：旧轮没做完的事')
const addWhileOpen = submitPlan(db, aid, {
  sessionId: 's1', motive: '换一件新的事来做', source: 'user',
  items: [{ id: 'x', text: '旧轮没做完的事', done: false }, { id: 'y', text: '新的一件事啊', done: false }], note: '加新条',
})
assert.equal(addWhileOpen.ok, false)
assert.equal(addWhileOpen.reason, 'check-off-first')
const deferX = submitPlan(db, aid, {
  sessionId: 's1', motive: '换一件新的事来做', source: 'user',
  items: [{ id: 'y', text: '新的一件事啊', done: false }],
  deferred: [{ id: 'x', text: '旧轮没做完的事', reason: '这轮先不做' }], note: '把旧事延后',
})
assert.equal(deferX.ok, true, deferX.reason)
// 换号：新开一段会话，旧编号 x 还开着
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 'td3', conversationId: 'conv3', step: 0 })
const d3 = submitPlan(db, aid, {
  sessionId: 's1', motive: '换号测试先交第一版', source: 'user',
  items: [{ id: 'x', text: '旧轮没做完的事', done: false }],
})
assert.equal(d3.ok, true, d3.reason)
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 'td4', conversationId: 'conv3', step: 0 })
const renamed = submitPlan(db, aid, {
  sessionId: 's1', motive: '换一件新的事来做', source: 'user',
  items: [{ id: 'x2', text: '旧轮没做完的事', done: false }], note: '换号重写',
})
assert.equal(renamed.ok, false)
assert.ok(String(renamed.reason).startsWith('id-not-inherited'), renamed.reason)

// 十一、门 3/4：上一轮动过手没继承 → 拒；勾完了没收口 → 拒
rememberMotivationTurn(aid, { turnId: 'td5', conversationId: 'conv4', step: 0 })
const g1 = submitPlan(db, aid, {
  motive: '门三门四先交第一版', source: 'user',
  items: [{ id: 'x', text: '旧轮没做完的事', done: false }],
})
assert.equal(g1.ok, true, g1.reason)
logPlanTool(db, aid, { turnId: 'td5', tool: 'read' })
rememberMotivationTurn(aid, { turnId: 'td6', conversationId: 'conv4', step: 0 })
assert.equal(verdict('read').stage, 'carry-over')
const g2 = submitPlan(db, aid, {
  motive: '门三门四继承旧编号', source: 'user',
  items: [{ id: 'x', text: '旧轮没做完的事', done: false }],
})
assert.equal(g2.ok, true, g2.reason)
assert.equal(verdict('read').block, false)
const g3 = submitPlan(db, aid, {
  motive: '同前', source: 'user',
  items: [{ id: 'x', text: '旧轮没做完的事', done: true }],
})
assert.equal(g3.ok, true, g3.reason)
assert.equal(verdict('read').block, true)
// 2026-11-26（收口要交账）：这一轮也要有动手账，收口才放行。
logPlanTool(db, aid, { turnId: 'td6', tool: 'read' })
const g4 = submitPlan(db, aid, {
  motive: '同前', source: 'user',
  items: [{ id: 'x', text: '旧轮没做完的事', done: true }], close: true,
})
assert.equal(g4.ok, true, g4.reason)
assert.equal(verdict('close').block, false)
assert.equal(verdict('write').block, true)

// 十、只有会话键、没有「光意识体」那一格时，不带会话号交不上（真机 plan_note 曾经这样）
const aidOnly = 'agt_sid_only'
rememberMotivationTurn(aidOnly, { sessionId: 'only', turnId: 't_only', text: '只有会话键', step: 0 })
const lost = submitPlan(db, aidOnly, {
  motive: '不带会话号就交不进去呀', source: 'user',
  items: [{ id: 'a', text: '读源码定位轮次', done: false }],
})
assert.equal(lost.reason, 'no-turn')
const found = submitPlan(db, aidOnly, {
  sessionId: 'only', motive: '带上会话号才能交进去', source: 'user',
  items: [{ id: 'a', text: '读源码定位轮次', done: false }],
})
assert.equal(found.ok, true, found.reason)

db.close()
console.log('motivation-guard ok')
console.log('通过 68 / 68')

