// P1-4 回归：自动改状态白名单（只认 supersede/refine；conflict 永不自动）。
// 运行：node test/w8-fact-auto.test.mjs
import { autoVerdicts, appliedShouldBe } from '../src/modules/pair_judge.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

check('default -> supersede', JSON.stringify(autoVerdicts(undefined)) === '["supersede"]', autoVerdicts(undefined))
check('parse list', JSON.stringify(autoVerdicts('supersede, refine')) === '["supersede","refine"]', autoVerdicts('supersede, refine'))
check('conflict filtered out', !autoVerdicts('supersede, conflict').includes('conflict'), autoVerdicts('supersede, conflict'))
check('unknown -> default', JSON.stringify(autoVerdicts('duplicate,coexist')) === '["supersede"]', autoVerdicts('duplicate,coexist'))

// applied：refine 现在也允许（白名单决定），supplement/duplicate 仍不许
check('applied refine allowed', appliedShouldBe({ mode: 'on', verdict: 'refine', invalidated: 1, supersededBy: 'm2' }) === true)
check('applied supplement still 0', appliedShouldBe({ mode: 'on', verdict: 'supplement', invalidated: 1, supersededBy: 'm2' }) === false)
check('applied conflict never auto', appliedShouldBe({ mode: 'on', verdict: 'conflict', invalidated: 1, supersededBy: 'm2' }) === false)

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
