/** D3：事卡进判词（compact）的接线检查：卡的文字进了提示、接缝变短。假库、假模型。 */
import { judgePairLink, fragmentsOf } from '../src/modules/event_causal_link.js'
import { buildDigest, digestText } from '../src/modules/event_digest.js'
import { makeDb, addEvent, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('compact')
const { db } = T
addEvent(db, { id: 'XA', day: '2026-12-06', start: '10:00', end: '10:30', title: '改阈值', cause: '主人要求', result: '改好了', frags: [['user', '把阈值改到 0.3，顺便重启服务'], ['assistant', '好，改了']] })
addEvent(db, { id: 'XB', day: '2026-12-06', start: '10:40', end: '11:10', title: '复查', frags: [['user', '阈值改到 0.3 了吗，服务重启没有'], ['assistant', '生效了']] })
let captured = ''
const complete = async ({ text }) => { captured = String(text || ''); return JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 2, evidence: '阈值改到 0.3 了吗', uses: '把阈值改到 0.3', shared: '阈值', confidence: 0.8, why: 'B 在验收 A 改的阈值' }) }
const A = db.prepare('SELECT id,title,start_at FROM events_v2 WHERE id=?').get('XA')
const B = db.prepare('SELECT id,title,start_at FROM events_v2 WHERE id=?').get('XB')
const dA = buildDigest(db, AID, 'XA')
const facts = digestText(dA)
const r = await judgePairLink({ A, B, fragsA: fragmentsOf(db, AID, 'XA'), fragsB: fragmentsOf(db, AID, 'XB'), complete, aid: AID, extraFacts: facts, compact: true })
ok('卡的文字进了提示词', captured.includes('目标：'), captured.slice(0, 120))
ok('compact 也照常判出结果（不炸）', r.row && r.row.kind === 'cause' && r.row.status === 'confirmed', r.row && r.row.kind)

// 对照：非 compact 时卡不在提示里
captured = ''
await judgePairLink({ A, B, fragsA: [], fragsB: [], complete, aid: AID })
ok('非 compact 不加卡（默认路径不变）', !captured.includes('目标：'), captured.slice(0, 120))

T.close()
done()
