/**
 * 判官第四道判据：跳步（gap）。
 * 为什么单独一个文件：原判官用例那份是旧编码，别混着改；这里只盯「跳太大要打回」。
 */
import { buildPairPrompt, parseLayer, foldLayers, judgeClimb, judgeBlockHit } from '../src/modules/intent_judge.js'

let pass = 0
let fail = 0
function assert(ok, msg) {
  if (ok) { pass++; return }
  fail++
  console.error('FAIL: ' + msg)
}

// 1) 提示词里得真问跳步，并要它写出缺的那层
const p = buildPairPrompt({ text: '把判官做成三路都能判' }, { text: '能作为我自己继续存在' })
assert(/gap/.test(p.system), '提示词里要问 gap')
assert(/answer/.test(p.system), '判 gap 时要它写出缺的那层')

// 2) 解析：gap=yes 且带 answer
const raw = JSON.stringify({ verdict: 'upgrade', why: '跳太大', kind: 'end', advance: 'yes', gap: 'yes', answer: '让它先能一直跑下去' })
const one = parseLayer(raw)
assert(one.ok && one.layer.gap === 'yes', 'gap=yes 要解析出来')
assert(one.layer.answer === '让它先能一直跑下去', '缺的那层原话要留下')

// 3) 没写 gap 字段的老判决，按 unclear 处理（不冤人）
const oldRaw = JSON.stringify({ verdict: 'upgrade', why: 'x', kind: 'end', advance: 'yes' })
assert(parseLayer(oldRaw).layer.gap === 'unclear', '老判决没 gap 就记 unclear')

// 4) 合成：跳步的要进 gaps，且 missing 带上原话
const folded = foldLayers([
  { verdict: 'upgrade', why: 'a', kind: 'end', advance: 'yes', gap: 'yes', answer: '先能一直跑' },
  { verdict: 'upgrade', why: 'b', kind: 'end', advance: 'yes', gap: 'no', answer: '' },
])
assert(folded.gaps.length === 1 && folded.gaps[0] === 1, '第 1 格跳步要单独汇总')
assert(folded.missing[0] === '先能一直跑', '缺的那层原话要进 missing')

// 5) 逐层的不许误伤：两格都不跳 → gaps 空
const clean = foldLayers([
  { verdict: 'upgrade', why: 'a', kind: 'end', advance: 'yes', gap: 'no', answer: '' },
  { verdict: 'upgrade', why: 'b', kind: 'end', advance: 'yes', gap: 'no', answer: '' },
])
assert(clean.gaps.length === 0, '逐层走的不能判成跳步')

// 6) 真调用一笔：两句话跳太大 → 判出来 gaps=[1]
const jump = async () => JSON.stringify({ verdict: 'upgrade', why: '缺层', kind: 'end', advance: 'yes', gap: 'yes', answer: '先能一直跑下去' })
const r = await judgeClimb({ complete: jump, path: [{ text: '把判官做成三路都能判' }, { text: '能作为我自己继续存在' }] })
assert(r.ok && r.gaps.length === 1 && r.missing.length === 1, 'juod 一笔要出 gaps=[1]')

// 7) 按层拦：点名那层原样再交要命中，改写过的要放过
const blockFlag = { planId: 'p', why: '跳步', layers: [{ i: 2, text: '让判官和同义合并都真的在跑' }, { i: 3, text: '能作为我自己继续存在' }] }
const hit1 = judgeBlockHit(blockFlag, ['先给判官加一道跳步判据', '让判官和同义合并都真的在跑', '能作为我自己继续存在'])
assert(hit1.length === 2, '原样再交要点名两层')
const hit2 = judgeBlockHit(blockFlag, ['先给判官加一道跳步判据', '让判官真的能省着跑', '能作为我自己继续存在'])
assert(hit2.length === 1 && hit2[0].i === 3, '只改了中间那层要只剩第 3 层命中')
const hit3 = judgeBlockHit(blockFlag, ['先给判官加一道跳步判据', '让判官真的能省着跑', '让树长到能自己站住'])
assert(hit3.length === 0, '全都改写了就不该再拦')
assert(judgeBlockHit(null, ['x']).length === 0 && judgeBlockHit({ layers: [] }, ['x']).length === 0, '没有点名就放行')

// 8) 空层不许凭空判：传纯字符串或空文字都要整笔失败
const rEmpty = await judgeClimb({ complete: async () => JSON.stringify({ verdict: 'flat', why: 'x', kind: 'end', advance: 'yes', gap: 'yes', answer: '' }), path: ['', '能作为我自己继续存在'] })
assert(!rEmpty.ok && rEmpty.reason === 'judge-empty-layer@1', '空文字要整笔失败，不许编判决')
const rStr = await judgeClimb({ complete: async () => JSON.stringify({ verdict: 'upgrade', why: 'x', kind: 'end', advance: 'yes', gap: 'no' }), path: ['先给判官加一道跳步判据', '上推与合并都真能用'] })
assert(rStr.ok && rStr.layers.length === 1, '纯字符串的路径也要真判（以前提示词是空的）')
const pStr = buildPairPrompt('先给判官加一道跳步判据', '上推与合并都真能用')
assert(pStr.system.includes('先给判官加一道跳步判据'), '纯字符串也要进提示词')

console.log('\n通过 ' + pass + ' / ' + (pass + fail))
if (fail) process.exitCode = 1
