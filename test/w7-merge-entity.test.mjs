// 抽取后归并（W7 计划第 6 条）：work 候选按实体键合并，保留最长 quote，不改 fp。
import { mergeByEntity } from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}
const c = (o = {}) => ({
  material: 'work', subject: 'src/modules/gate.js', predicate: 'decision', value: '先跑门禁', polarity: '+',
  quote: '短句', fp: 'fp1', frag_id: 'f1', ...o,
})

// 同一文件两种写法 -> 一条；保留最长 quote；merged_from 记下另一条 fp；fp 不变
const m1 = mergeByEntity([
  c({ quote: '短句' }),
  c({ subject: './src/modules/gate.js', quote: '更长的原话，先跑全量门禁再汇报。', fp: 'fp2', frag_id: 'f2' }),
])
check('同文件两种写法并成一条', m1.length === 1, m1)
check('保留最长 quote', m1[0] && m1[0].quote === '更长的原话，先跑全量门禁再汇报。', m1[0])
check('merged_from 记另一条 fp', m1[0] && (m1[0].merged_from || []).includes('fp2'), m1[0])
check('fp 不改', m1[0] && m1[0].fp === 'fp1', m1[0])

// 非 work 不并
const m2 = mergeByEntity([c({ material: 'life' }), c({ material: 'life', subject: './src/modules/gate.js' })])
check('非 work 不并', m2.length === 2, m2.length)

// 值不同不并
const m3 = mergeByEntity([c({ value: '先跑门禁' }), c({ value: '先写文档' })])
check('值不同不并', m3.length === 2, m3.length)

// 极性不同不并（必须 X / 不许 X）
const m4 = mergeByEntity([c({ polarity: '+' }), c({ polarity: '-' })])
check('极性不同不并', m4.length === 2, m4.length)

// 判不出实体键的不并
const m5 = mergeByEntity([c({ subject: '那个东西' }), c({ subject: '那个东西' })])
check('无实体键不并', m5.length === 2, m5.length)

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
