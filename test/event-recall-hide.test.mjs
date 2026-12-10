/** D137：事件联想过忘口——被收起来的轮挂的冷事不再露面。 */
import { recallEvents } from '../src/modules/event_recall.js'
import { makeDb, checker } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const { db } = makeDb('recall-hide')
const AID = 'a1'
const t = new Date(Date.now() - 48 * 3600e3).toISOString()

db.prepare('INSERT INTO cold_events(id,agent_id,title,story,who,start_at,end_at,turn_ids,quotes,cues,status,weight,cut_rev,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  .run('cold_x', AID, '做菜', '经过', '[]', t, t, JSON.stringify(['turn_hide_1']), '[]', '[]', '过去了', 0.5, 1, t)
db.prepare('INSERT INTO hot_events(id,agent_id,title,story,cues,source_cold_ids,op,reason,version,active,state,want,ceiling,mentions,created_at,changed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  .run('hot_x', AID, '做菜', '经过', JSON.stringify(['红烧肉']), JSON.stringify(['cold_x']), 'merge', 'test', 1, 1, '待联想', 0.9, 1, 0, t, t)

const hit = recallEvents(db, AID, '红烧肉怎么做', { limit: 3, minScore: 0.01 })
ok('没被忘时能联想出来', hit.ok && hit.items.length === 1, hit)

db.prepare("INSERT INTO forgotten_turn(memory_id,agent_id,turn_id,at,actor,undone_at,approx) VALUES(?,?,?,?,?,NULL,0)").run('m1', AID, 'turn_hide_1', t, 'user')
const hid = recallEvents(db, AID, '红烧肉怎么做', { limit: 3, minScore: 0.01 })
ok('被收起后不再露面', hid.ok && hid.items.length === 0, hid)

db.prepare("UPDATE forgotten_turn SET undone_at='2026-12-10T00:00:00Z' WHERE agent_id=? AND turn_id=?").run(AID, 'turn_hide_1')
const back = recallEvents(db, AID, '红烧肉怎么做', { limit: 3, minScore: 0.01 })
ok('解除后又回来', back.ok && back.items.length === 1, back)

// 健壮性：turn_ids 坏成非 JSON 时，不能因为过滤把联想全弄没（宁可多露，不能崩）
db.prepare("UPDATE forgotten_turn SET undone_at=NULL WHERE agent_id=? AND turn_id=?").run(AID, 'turn_hide_1')
db.prepare("UPDATE cold_events SET turn_ids='not-json' WHERE id='cold_x'").run()
const bad = recallEvents(db, AID, '红烧肉怎么做', { limit: 3, minScore: 0.01 })
ok('坏数据不崩、照常联想', bad.ok && bad.items.length === 1, bad)

// 健壮性：冷事被删了也不崩
db.prepare("DELETE FROM cold_events WHERE id='cold_x'").run()
const gone = recallEvents(db, AID, '红烧肉怎么做', { limit: 3, minScore: 0.01 })
ok('冷事缺失不崩', gone.ok === true, gone)

done()
