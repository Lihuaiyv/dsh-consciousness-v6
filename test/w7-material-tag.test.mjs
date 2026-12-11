// 材料分堆纯函数回归（判官 M-1：先算 tag、记 flags，不迁表）
// 运行：node test/w7-material-tag.test.mjs
import { materialTag } from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

check('代码句 -> work', materialTag('把 fact_candidate.js 的函数改一下') === 'work')
check('测试/门禁句 -> work', materialTag('跑一遍全量门禁再说') === 'work')
check('睡前 -> life', materialTag('我两点才睡') === 'life')
check('喜欢 -> life', materialTag('我喜欢吃辣的') === 'life')
check('主人 -> relation', materialTag('主人今天没理我') === 'relation')
check('头疼 -> body', materialTag('我头疼得厉害') === 'body')
check('寒暄 -> other', materialTag('你好呀') === 'other')
check('工程词优先（代码+睡 同时出现）', materialTag('代码跑完再睡') === 'work')

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
