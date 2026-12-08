// W1-5 回归：网页壳也交付汇流口令（backToSceneLine），不再只有 QQ 分支。
// 运行：node test/w1-confluence-web.test.mjs
import fs from 'node:fs'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')

check('网页分支拼了 backToSceneLine',
  src.includes('const promptText = [base, backToSceneLine(d, sid), eventLine, stateLine].filter(Boolean).join') ||
  src.includes('const promptText = [base, backToSceneLine(d, sid), extra, eventLine, stateLine]'))
check('QQ 分支仍拼它（没被改坏）',
  src.includes('const promptText = [base, backToSceneLine(d, sid), extra, eventLine, stateLine].filter(Boolean).join') ||
  src.includes('const promptText = [base, backToSceneLine(d, sid), eventLine, stateLine]'))

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
