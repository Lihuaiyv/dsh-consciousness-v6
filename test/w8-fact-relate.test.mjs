// W8-2 回归：六路关系（slotSig 前置）、applied 四条件。
// 运行：node test/w8-fact-relate.test.mjs
import {
  relateFacts, appliedShouldBe, bigramJaccard, intervalOverlap, MULTIVALUE,
} from '../src/modules/pair_judge.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const F = (o) => ({ subject_key: '我', predicate: 'time_rule', ...o })

// 1. 8 点起 vs 9 点起：签名不同、区间不可知 -> 取代（不是重复！）
check('8点 vs 9点 -> supersede', relateFacts(F({ value: '8点起' }), F({ value: '9点起' })).relation === 'supersede',
  relateFacts(F({ value: '8点起' }), F({ value: '9点起' })))

// 2. 同签名、同区间 -> 重复
{
  const a = F({ value: '每天八点起', valid_from: '2026-12-01', valid_to: '2026-12-31' })
  const b = F({ value: '每天8点起', valid_from: '2026-12-05', valid_to: '2026-12-20' })
  check('same sig + overlap -> duplicate', relateFacts(a, b).relation === 'duplicate', relateFacts(a, b))
}

// 3. 取值不同、区间相交 -> 矛盾
{
  const a = F({ predicate: 'identity', value: '我在上海', valid_from: '2026-12-01', valid_to: '2026-12-10' })
  const b = F({ predicate: 'identity', value: '我在北京', valid_from: '2026-12-05', valid_to: '2026-12-15' })
  check('different value + overlap -> conflict', relateFacts(a, b).relation === 'conflict', relateFacts(a, b))
}

// 4. 多值谓词、区间相交 -> 并存
{
  const a = { subject_key: '我', predicate: 'preference', value: '喜欢猫', valid_from: '2026-12-01' }
  const b = { subject_key: '我', predicate: 'preference', value: '喜欢狗', valid_from: '2026-12-02' }
  check('multivalue + overlap -> coexist', relateFacts(a, b).relation === 'coexist', relateFacts(a, b))
  check('preference is multivalue', MULTIVALUE.includes('preference'))
}

// 5. 包含关系 -> 细化
check('substring -> refine', relateFacts(F({ value: '喜欢猫' }), F({ value: '很喜欢猫咪' })).relation === 'refine',
  relateFacts(F({ value: '喜欢猫' }), F({ value: '很喜欢猫咪' })))

// 6. 主语/谓词不同 -> 无关
check('different subject -> unrelated', relateFacts(F({ subject_key: '他', value: '8点起' }), F({ value: '9点起' })).relation === 'unrelated')

// 7. 区间判定与相似度
check('overlap true', intervalOverlap('2026-12-01', '2026-12-10', '2026-12-09', '2026-12-20') === true)
check('overlap false', intervalOverlap('2026-12-01', '2026-12-05', '2026-12-06', null) === false)
check('overlap unknown (no from)', intervalOverlap(null, null, '2026-12-06', null) === false)
check('jaccard identical = 1', bigramJaccard('喜欢猫', '喜欢猫') === 1)

// 8. applied 四条件
check('applied all four -> 1', appliedShouldBe({ mode: 'on', verdict: 'supersede', invalidated: 1, supersededBy: 'mem_new' }) === true)
check('applied no invalidate -> 0', appliedShouldBe({ mode: 'on', verdict: 'supersede', invalidated: 0, supersededBy: 'mem_new' }) === false)
check('applied shadow mode -> 0', appliedShouldBe({ mode: 'shadow', verdict: 'supersede', invalidated: 1, supersededBy: 'mem_new' }) === false)
check('applied supplement -> 0', appliedShouldBe({ mode: 'on', verdict: 'supplement', invalidated: 1, supersededBy: 'mem_new' }) === false)
check('applied no superseded_by -> 0', appliedShouldBe({ mode: 'on', verdict: 'supersede', invalidated: 1, supersededBy: null }) === false)

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
