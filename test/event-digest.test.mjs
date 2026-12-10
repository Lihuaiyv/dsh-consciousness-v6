/**
 * 事卡（D1，2026-12-10）：过程骨架 / 目标叙事 / 卡点 / 收口。假库，不联网。
 */
import { buildDigest, digestText } from '../src/modules/event_digest.js'
import { makeDb, addEvent, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('digest')
const { db } = T
try { db.prepare('ALTER TABLE affair_rows ADD COLUMN event_id TEXT').run() } catch { /* 已有 */ }

const DAY = '2026-12-05'
addEvent(db, { id: 'DA', day: DAY, start: '10:00', end: '11:00', title: '把阈值调好', cause: '主人要求调阈值', result: '阈值 0.3 生效，跑通了', frags: [
  ['user', '把阈值改到 0.3'], ['assistant', '改了，但门禁报错了'], ['user', '修一下'], ['assistant', '修好了，通过'],
] })
addEvent(db, { id: 'DB', day: DAY, start: '11:10', end: '11:40', title: '还没跑通的新件', result: '还在试', frags: [
  ['user', '这个怎么跑'], ['assistant', '跑不通，报错了'], ['user', '再试'], ['assistant', '还是失败'],
] })

let _n = 0
const add = (id, step, motive, at) => db.prepare('INSERT INTO affair_rows(id, agent_id, conversation_id, day, at, text, motive, motive_why, step, step_why, kind, place, open_json, event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  .run('afr_d' + (++_n), AID, null, DAY, at, 'x', motive, '', step, '', '', '', '[]', id)
add('DA', '定位 weak 边', '把阈值调好', `${DAY}T10:05:00.000Z`)
add('DA', '定位 weak 边', '把阈值调好', `${DAY}T10:10:00.000Z`) // 重复步，应去掉
add('DA', '改判词', '先别加料，只改核验', `${DAY}T10:20:00.000Z`)
add('DA', '跑金标', '把精度提上去', `${DAY}T10:40:00.000Z`)
add('DB', '试跑', '看看能不能跑', `${DAY}T11:15:00.000Z`)

const a = buildDigest(db, AID, 'DA')
ok('步骤：优先用用户原话（真实推进），不是事行复述', a.steps.length === 2 && a.steps[0] === '把阈值改到 0.3' && a.steps[1] === '修一下', a.steps)
ok('目标：动机去重，最多三段', a.goals.length === 3 && a.goals[0] === '把阈值调好' && a.goals[2] === '把精度提上去', a.goals)
ok('卡点：抓到“报错了”那类句子', /报错/.test(a.blocked_at), a.blocked_at)
ok('收口：最后一次“通过”在失败之后 → 是', a.closed === true, a.closed)
ok('未决：收口了就不写', a.open === '', a.open)

const b = buildDigest(db, AID, 'DB')
ok('没收口 → 否，并留未决', b.closed === false && b.open.length > 0, { closed: b.closed, open: b.open })

const txt = digestText(a)
ok('一行话：目标、过程、收口都在', txt.includes('目标：') && txt.includes('过程：') && txt.includes('收口：是'), txt)
ok('没这件 → null', buildDigest(db, AID, 'NOPE') === null)

// 无事行时退回碎片：另造一件只有碎片
addEvent(db, { id: 'DC', day: DAY, start: '12:00', end: '12:10', title: '只有碎片', frags: [['user', '第一句话'], ['assistant', '好']] })
const c = buildDigest(db, AID, 'DC')
ok('无事行：用用户碎片当步骤，不空', c.steps.length >= 1 && c.steps[0] === '第一句话', c.steps)

T.close()
done()
