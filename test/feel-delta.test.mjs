/** I6：情绪后置核验（feelDeltaOf）——只读，不改判定。假库。 */
import { feelDeltaOf } from '../src/modules/event_digest.js'
import { makeDb, addEvent, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('feel')
const { db } = T
addEvent(db, { id: 'FA', day: '2026-12-05', start: '10:00', end: '10:20', title: 'A', frags: [['user', 'a']] })
addEvent(db, { id: 'FB', day: '2026-12-05', start: '10:30', end: '10:50', title: 'B', frags: [['user', 'b']] })
addEvent(db, { id: 'FC', day: '2026-12-05', start: '11:00', end: '11:20', title: 'C（没情绪）', frags: [['user', 'c']] })

const feel = db.prepare('INSERT INTO affect_feel(id, agent_id, at, text, label, total) VALUES(?,?,?,?,?,?)')
feel.run('feel_a', AID, '2026-12-05T10:01:00.000Z', 'a', 'calm', -0.2)
feel.run('feel_b', AID, '2026-12-05T10:31:00.000Z', 'b', 'happy', 0.4)
db.prepare('UPDATE events_v2 SET feel_id=? WHERE id=?').run('feel_a', 'FA')
db.prepare('UPDATE events_v2 SET feel_id=? WHERE id=?').run('feel_b', 'FB')

const d = feelDeltaOf(db, AID, 'FA', 'FB')
ok('两边都有情绪：算出差值（0.4 − (−0.2) = 0.6）', d && d.delta === 0.6, d)
ok('一边没情绪：返回 null，不瞎算', feelDeltaOf(db, AID, 'FA', 'FC') === null, feelDeltaOf(db, AID, 'FA', 'FC'))
ok('两边都没情绪：返回 null', feelDeltaOf(db, AID, 'FC', 'FC') === null)

T.close()
done()
