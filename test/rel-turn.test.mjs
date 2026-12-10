/** W6-①：新关系账带轮次（写点手里有 turn 就落库）。 */
import { bumpRelation, commit, seedTiers } from '../src/modules/relations.js'
import { makeDb, checker } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('rel-turn')
const { db } = T
const AID = 'a1'
seedTiers(db)
db.prepare("INSERT OR IGNORE INTO agents(id,name,mode,status,created_at) VALUES(?,?,?,?,?)").run(AID, '测试', 'daily', 'active', new Date().toISOString())

const res = bumpRelation(db, AID, { v: 0.12, kind: 'chat', reason: '带轮次的一笔', turnId: 'turn_t1', sessionId: 'sess_t1' })
ok('bumpRelation 能写', !!(res && res.changed && res.changed.length), res)
const row = db.prepare("SELECT turn_id, session_id FROM rel_event WHERE agent_id=? AND kind='appraisal' ORDER BY rowid DESC LIMIT 1").get(AID)
ok('新 appraisal 行带 turn_id', row && String(row.turn_id) === 'turn_t1', row)
ok('新 appraisal 行带 session_id', row && String(row.session_id) === 'sess_t1', row)

commit(db, AID, { kind: 'manual', source: 'ui', text: '手写一笔', turn_id: 'turn_t2', session_id: 'sess_t2', mutations: [] })
const row2 = db.prepare("SELECT turn_id FROM rel_event WHERE agent_id=? AND turn_id='turn_t2'").get(AID)
ok('commit 传 turn_id 也落库', !!row2, row2)

// 不传就还是 null（旧行为不破坏）
bumpRelation(db, AID, { v: -0.1, kind: 'chat', reason: '不带轮次' })
const row3 = db.prepare("SELECT turn_id FROM rel_event WHERE agent_id=? AND kind='appraisal' ORDER BY rowid DESC LIMIT 1").get(AID)
ok('不传保持 null', row3 && row3.turn_id === null, row3)

T.close()
done()
