/**
 * 判边加料（2026-12-10）：产出物抽取 / 动机标签 / 结构提示。假库，不联网。
 */
import { produceOf, motiveOf, hintText } from '../src/modules/causal_hints.js'
import { makeDb, addEvent, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('hints')
const { db } = T
try { db.prepare('ALTER TABLE affair_rows ADD COLUMN event_id TEXT').run() } catch { /* 已有 */ }

const DAY = '2026-12-05'
addEvent(db, { id: 'HA', day: DAY, start: '10:00', end: '10:30', title: '把阈值改到 0.3', cause: '主人要求调阈值', result: '阈值 0.3，改了 `event_causal_link.js`', frags: [['user', '把阈值改到 0.3'], ['assistant', '好，阈值 0.3 已落']] })
addEvent(db, { id: 'HB', day: DAY, start: '10:40', end: '11:10', title: '复查阈值', result: '阈值 0.3 生效', frags: [['user', '阈值 0.3 生效了吗'], ['assistant', '生效了']] })
addEvent(db, { id: 'HC', day: DAY, start: '12:00', end: '12:20', title: '换话题', frags: [['user', '今天吃啥']] })

const prodA = produceOf(db, AID, 'HA')
ok('产出物：抽出小数、反引号代码；年份不抽', prodA.some((p) => p.text === '0.3') && prodA.some((p) => p.text.includes('event_causal_link')) && !prodA.some((p) => p.text === '2026'), prodA)
ok('产出物：没东西就返回空数组', produceOf(db, AID, 'NOPE').length === 0)

const h1 = hintText(db, AID, { id: 'HA' }, { id: 'HB' })
ok('结构提示：B 里出现了 A 的产出物 → 写出来', h1.includes('B 原文里出现了') && h1.includes('0.3'), h1)
const h2 = hintText(db, AID, { id: 'HA' }, { id: 'HC' })
ok('结构提示：B 里一个都没提到 → 也写明', h2.includes('一个都没提到'), h2)

db.prepare('INSERT INTO affair_rows(id, agent_id, conversation_id, day, at, text, motive, motive_why, step, step_why, kind, place, open_json, event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('afr_t1', AID, null, DAY, '2026-12-05T10:00:00.000Z', '文本', '把阈值调好', 'w', 's', 'sw', '', '', '[]', 'HA')
ok('动机：按件查得到第一句 motive', motiveOf(db, AID, 'HA') === '把阈值调好')
ok('动机：没有动机就返回空串', motiveOf(db, AID, 'HB') === '')

db.prepare('INSERT INTO affair_rows(id, agent_id, conversation_id, day, at, text, motive, motive_why, step, step_why, kind, place, open_json, event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('afr_t2', AID, null, DAY, '2026-12-05T12:00:00.000Z', '文本', '吃点好的', 'w', 's', 'sw', '', '', '[]', 'HC')
const h3 = hintText(db, AID, { id: 'HA' }, { id: 'HC' })
ok('结构提示：两个目标不同 → 标明「不同目标」', h3.includes('不同目标') && h3.includes('把阈值调好') && h3.includes('吃点好的'), h3)

const h4 = hintText(db, AID, { id: 'HA' }, { id: 'HC' }, { positiveOnly: true })
ok('正面模式：没命中就什么都不说（不写否定）', h4 === '', h4)
const h5 = hintText(db, AID, { id: 'HA' }, { id: 'HA' }, { positiveOnly: true })
ok('正面模式：命中/同目标时写出来，并注明「当加分」', h5.includes('当加分') && h5.includes('同一个目标'), h5)

T.close()
done()
