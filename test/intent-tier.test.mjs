// 三档善判定（2026-11-30）
import assert from 'node:assert/strict'
import { TIERS, isTier, tierDistance, tierStepOk, buildTierPrompt, parseTier, judgeTier, climbTierVerdict, pickBackfillTiers } from '../src/modules/intent_tier.js'

let pass = 0
function test(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}
async function testAsync(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

test('三档只有三个，不许自创', () => {
  assert.deepEqual(TIERS, ['physical', 'psychological', 'ethical'])
  assert.equal(isTier('physical'), true)
  assert.equal(isTier('meta'), false)
  assert.equal(isTier(''), false)
})

test('算差几档', () => {
  assert.equal(tierDistance('physical', 'physical'), 0)
  assert.equal(tierDistance('physical', 'psychological'), 1)
  assert.equal(tierDistance('physical', 'ethical'), 2)
  assert.equal(tierDistance('ethical', 'physical'), 2)
  assert.equal(tierDistance('unknown', 'physical'), null)
})

test('只能同档或往上走一步', () => {
  assert.equal(tierStepOk('physical', 'psychological'), true)
  assert.equal(tierStepOk('physical', 'physical'), true)
  assert.equal(tierStepOk('physical', 'ethical'), false, '跳两档不该放行')
  assert.equal(tierStepOk('psychological', 'physical'), false, '不许倒回')
  assert.equal(tierStepOk('unknown', 'physical'), true, '有一边未定就不拦')
})

test('提示词把三档判据都写进去了', () => {
  const p = buildTierPrompt(['写交接文档', '碎片库干净'])
  assert.ok(p.system.includes('physical') && p.system.includes('psychological') && p.system.includes('ethical'))
  assert.ok(p.system.includes('某一个时刻做的一件具体事'))
  assert.ok(p.system.includes('一段时间里持续的状态'))
  assert.ok(p.text.includes('1. 写交接文档') && p.text.includes('2. 碎片库干净'))
})

test('解析：正常 JSON', () => {
  const got = parseTier('{"tiers":[{"i":1,"tier":"physical"},{"i":2,"tier":"ethical"}]}', 2)
  assert.deepEqual(got, [{ i: 1, tier: 'physical' }, { i: 2, tier: 'ethical' }])
})

test('解析：夹在话里的 JSON 也能拿出来', () => {
  const got = parseTier('好，我判完了：{"tiers":[{"i":1,"tier":"psychological"}]} 就这样', 1)
  assert.equal(got[0].tier, 'psychological')
})

test('解析：非法档名当未定，不崩', () => {
  const got = parseTier('{"tiers":[{"i":1,"tier":"meta"}]}', 1)
  assert.equal(got[0].tier, 'unknown')
})

test('解析：缺的补 unknown', () => {
  const got = parseTier('{"tiers":[{"i":1,"tier":"physical"}]}', 3)
  assert.equal(got.length, 3)
  assert.equal(got[1].tier, 'unknown')
  assert.equal(got[2].tier, 'unknown')
})

test('解析：完全不是 JSON 就全未定', () => {
  const got = parseTier('我不知道', 2)
  assert.deepEqual(got.map((x) => x.tier), ['unknown', 'unknown'])
})

await testAsync('判一批：ok 且条数对得上', async () => {
  const r = await judgeTier({
    texts: ['写交接文档', '碎片库干净'],
    complete: async () => '{"tiers":[{"i":1,"tier":"physical"},{"i":2,"tier":"psychological"}]}',
  })
  assert.equal(r.ok, true)
  assert.deepEqual(r.tiers.map((x) => x.tier), ['physical', 'psychological'])
})

await testAsync('空句子不判', async () => {
  const r = await judgeTier({ texts: [], complete: async () => '{}' })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'no-text')
})

await testAsync('没有 complete 就明说', async () => {
  const r = await judgeTier({ texts: ['x'] })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'no-complete')
})

await testAsync('模型抛错不崩', async () => {
  const r = await judgeTier({ texts: ['x'], complete: async () => { throw new Error('boom') } })
  assert.equal(r.ok, false)
  assert.ok(String(r.reason).startsWith('judge-throw'))
})

// ---- 2026-12-02：终极那句固定为最高终结层（不是一层） ----
test('根是固定最高的终结层：它自己的判档不参与比较', () => {
  const seq = [
    { tier: 'physical', root: true }, // 模型把根误判成物理
    { tier: 'ethical' },
    { tier: 'psychological' },
    { tier: 'physical' },
  ]
  assert.equal(climbTierVerdict(seq, { wantRoot: true }).ok, true)
})

test('根不顶替伦理层：缺伦理照样 incomplete', () => {
  const seq = [{ tier: 'ethical', root: true }, { tier: 'psychological' }, { tier: 'physical' }]
  const v = climbTierVerdict(seq, { wantRoot: true })
  assert.equal(v.ok, false)
  assert.equal(v.reason, 'tier-incomplete')
  assert.deepEqual(v.missing, ['ethical'])
})

test('两段链挂根：缺层，不是跳档', () => {
  const seq = [{ tier: 'physical', root: true }, { tier: 'physical' }]
  const v = climbTierVerdict(seq, { wantRoot: true })
  assert.equal(v.ok, false)
  assert.equal(v.reason, 'tier-incomplete')
})

test('根不占同档层数', () => {
  const seq = [{ tier: 'ethical', root: true }, { tier: 'ethical' }, { tier: 'ethical' }, { tier: 'ethical' }]
  assert.equal(climbTierVerdict(seq, { maxPer: 3 }).ok, true)
})

// ---- 2026-12-02：后补写档不再整条丢 ----
test('后补档回头：只丢接不上的那段，别的照写', () => {
  const r = pickBackfillTiers(['physical', 'psychological', 'physical', 'ethical'])
  assert.deepEqual(r.tiers, ['physical', 'psychological', null, 'ethical'])
  assert.deepEqual(r.dropped, [2])
})

test('后补档未知段：跳过，不打断后面', () => {
  const r = pickBackfillTiers(['physical', 'unknown', 'psychological'])
  assert.deepEqual(r.tiers, ['physical', null, 'psychological'])
  assert.deepEqual(r.dropped, [])
})

test('后补档一次跳两档：只丢跳的那段', () => {
  const r = pickBackfillTiers(['physical', 'ethical'])
  assert.deepEqual(r.tiers, ['physical', null])
  assert.deepEqual(r.dropped, [1])
})

test('关掉 partial 就回到旧行为：整条不写', () => {
  const r = pickBackfillTiers(['physical', 'psychological', 'physical'], { partial: false })
  assert.equal(r.tiers, null)
  assert.equal(r.skipped, 'tier-order')
})

test('全单调时一段都不丢', () => {
  const r = pickBackfillTiers(['physical', 'physical', 'psychological', 'ethical'])
  assert.deepEqual(r.dropped, [])
  assert.deepEqual(r.tiers, ['physical', 'physical', 'psychological', 'ethical'])
})

console.log('\n通过 ' + pass + ' 项')
