// W8-5 回归：忘口级联（全藏/部分/无 support）。
// 运行：node test/w8-fact-forget.test.mjs
import { planForget, maskQuotes, MASKED_QUOTE } from '../src/modules/fact_forget.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const supports = [
  { fragment_id: 'f1', quote: '我以后都8点起，' },
  { fragment_id: 'f2', quote: '以后别在十点后叫我。' },
]

check('all hidden -> hide', planForget({ supports, forgotten: new Set(['f1', 'f2']) }).action === 'hide')
check('none hidden -> keep', planForget({ supports, forgotten: new Set() }).action === 'keep')
{
  const r = planForget({ supports, forgotten: new Set(['f1']) })
  check('partial -> mask', r.action === 'mask' && r.masked.includes('f1'), r)
}
check('no support -> leave (不许 HIDE)', planForget({ supports: [], forgotten: new Set(['f1']) }).action === 'leave')

{
  const masked = maskQuotes(supports, new Set(['f1']))
  check('mask hides only forgotten quote', masked[0].quote === MASKED_QUOTE && masked[1].quote === supports[1].quote, masked)
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
