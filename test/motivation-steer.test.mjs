/**
 * 动机 steer（2026-11-25）：轮尾补一步的判据与边界。
 * - 没交（missing）→ 补一次，消息形状对；同一会话同一轮不重复补；
 * - 台上还开着（open）→ 补，点名编号，要求勾掉或延后，了断了就 close；
 * - 台上都了断、还没 close（settle）→ 补，文案带 close；
 * - 收口了（closed）/ 写不办事（idle）→ 不补；
 * - mode=record、motivation.steer=off、motivation.on=off、没有轮次号、没有 agent → 不补。
 */
import assert from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import {
  ensureMotivationSchema, rememberMotivationTurn, submitPlan, planSteerMessage, steerPlanAtTurnEnd,
  autoCloseAtTurnEnd, logPlanTool,
} from '../src/modules/motivation.js'

const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE events(
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, type TEXT NOT NULL,
  payload TEXT NOT NULL, created_at TEXT NOT NULL)`)
db.exec(`CREATE TABLE agent_params(agent_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT, PRIMARY KEY(agent_id,key))`)
ensureMotivationSchema(db)

const aid = 'agt_steer'
const setParam = (k, v) => db.prepare('INSERT OR REPLACE INTO agent_params(agent_id,key,value) VALUES(?,?,?)').run(aid, k, JSON.stringify(v))
setParam('motivation.on', 'on')
setParam('motivation.mode', 'block')

const messages = []
const agent = { id: 's1', steer: (m) => messages.push(m) }
const steeredTurn = new Map()
const submit = (motive, items, extra = {}) => submitPlan(db, aid, { sessionId: 's1', motive, source: 'user', items, ...extra })

// 一、没交 → 补一次；同一轮第二次不再补
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 't1', text: '第一轮', step: 0 })
assert.equal(planSteerMessage(db, aid, 's1').stage, 'missing')
const s1 = steerPlanAtTurnEnd(db, aid, 's1', { turn: 1, agent, steeredTurn })
assert.ok(s1, '没交时应补一步')
assert.equal(messages.length, 1)
assert.equal(messages[0].role, 'user')
assert.equal(messages[0].source.kind, 'motivation-steer')
assert.ok(messages[0].id)
assert.ok(String(messages[0].content[0].text).includes('plan_note'))
assert.equal(steerPlanAtTurnEnd(db, aid, 's1', { turn: 1, agent, steeredTurn }), null, '同一轮不能补第二次')
assert.equal(messages.length, 1)

// 二、交了还开着（open）→ 补，点名这条
assert.equal(submit('先写一条计划再动手', [{ id: 'a', text: '第一条要做的事', done: false }]).ok, true)
const openMsg = planSteerMessage(db, aid, 's1')
assert.equal(openMsg.stage, 'open')
assert.ok(openMsg.text.includes('a：第一条要做的事'))
assert.ok(openMsg.text.includes('close'))

// 三、台上都勾完、没收口（settle）→ 补，文案带 close
assert.equal(submit('同前', [{ id: 'a', text: '第一条要做的事', done: true }]).ok, true)
const settleMsg = planSteerMessage(db, aid, 's1')
assert.equal(settleMsg.stage, 'settle')
assert.ok(settleMsg.text.includes('close'))
assert.ok(steerPlanAtTurnEnd(db, aid, 's1', { turn: 2, agent, steeredTurn }))
assert.equal(messages.length, 2)

// 四、收口后（closed）→ 不补
// 2026-11-26（收口要交账）：这一轮先得有一笔动手账，不然收口会被拒。
logPlanTool(db, aid, { turnId: 't1', tool: 'read' })
assert.equal(submit('同前', [{ id: 'a', text: '第一条要做的事', done: true }], { close: true }).ok, true)
assert.equal(planSteerMessage(db, aid, 's1'), null)

// 五、没有「空台」了：说话也算一条；交了收口版就不补
// 2026-11-26（收口要交账）：纯聊天轮没动手账，靠 talk 条目放行——这就是「说话的计划可以直接勾」。
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 't2', text: '第二轮', step: 0 })
assert.equal(submit('这轮先陪他说两句', [{ id: 'chat', text: '陪他说两句', done: true, talk: true }], { close: true }).ok, true)
assert.equal(planSteerMessage(db, aid, 's1'), null)

// 五之二：收口版 closed=1
const rowOf = (t) => db.prepare('SELECT closed FROM plan WHERE turn_id = ? ORDER BY seq DESC LIMIT 1').get(t)
assert.equal(Number(rowOf('t2').closed), 1, '收口的版本 closed=1')

// 五之三：轮尾自动收口——settle 时系统补最后一版；一版都没交不兜
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 't4', text: '第四轮', step: 0 })
assert.equal(submit('新的一轮计划要做的事', [{ id: 'b', text: '第二条要做的事', done: true }]).ok, true)
const ac = autoCloseAtTurnEnd(db, aid, 's1')
assert.ok(ac && ac.ok, 'settle 时应自动收口')
assert.equal(Number(rowOf('t4').closed), 1, '自动收口应写 closed=1')
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 't5', text: '第五轮', step: 0 })
assert.equal(autoCloseAtTurnEnd(db, aid, 's1'), null, '一版都没交不兜')

// 六、mode=record → 不补（只记账，不追）
rememberMotivationTurn(aid, { sessionId: 's1', turnId: 't3', text: '第三轮', step: 0 })
setParam('motivation.mode', 'record')
assert.equal(steerPlanAtTurnEnd(db, aid, 's1', { turn: 3, agent, steeredTurn }), null)
setParam('motivation.mode', 'block')

// 七、motivation.steer=off → 不补
setParam('motivation.steer', 'off')
assert.equal(steerPlanAtTurnEnd(db, aid, 's1', { turn: 4, agent, steeredTurn }), null)
setParam('motivation.steer', 'on')

// 八、motivation.on=off → 不补
setParam('motivation.on', 'off')
assert.equal(steerPlanAtTurnEnd(db, aid, 's1', { turn: 5, agent, steeredTurn }), null)
setParam('motivation.on', 'on')

// 九、没有轮次号 / 没有 agent → 不补
assert.equal(steerPlanAtTurnEnd(db, aid, 'no-such-session', { turn: 6, agent, steeredTurn }), null)
assert.equal(steerPlanAtTurnEnd(db, aid, 's1', { turn: 6, agent: null, steeredTurn }), null)

// 十、库里兜底（2026-11-25）：内存里的号没了（重载 / steer 步没走 preStep），flags 里最近那笔能救回来
db.exec('CREATE TABLE IF NOT EXISTS flags(key TEXT PRIMARY KEY, value TEXT)')
db.prepare('INSERT OR REPLACE INTO flags(key,value) VALUES(?,?)').run(
  'mot.lastTurn', JSON.stringify({ aid, sid: 's1', turnId: 't-fb', at: Date.now() }),
)
const fb = submitPlan(db, aid, {
  sessionId: 's1-no-memory', motive: '重载之后用库里的号兜底交一版', source: 'user',
  items: [{ id: 'f', text: '兜底这一条要够长', done: false }],
})
assert.equal(fb.ok, true, fb.reason)
// 别的 agent 不认这笔号
const other = submitPlan(db, 'agt_other', {
  motive: '别的 agent 不该认这笔号', source: 'user',
  items: [{ id: 'g', text: '别的 agent 的条目', done: false }],
})
assert.equal(other.ok, false)
assert.equal(other.reason, 'no-turn')
// 过期不认（31 分钟前）
db.prepare('INSERT OR REPLACE INTO flags(key,value) VALUES(?,?)').run(
  'mot.lastTurn', JSON.stringify({ aid, sid: 's1', turnId: 't-old', at: Date.now() - 31 * 60 * 1000 }),
)
assert.equal(submitPlan(db, aid, {
  sessionId: 's1-no-memory', motive: '过期的号不该再认', source: 'user',
  items: [{ id: 'h', text: '过期之后不该能交', done: false }],
}).reason, 'no-turn')

console.log('动机 steer：没交补一次 / 同轮不重复 / open 点名催了断 / settle 催 close / closed 与 idle 不补 / 开关与无轮次不补 / 库里兜底')
console.log('通过 31 / 31')
