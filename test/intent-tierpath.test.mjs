// 档差逐层停（2026-11-30）
import assert from 'node:assert/strict'
import { judgeTierPath } from '../src/modules/intent_tier.js'

const chain5 = ['第一层', '第二层', '第三层', '第四层', '第五层']

let pass = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

await test('档序正常：全过，不停', async () => {
  const tierOf = new Map([['第一层', 'physical'], ['第二层', 'physical'], ['第三层', 'psychological'], ['第四层', 'psychological'], ['第五层', 'ethical']])
  const r = await judgeTierPath({ path: chain5, tierOf, stopAtFirst: true })
  assert.equal(r.ok, true)
  assert.equal(r.stoppedAt, null)
  assert.deepEqual(r.jumps, [])
  assert.equal(r.hops.length, 4)
})

await test('第一跳就跨两档：只算一跳，停在第 1 层', async () => {
  const tierOf = new Map([['第一层', 'physical'], ['第二层', 'ethical'], ['第三层', 'ethical'], ['第四层', 'ethical'], ['第五层', 'ethical']])
  const r = await judgeTierPath({ path: chain5, tierOf, stopAtFirst: true })
  assert.equal(r.stoppedAt, 1)
  assert.equal(r.hops.length, 1, '后面的跳不该再算')
  assert.deepEqual(r.jumps, [1])
})

await test('第三跳才跨两档：停在第 3 层', async () => {
  const tierOf = new Map([['第一层', 'physical'], ['第二层', 'physical'], ['第三层', 'physical'], ['第四层', 'ethical'], ['第五层', 'ethical']])
  const r = await judgeTierPath({ path: chain5, tierOf, stopAtFirst: true })
  assert.equal(r.stoppedAt, 3)
  assert.equal(r.hops.length, 3)
})

await test('不传 stopAtFirst：给出全部跳，不早停', async () => {
  const tierOf = new Map([['第一层', 'physical'], ['第二层', 'ethical'], ['第三层', 'physical'], ['第四层', 'ethical'], ['第五层', 'ethical']])
  const r = await judgeTierPath({ path: chain5, tierOf, stopAtFirst: false })
  assert.equal(r.hops.length, 4)
  assert.equal(r.stoppedAt, null)
  assert.ok(r.jumps.length >= 2)
})

await test('回执里说清差几档、从哪档到哪档', async () => {
  const tierOf = new Map([['第一层', 'physical'], ['第二层', 'ethical']])
  const r = await judgeTierPath({ path: chain5.slice(0, 2), tierOf, stopAtFirst: true })
  assert.equal(r.stoppedAt, 1)
  const h = r.hops[0]
  assert.equal(h.from, 'physical')
  assert.equal(h.to, 'ethical')
  assert.equal(h.gap, 2)
  assert.equal(h.jump, true)
})

await test('链太短不判', async () => {
  const r = await judgeTierPath({ path: ['只有一句'] })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'too-short')
})

await test('有一边未定档：不算跳步，放行', async () => {
  const tierOf = new Map([['第一层', 'physical'], ['第二层', 'unknown']])
  const r = await judgeTierPath({ path: chain5.slice(0, 2), tierOf, stopAtFirst: true })
  assert.equal(r.stoppedAt, null)
})

console.log('\n通过 ' + pass + ' 项')
