/** D4：resolve 降族（resolve→related）的构造测试 + 开关接线。假库、纯函数。 */
import { buildRow, resolveAsRelatedFlag } from '../src/modules/event_causal_link.js'
import { makeDb, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const A = { id: 'A1', start_at: '2026-12-01T10:00:00.000Z', end_at: '2026-12-01T10:30:00.000Z' }
const B = { id: 'B1', start_at: '2026-12-01T10:40:00.000Z', end_at: '2026-12-01T11:00:00.000Z' }
const judged = { relation: 'resolve', arrow: 'A_to_B', tier: 2, confidence: 0.8, evidence: '好，我去把这件事收尾', why: 'B 兑现了 A 留的话头' }
const verify = { ok: true, evidence: '好，我去把这件事收尾', side: 'B', frag: 'f1' }
const uses = { ok: true, evidence: '等你先跑一版', frag: 'f0' }
const shared = { ok: true, text: '这件事' }
const base = { A, B, judged, verify, uses, shared, cf: null, judge: 'local:test@r8', nowIso: '2026-12-10T00:00:00.000Z', aid: AID }

const keep = buildRow({ ...base })
ok('默认：resolve 还是 resolve（生产路径不变）', keep.kind === 'resolve', keep.kind)

const down = buildRow({ ...base, resolveAsRelated: true })
ok('降族：resolve → related', down.kind === 'related', down.kind)
ok('降族：状态是 weak（读得到但不叫因果）', down.status === 'weak', down.status)
try { ok('降族：理由里留痕 resolve->related', JSON.parse(down.reason).note === 'resolve->related', JSON.parse(down.reason).note) } catch { ok('降族：理由里留痕 resolve->related', false, down.reason) }

// 生产接线：judgeEvent 通过 resolveAsRelatedFlag 读开关
const T2 = makeDb('d4flag')
const { db } = T2
db.prepare("INSERT INTO flags(key,value) VALUES('event.causal.resolve.mode','related') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run()
ok('开关 on：读得到 related', resolveAsRelatedFlag(db) === true)
db.prepare("DELETE FROM flags WHERE key='event.causal.resolve.mode'").run()
ok('开关 off：默认 false', resolveAsRelatedFlag(db) === false)
T2.close()

done()
