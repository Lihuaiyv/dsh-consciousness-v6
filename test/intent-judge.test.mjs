/**
 * 上推判官（2026-11-29 第三版：逐格判）：纯函数 + 假模型，不碰真库、不调真模型。
 * 门禁按 PASS/FAIL 行计数。
 */
import { buildPairPrompt, parseLayer, foldLayers, judgeClimb } from '../src/modules/intent_judge.js'

let pass = 0
let fail = 0
const assert = (cond, msg) => {
  if (cond) { pass++; console.log('PASS ' + msg) } else { fail++; console.log('FAIL ' + msg) }
}

const lower = { text: '让判官看得出哪层在写做法' }
const upper = { text: '把判官提示词写严一点' }

const p = buildPairPrompt(lower, upper)
assert(p.system.includes(lower.text) && p.system.includes(upper.text), '提示词里只有相邻两句话')
assert(p.system.includes('flat') && p.system.includes('means') && p.system.includes('advance'), '三样判据都写进提示词')
assert(!p.system.includes('自答'), '不把作者的自答交给判官（免得它顺着抄）')

const one = parseLayer('{"verdict":"flat","why":"换了个说法","kind":"means","advance":"no"}')
assert(one.ok && one.layer.verdict === 'flat' && one.layer.kind === 'means' && one.layer.advance === 'no', '一格解析：三样都在')
assert(parseLayer('{"verdict":"upgrade"}').layer.kind === 'unclear', '缺 kind 记说不清，不猜')
assert(parseLayer('{"overlap":"unknown","key":"","name":"","definition":""}').reason === 'judge-fallback-model', '兜底模型的固定占位不能冒充判决')
assert(parseLayer('不是 JSON').reason === 'judge-no-json', '没有 JSON 就作废')
assert(parseLayer('{"why":"没 verdict"}').reason === 'judge-no-verdict', '没有 verdict 也作废')

const folded = foldLayers([
  { verdict: 'upgrade', why: 'a', kind: 'end', advance: 'yes' },
  { verdict: 'flat', why: 'b', kind: 'means', advance: 'no' },
])
assert(folded.flat[0] === 2 && folded.means[0] === 2 && folded.stagnant[0] === 2, '三样各自汇总到格号')

// 逐格调用：两层 → 一次；三层 → 两次
let calls = 0
const fake2 = async () => { calls++; return '{"verdict":"flat","why":"换词","kind":"means","advance":"no"}' }
const r2 = await judgeClimb({ complete: fake2, path: [lower, upper] })
assert(calls === 1 && r2.ok && r2.flat[0] === 1, '两层只判一次')

calls = 0
const three = [{ text: '第一层写实' }, { text: '第二层写实' }, { text: '第三层写实' }]
const r3 = await judgeClimb({ complete: fake2, path: three })
assert(calls === 2 && r3.ok && r3.layers.length === 2, '三层判两次，出两格')

const bad = async () => '不是 JSON'
const rb = await judgeClimb({ complete: bad, path: three })
assert(!rb.ok && rb.reason.includes('judge-no-json'), '有一格判不出来就整笔失败，不猜')

const short = await judgeClimb({ complete: fake2, path: [lower] })
assert(!short.ok && short.reason === 'judge-not-enough-layers', '只有一层不判')

console.log('\n通过 ' + pass + ' / ' + (pass + fail))
if (fail) process.exitCode = 1
