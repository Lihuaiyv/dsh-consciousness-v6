/**
 * 因果促成影子判官（2026-11-29）用例。
 * 只测纯函数和「按注入的模型答复走」的逻辑，不连模型、不碰真库。
 */
import { buildCausalPrompt, parseCausal, bridgeIsRestate, judgeCausal, buildBridgeCheckPrompt, parseBridgeCheck, buildLandingPrompt, parseLanding, judgeLanding } from '../src/modules/intent_causal_judge.js'

let pass = 0
let fail = 0
const assert = (cond, msg) => {
  if (cond) { pass++; console.log('PASS ' + msg) } else { fail++; console.log('FAIL ' + msg) }
}

// ---- 提示词 ----
const p = buildCausalPrompt('背完这一章题', '期末考能过')
assert(p.system.includes('背完这一章题') && p.system.includes('期末考能过'), '提示词里两句都在')
assert(p.system.includes('中间那一步'), '提示词要求交出中间那一步')

// ---- 解析 ----
const ok1 = parseCausal('{"rel":"yes","bridge":"掌握知识","why":"背了就会"}')
assert(ok1.ok && ok1.layer.rel === 'yes' && ok1.layer.bridge === '掌握知识', '解析 yes + bridge')
const bad = parseCausal('{\n"overlap": 1\n}')
assert(!bad.ok && bad.reason === 'judge-fallback-model', 'fallback 模型的答复不收')
const j1 = parseCausal('说的是没问题')
assert(!j1.ok && j1.reason === 'judge-no-json', '没有 JSON 就失败')

// ---- 桥的照抄检查 ----
assert(bridgeIsRestate('把锚点的父边删掉', '把锚点的父边删掉', '动机树不再把终极当成中间层') === true,
  '桥把原句照抄一遍 = 复述')
assert(bridgeIsRestate('删掉父边减少层级', '把锚点的父边删掉', '动机树不再把终极当成中间层') === false,
  '换词拼凑的桥不机械判死，交给判官自己守')
assert(bridgeIsRestate('掌握知识', '背完这一章题', '期末考能过') === false,
  '真中间机制不算复述')
assert(bridgeIsRestate('', '背完这一章题', '期末考能过') === false,
  '没给桥不算复述（交给 rel 去判）')

// ---- 脚本化假模型 ----
function scripted(list) {
  let n = 0
  return async () => list[Math.min(n++, list.length - 1)]
}

// 平推链：模型说「同一件事换说法」
const flat = await judgeCausal({
  complete: scripted(['{"rel":"no","bridge":"","why":"同一件事换说法"}']),
  path: ['把写数的门讲成短句', '把上推的门也压成短句', '讲完就停，不再展开'],
})
assert(flat.ok && flat.broken.join(',') === '1,2', '平推链两跳都被拦：' + JSON.stringify(flat.broken))

// 生活链：模型说「能接住」，桥也给得出
const life = await judgeCausal({
  complete: scripted([
    '{"rel":"yes","bridge":"掌握知识","why":"背了才可能过"}',
    '{"rel":"yes","bridge":"修完学分","why":"过了才谈毕业"}',
    '{"rel":"yes","bridge":"更多选择机会","why":"毕业才有得挑"}',
  ]),
  path: ['背完这一章题', '期末考能过', '顺利毕业', '找到能自己挑的工作'],
})
assert(life.ok && life.broken.length === 0, '生活链每一跳都接住')

// 桥是照抄：rel 被降成 no
const restate = await judgeCausal({
  complete: scripted(['{"rel":"yes","bridge":"把锚点的父边删掉","why":"少了层级"}']),
  path: ['把锚点的父边删掉', '动机树不再把终极当成中间层'],
})
assert(restate.ok && restate.layers[0].rel === 'no' && restate.layers[0].restate === true,
  'yes 但桥照抄原句 → 降成 no')

// 空层：整笔失败，不许凭空判
const empty = await judgeCausal({
  complete: scripted(['{"rel":"yes","bridge":"x","why":"y"}']),
  path: ['背完这一章题', ''],
})
assert(!empty.ok && empty.reason === 'judge-empty-layer@2', '有一层空文字就整笔失败')

// ---- 第二道门：桥是不是把两句换了个说法 ----
const bp = buildBridgeCheckPrompt('锚点连接结构得以调整', '把锚点的父边删掉', '动机树不再把终极当成中间层')
assert(bp.system.includes('锚点连接结构得以调整'), '桥检查的提示词里有那个桥')
const bpOk = parseBridgeCheck('{"fresh":"no","why":"同义反复"}')
assert(bpOk.ok && bpOk.fresh === 'no', '解析 fresh=no')
assert(!parseBridgeCheck('没有 json').ok, '桥检查没 JSON 就失败')

const withGate = await judgeCausal({
  complete: scripted([
    '{"rel":"yes","bridge":"锚点连接结构得以调整","why":"调整了"}',
    '{"fresh":"no","why":"就是换个说法"}',
  ]),
  path: ['把锚点的父边删掉', '动机树不再把终极当成中间层'],
  bridgeCheck: true,
})
assert(withGate.ok && withGate.layers[0].rel === 'yes' && withGate.layers[0].weak === true,
  '桥偏弱只记不判死（2026-11-29 改：单跳偏弱不再降成 no）')

const withoutGate = await judgeCausal({
  complete: scripted(['{"rel":"yes","bridge":"锚点连接结构得以调整","why":"调整了"}']),
  path: ['把锚点的父边删掉', '动机树不再把终极当成中间层'],
  bridgeCheck: false,
})
assert(withoutGate.ok && withoutGate.layers[0].rel === 'yes', '不开第二道门时还是 yes（对照）')

const unclearFresh = await judgeCausal({
  complete: scripted([
    '{"rel":"yes","bridge":"掌握了这一章的重点","why":"掌握了才做得出"}',
    '{"fresh":"unclear","why":"说不清"}',
  ]),
  path: ['背熟这一章的重点', '期末卷子上的题都做得出来'],
  bridgeCheck: true,
})
assert(unclearFresh.ok && unclearFresh.layers[0].rel === 'yes', '桥判 unclear 不降（宁可放过，别乱杀）')

const sceneP = buildCausalPrompt('把锚点改回来', '树不歪', '这是动机树，锚点是根节点')
assert(sceneP.system.includes('场景：') && sceneP.system.includes('锚点是根节点'), '场景会进提示词')

// ---- 落点：指标还是日子 ----
const lp = buildLandingPrompt('完成更多任务')
assert(lp.system.includes('完成更多任务'), '落点提示词里有那句')
const lpOk = parseLanding('{"landing":"life","why":"个人状态"}')
assert(lpOk.ok && lpOk.landing === 'life', '解析 landing=life')
assert(!parseLanding('没有 json').ok, '落点没 JSON 就失败')
const landEmpty = await judgeLanding({ complete: scripted(['{"landing":"life"}']), top: '' })
assert(!landEmpty.ok && landEmpty.reason === 'landing-empty', '空句子不判')
const landMetric = await judgeLanding({ complete: scripted(['{"landing":"metric","why":"指标"}']), top: '完成更多任务' })
assert(landMetric.ok && landMetric.landing === 'metric', '指标句判 metric')

console.log('\n通过 ' + pass + ' / ' + (pass + fail))
if (fail) process.exitCode = 1
