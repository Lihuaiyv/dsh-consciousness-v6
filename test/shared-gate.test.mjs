/** 加固：因果族也要共同对象（requireSharedCausal）。纯函数。 */
import { buildRow } from '../src/modules/event_causal_link.js'
import { checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const A = { id: 'A1', start_at: '2026-12-01T10:00:00.000Z', end_at: '2026-12-01T10:30:00.000Z' }
const B = { id: 'B1', start_at: '2026-12-01T10:40:00.000Z', end_at: '2026-12-01T11:00:00.000Z' }
const judged = { relation: 'enable', arrow: 'A_to_B', tier: 2, confidence: 0.8, evidence: '现在呢你是一个分叉，干你自己的事情', why: 'A 铺好了路' }
const args = {
  A, B, judged, cf: null, judge: 'local:test@r8', nowIso: '2026-12-10T00:00:00.000Z', aid: AID,
  verify: { ok: true, evidence: '现在呢你是一个分叉，干你自己的事情', side: 'B', frag: 'f1' },
  uses: { ok: true, evidence: '先把库扫一遍', frag: 'f0' },
  shared: { ok: false },
}
const off = buildRow({ ...args })
ok('默认关：共同对象没核上也照旧（不改变生产）', off.status === 'confirmed', off.status)

const on = buildRow({ ...args, requireSharedCausal: true })
ok('开关 on：没共同对象 → candidate（不读）', on.status === 'candidate', on.status)
try { ok('开关 on：理由留痕 shared-gate', JSON.parse(on.reason).note === 'shared-gate->candidate', JSON.parse(on.reason).note) } catch { ok('开关 on：理由留痕 shared-gate', false, on.reason) }

const cause = buildRow({ ...args, judged: { ...judged, relation: 'cause' }, requireSharedCausal: 'enable' })
ok('enable-only 模式：cause 不受影响（只卡 enable）', cause.status === 'confirmed', cause.status)

done()
