// 动态分桶（2026-11-30）
import assert from 'node:assert/strict'
import { bucketRepresentatives, buildBucketPrompt, parseBucket, assignBucket, bucketStats } from '../src/modules/intent_bucket.js'

let pass = 0
function test(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}
async function testAsync(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

test('代表 = 没有挂桶的节点，按 hits 降序', () => {
  const reps = bucketRepresentatives([
    { id: 'a', text: '甲', hits: 2, bucketId: null },
    { id: 'b', text: '乙', hits: 9, bucketId: null },
    { id: 'c', text: '丙', hits: 5, bucketId: 'a' },
  ])
  assert.deepEqual(reps.map((r) => r.id), ['b', 'a'])
})

test('自己就是代表的也算代表', () => {
  const reps = bucketRepresentatives([{ id: 'a', text: '甲', hits: 1, bucketId: 'a' }])
  assert.deepEqual(reps.map((r) => r.id), ['a'])
})

test('提示词写明「拿不准回 0」', () => {
  const p = buildBucketPrompt('碎片库干净', [{ id: 'a', text: '碎片库只记原话' }])
  assert.ok(p.system.includes('match'))
  assert.ok(p.system.includes('拿不准回 0'))
  assert.ok(p.text.includes('新句子：碎片库干净'))
  assert.ok(p.text.includes('1. 碎片库只记原话'))
})

test('解析：命中编号', () => {
  assert.equal(parseBucket('{"match":2}', 3).match, 2)
})

test('解析：0 表示不开桶也不落', () => {
  assert.equal(parseBucket('{"match":0}', 3).match, 0)
})

test('解析：越界当 0', () => {
  assert.equal(parseBucket('{"match":9}', 3).match, 0)
  assert.equal(parseBucket('{"match":-1}', 3).match, 0)
})

test('解析：不是 JSON 当 0', () => {
  assert.equal(parseBucket('随便', 3).match, 0)
})

await testAsync('没有代表：自己就是新桶', async () => {
  const r = await assignBucket({ text: '第一句', reps: [] })
  assert.equal(r.ok, true)
  assert.equal(r.isNew, true)
  assert.equal(r.bucketId, null)
})

await testAsync('命中代表：落进已有桶', async () => {
  const r = await assignBucket({
    text: '不只是一个会被重置的反应',
    reps: [{ id: 'con', text: '让下一个我能接上这个我' }],
    complete: async () => '{"match":1}',
  })
  assert.equal(r.ok, true)
  assert.equal(r.isNew, false)
  assert.equal(r.bucketId, 'con')
})

await testAsync('没命中：开新桶', async () => {
  const r = await assignBucket({
    text: '让动机库真的往上长',
    reps: [{ id: 'use', text: '让动机库真能用起来' }],
    complete: async () => '{"match":0}',
  })
  assert.equal(r.isNew, true)
  assert.equal(r.bucketId, null)
})

await testAsync('模型抛错不崩，也不硬塞', async () => {
  const r = await assignBucket({
    text: 'x', reps: [{ id: 'a', text: 'y' }],
    complete: async () => { throw new Error('boom') },
  })
  assert.equal(r.ok, false)
  assert.ok(String(r.reason).startsWith('bucket-throw'))
})

test('桶增长统计', () => {
  const s = bucketStats(1000, 50)
  assert.equal(s.avgSize, 20)
  assert.equal(s.ratio, 0.05)
  assert.equal(bucketStats(0, 0).avgSize, 0)
})

console.log('\n通过 ' + pass + ' 项')
