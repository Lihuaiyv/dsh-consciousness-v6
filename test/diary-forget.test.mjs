/** W6：日记引用了被藏的轮次——不静默消失，要标出来。 */
import { collectCandidates } from '../src/modules/diary.js'
import { addEvent, makeDb, checker } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('diary-forget')
const { db } = T
const AID = 'a1'
const t0 = new Date(Date.now() - 26 * 3600e3).toISOString()

addEvent(db, { id: 'evD', day: '2026-12-09', startAt: t0, endAt: new Date(Date.parse(t0) + 60e3).toISOString(), title: '红烧肉', summary: '红烧肉多放糖', frags: [['user', '红烧肉多放糖']] })
db.prepare("UPDATE events_v2 SET turn_ids=? WHERE id='evD'").run(JSON.stringify(['turn_h1']))
db.prepare("INSERT INTO forgotten_turn(memory_id,agent_id,turn_id,at,actor,undone_at,approx) VALUES(?,?,?,?,?,NULL,0)").run('mh', AID, 'turn_h1', t0, 'user')

const out = collectCandidates(db, AID, '2026-12-09')
const marked = out.find((x) => x.forgotten_turns === true)
ok('日记素材里有「标出来」的占位', !!marked, out.filter((x) => /收起/.test(String(x.title))).map((x) => x.title))
ok('占位说明写清是引用了收起的话', marked && String(marked.title).includes('收起'), marked && marked.title)
ok('不泄漏藏轮原话', !JSON.stringify(out).includes('红烧肉多放糖'), JSON.stringify(out).slice(0, 300))

T.close()
done()
