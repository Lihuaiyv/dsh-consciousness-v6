/**
 * 事行 ↔ 件 的回填（2026-12-09 收口版）：精确时间 / 唯一时间窗 / 同会话最近碎片，三条路 + 幂等 + 模糊不猜。
 * 假库，不联网。
 */
import { linkAffairEvents } from '../src/modules/affair_link.js'
import { makeDb, addEvent, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('affair-link')
const { db } = T
const DAY = '2026-12-05'
// 真库这列是后加的（affect_v4_shadow ALTER）；夹具表结构旧，补上
try { db.prepare('ALTER TABLE affair_rows ADD COLUMN event_id TEXT').run() } catch { /* 已有 */ }

addEvent(db, { id: 'EA', day: DAY, start: '10:00', end: '11:00', session: 's1', frags: [['user', '甲'], ['assistant', '乙']] })
addEvent(db, { id: 'EB', day: DAY, start: '11:10', end: '12:00', session: 's1', frags: [['user', '丙'], ['assistant', '丁']] })
// 两个重叠件（用于「模糊不猜」）
addEvent(db, { id: 'EC', day: DAY, start: '13:00', end: '14:00', session: 's2', frags: [['user', '戊']] })
addEvent(db, { id: 'ED', day: DAY, start: '13:30', end: '14:30', session: 's2', frags: [['user', '己']] })

const fragAt = (evId, i) => db.prepare('SELECT created_at FROM fragments WHERE id=?').get(`raw_${evId}_${i}`).created_at
const addAffair = (id, at, conv = null) => db.prepare(`INSERT INTO affair_rows(id, agent_id, conversation_id, day, at, text, motive, motive_why, step, step_why, kind, place, open_json, event_id)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`).run(id, AID, conv, DAY, at, '· 文本', 'm', 'w', 's', 'sw', '', '', '[]')

const exactAt = fragAt('EA', 0) // 与碎片时间完全一致
addAffair('afr_exact', exactAt)
addAffair('afr_window', '2026-12-05T10:15:00.000Z') // 落在 EA 窗内、不与碎片时间重合
// 造一条「时间在件窗之外」的碎片，专门测同会话路线
 db.prepare("INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day,form) VALUES('raw_EA_9',?,'s1','t9',9,'user','界外',?,?,'text')").run(AID, '2026-12-05T09:50:00.000Z', DAY)
 db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)').run('EA', 'raw_EA_9', AID, DAY)
 addAffair('afr_session', '2026-12-05T09:50:05.000Z', 's1')
addAffair('afr_ambig', '2026-12-05T13:45:00.000Z') // 同时落进 EC 和 ED
addAffair('afr_far', '2020-01-01T00:00:00.000Z') // 对不上任何

const r1 = linkAffairEvents(db, AID, DAY)
const evOf = (id) => db.prepare('SELECT event_id FROM affair_rows WHERE id=?').get(id).event_id

ok('精确时间：at 等于碎片时间 → 连到该碎片所属件', r1.exact === 1 && evOf('afr_exact') === 'EA', r1)
ok('唯一时间窗：落在且只落在一件里 → 连上', r1.window >= 1 && evOf('afr_window') === 'EA')
ok('同会话最近碎片（≤30 秒）：时间差 5 秒也能连', r1.session === 1 && evOf('afr_session') === 'EA')
ok('模糊不猜：两个件重叠覆盖 → 不写，记 ambiguous', r1.ambiguous === 1 && evOf('afr_ambig') === null)
ok('对不上：不瞎填', evOf('afr_far') === null && r1.unmatched >= 1)
const r2 = linkAffairEvents(db, AID, DAY)
ok('幂等：再跑一次不再写（剩下未连的仍留在待办，不重复写）', r2.updated === 0)

T.close()
done()
