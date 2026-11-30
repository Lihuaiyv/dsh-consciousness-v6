// 逐层停（2026-11-30）：一处不合格就停，后面不再白判
import assert from 'node:assert/strict'
import { judgeCausal } from '../src/modules/intent_causal_judge.js'

const ok = (bridge) => JSON.stringify({ rel: 'yes', bridge: bridge || '两件事之间有机制', why: '接得住' })
const bad = JSON.stringify({ rel: 'no', bridge: '', why: '两句是同一件事' })

function scripted(list) {
  let i = 0
  return async () => {
    const v = list[Math.min(i, list.length - 1)]
    i++
    return v
  }
}

let pass = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

const chain5 = ['第一层', '第二层', '第三层', '第四层', '第五层']

await test('不传 stopAtFirst：还是整条判满（老行为）', async () => {
  const r = await judgeCausal({ complete: scripted([ok(), ok(), ok(), ok()]), path: chain5 })
  assert.equal(r.ok, true)
  assert.equal(r.layers.length, 4)
  assert.equal(r.stoppedAt, null)
  assert.deepEqual(r.broken, [])
})

await test('第一跳就断：只判一跳，stopAtFirst 报第 1 层', async () => {
  const r = await judgeCausal({ complete: scripted([bad]), path: chain5, stopAtFirst: true })
  assert.equal(r.ok, true)
  assert.equal(r.layers.length, 1, '不该判后面的跳')
  assert.equal(r.stoppedAt, 1)
  assert.deepEqual(r.broken, [1])
})

await test('第二跳断：判两跳就停，后面不再判', async () => {
  const r = await judgeCausal({ complete: scripted([ok(), bad]), path: chain5, stopAtFirst: true })
  assert.equal(r.layers.length, 2)
  assert.equal(r.stoppedAt, 2)
  assert.deepEqual(r.broken, [2])
})

await test('全过：判满，stoppedAt 为空', async () => {
  const r = await judgeCausal({ complete: scripted([ok(), ok(), ok(), ok()]), path: chain5, stopAtFirst: true })
  assert.equal(r.layers.length, 4)
  assert.equal(r.stoppedAt, null)
})

await test('停在哪层，回执里的 why 说得清', async () => {
  const r = await judgeCausal({ complete: scripted([bad]), path: chain5, stopAtFirst: true })
  assert.equal(r.stoppedAt, 1)
  assert.ok(String(r.layers[0].why).includes('同一件事'))
})

console.log('\n通过 ' + pass + ' 项')
