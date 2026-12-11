// 工程实体键（G-1）回归：确定性归一，同一文件两种写法同 key。
import { codeEntityKey } from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

check('file: prefix', codeEntityKey('file:src/modules/gate.js').entity_key === 'file:src/modules/gate.js')
check('两种文件写法同 key', codeEntityKey('./src/modules/gate.js').entity_key === codeEntityKey('src/modules/gate.js').entity_key)
check('反斜杠归到同 key', codeEntityKey('src\\modules\\gate.js').entity_key === 'file:src/modules/gate.js')
check('引号被剥掉', codeEntityKey('"src/modules/gate.js"').entity_key === 'file:src/modules/gate.js')
check('table 名', codeEntityKey('memory_support').entity_key === 'table:memory_support')
check('显式 fn 前缀', codeEntityKey('fn:putFactStruct').entity_key === 'fn:putFactStruct')
check('无法判定 -> 空', (() => { const k = codeEntityKey('那个东西'); return k.entity_type === '' && k.entity_key === '' })())

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
