/** W6：泛词不当人名 / 实体名（模型、代码、问题……）。 */
import { commit, seedTiers } from '../src/modules/relations.js'
import { resolveEntity } from '../src/modules/entities.js'
import { makeDb, checker } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('name-stop')
const { db } = T
const AID = 'a1'
seedTiers(db)
try { db.prepare("INSERT OR IGNORE INTO agents(id,name,mode,status,created_at) VALUES(?,?,?,?,?)").run(AID,'测试','daily','active',new Date().toISOString()) } catch (e) { console.log('agent insert:', e.message) }

ok('entities：模型被拒', resolveEntity(db, AID, '模型') === null)
ok('entities：代码被拒', resolveEntity(db, AID, '代码') === null)
ok('entities：问题被拒', resolveEntity(db, AID, '问题') === null)
const ent = resolveEntity(db, AID, '小周', 'person')
ok('entities：真名照建', !!ent && ent.name === '小周', ent)

ok('rel_person：模型被跳过', !!commit(db, AID, { kind: 'manual', source: 'ui', text: 'x', mutations: [{ op: 'person.create', person: { name: '模型' } }] }))
const n1 = db.prepare('SELECT COUNT(*) n FROM rel_person WHERE agent_id=?').get(AID).n
ok('rel_person：泛词没落库', n1 === 0, n1)

commit(db, AID, { kind: 'manual', source: 'ui', text: 'y', mutations: [{ op: 'person.create', person: { name: '小周' } }] })
const n2 = db.prepare('SELECT COUNT(*) n FROM rel_person WHERE agent_id=?').get(AID).n
ok('rel_person：真名能落库', n2 === 1, n2)

T.close()
done()
