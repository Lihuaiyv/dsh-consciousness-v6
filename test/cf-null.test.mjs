/** I8：反事实 cf=null（没跑）不再降级，只记一笔。纯函数。 */
import { buildRow } from '../src/modules/event_causal_link.js'
import { checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const A = { id: 'A1', start_at: '2026-12-01T10:00:00.000Z', end_at: '2026-12-01T10:30:00.000Z' }
const B = { id: 'B1', start_at: '2026-12-01T10:40:00.000Z', end_at: '2026-12-01T11:00:00.000Z' }
const okv = (text) => ({ ok: true, evidence: text, side: 'B', frag: 'f1' })
const base = (confidence) => ({
  A, B, cf: null, judge: 'local:test@r8', nowIso: '2026-12-10T00:00:00.000Z', aid: AID,
  judged: { relation: 'cause', arrow: 'A_to_B', tier: 2, confidence, evidence: '好，我去把这件事收尾', why: 'B 用了 A 的结论' },
  verify: okv('好，我去把这件事收尾'), uses: { ok: true, evidence: '等你先跑一版', frag: 'f0' }, shared: okv('这件事'),
})
const hi = buildRow(base(0.9))
ok('cf=null + 自信：保持 confirmed（不再降 candidate）', hi.status === 'confirmed', hi.status)
try { ok('cf=null：理由里记 cf=unavailable', JSON.parse(hi.reason).cf === 'unavailable', JSON.parse(hi.reason).cf) } catch { ok('cf=null：理由里记 cf=unavailable', false, hi.reason) }

const lo = buildRow(base(0.3))
ok('cf=null + 不自信：仍降 candidate（保守没变）', lo.status === 'candidate', lo.status)

done()
