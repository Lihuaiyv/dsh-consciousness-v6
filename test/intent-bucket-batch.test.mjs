// 批量判桶（2026-11-30）：一条链一次问完
import assert from 'node:assert/strict'
import { buildBatchBucketPrompt, parseBatchBucket, assignBucketsBatch } from '../src/modules/intent_bucket.js'

const reps = [
  { id: 'int_a', text: '碎片库干净', hits: 9 },
  { id: 'int_b', text: '不用每次从头摸索', hits: 5 },
]

let pass = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

await test('提示词里有新句子和代表编号', () => {
  const p = buildBatchBucketPrompt(['甲句', '乙句'], reps)
  assert.ok(p.text.includes('1. 甲句') && p.text.includes('2. 乙句'))
  assert.ok(p.text.includes('1. 碎片库干净') && p.text.includes('2. 不用每次从头摸索'))
  assert.ok(p.system.includes('"matches":[2,0,1]'))
})

await test('解析：长度对齐，越界和缺项归 0', () => {
  const r = parseBatchBucket('{"matches":[2,0,9]}', 3, 2)
  assert.deepEqual(r, [2, 0, 0])
  assert.deepEqual(parseBatchBucket('{"matches":[1]}', 3, 2), [1, 0, 0])
  assert.equal(parseBatchBucket('乱说', 2, 2), null)
  assert.equal(parseBatchBucket('{"nope":1}', 2, 2), null)
})

await test('整条链一次调用：一句落桶、一句开新桶', async () => {
  let calls = 0
  const complete = async () => { calls++; return '{"matches":[1,0]}' }
  const r = await assignBucketsBatch({ texts: ['碎片库干净了', '今天把日志全清了'], reps, complete })
  assert.equal(calls, 1, '一条链只该调用一次')
  assert.equal(r.ok, true)
  assert.equal(r.matches[0].bucketId, 'int_a')
  assert.equal(r.matches[0].isNew, false)
  assert.equal(r.matches[1].bucketId, null)
  assert.equal(r.matches[1].isNew, true)
})

await test('没有代表：每句都开新桶，不调模型', async () => {
  let calls = 0
  const complete = async () => { calls++; return '{}' }
  const r = await assignBucketsBatch({ texts: ['甲', '乙'], reps: [], complete })
  assert.equal(calls, 0)
  assert.equal(r.ok, true)
  assert.ok(r.matches.every((m) => m.isNew))
})

await test('模型答不出 JSON：整笔失败，不瞎猜', async () => {
  const r = await assignBucketsBatch({ texts: ['甲'], reps, complete: async () => '我判断是第一个' })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'bucket-no-json')
})

await test('模型抛错：失败但不吞', async () => {
  const r = await assignBucketsBatch({ texts: ['甲'], reps, complete: async () => { throw new Error('boom') } })
  assert.equal(r.ok, false)
  assert.ok(String(r.reason).startsWith('bucket-throw'))
})

console.log('\n通过 ' + pass + ' 项')
