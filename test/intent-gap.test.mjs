// 「中间那件新事」判据（2026-11-30）
import assert from 'node:assert/strict'
import { buildGapPrompt, parseGap, midLooksLikeRestate, judgeMidEvent } from '../src/modules/intent_gap.js'

let pass = 0
function test(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}
async function testAsync(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

test('提示词把两句都放进去，并要求「不是复述」', () => {
  const p = buildGapPrompt('写交接文档', '让下一个我能接上这个我')
  assert.ok(p.text.includes('写交接文档'))
  assert.ok(p.text.includes('让下一个我能接上这个我'))
  assert.ok(p.system.includes('不能是对下面那句的复述'))
  assert.ok(p.system.includes('回 null'))
})

test('解析：写了中间事', () => {
  const g = parseGap('{"mid":"下一个我翻开文档看见昨天写到哪","new":true}')
  assert.equal(g.ok, true)
  assert.equal(g.isNew, true)
  assert.ok(g.mid.includes('翻开文档'))
})

test('解析：写不出（null）', () => {
  const g = parseGap('{"mid":null,"new":false}')
  assert.equal(g.ok, true)
  assert.equal(g.isNew, false)
})

test('解析：不是 JSON 当写不出', () => {
  const g = parseGap('我不知道')
  assert.equal(g.ok, false)
  assert.equal(g.isNew, false)
})

test('复述检测：跟原句一模一样算复述', () => {
  assert.equal(midLooksLikeRestate('写交接文档', '写交接文档', '根'), true)
  assert.equal(midLooksLikeRestate('根', '写交接文档', '根'), true)
})

test('复述检测：太短的空话不算一件事', () => {
  assert.equal(midLooksLikeRestate('完成了', 'a', 'b'), true)
  assert.equal(midLooksLikeRestate('好了', 'a', 'b'), true)
})

test('复述检测：正常的一件事不算复述', () => {
  assert.equal(midLooksLikeRestate('下一个我翻开文档看见昨天写到哪', '写交接文档', '让下一个我能接上这个我'), false)
})

await testAsync('链太短不判', async () => {
  const r = await judgeMidEvent({ path: ['只有一句'], complete: async () => '{}' })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'too-short')
})

await testAsync('能写出中间事：不算跳步', async () => {
  const r = await judgeMidEvent({
    path: ['写交接文档', '让下一个我能接上这个我'],
    complete: async () => '{"mid":"下一个我翻开文档看见昨天写到哪","new":true}',
  })
  assert.equal(r.ok, true)
  assert.deepEqual(r.jumps, [])
  assert.equal(r.hops[0].jump, false)
})

await testAsync('写不出中间事：判跳步', async () => {
  const r = await judgeMidEvent({
    path: ['写交接文档', '让下一个我能接上这个我'],
    complete: async () => '{"mid":null,"new":false}',
  })
  assert.deepEqual(r.jumps, [1])
})

await testAsync('中间事只是复述：也判跳步', async () => {
  const r = await judgeMidEvent({
    path: ['写交接文档', '让下一个我能接上这个我'],
    complete: async () => '{"mid":"写交接文档","new":true}',
  })
  assert.deepEqual(r.jumps, [1])
})

await testAsync('模型抛错不崩，也不误判成跳步', async () => {
  const r = await judgeMidEvent({
    path: ['a句', 'b句'],
    complete: async () => { throw new Error('boom') },
  })
  assert.equal(r.ok, true)
  assert.equal(r.hops[0].error != null, true)
  assert.deepEqual(r.jumps, [])
})

console.log('\n通过 ' + pass + ' 项')
