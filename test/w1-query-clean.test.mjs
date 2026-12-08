// W1-2 回归：检索入口清洗——轮尾提醒 / system-reminder / 引用块 / 机器话都不进查询。
// 运行：node test/w1-query-clean.test.mjs
import { cleanQuery } from '../src/modules/query_clean.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

check('纯用户话原样保留', cleanQuery('今天去看了海，风很大') === '今天去看了海，风很大')

const tail = cleanQuery('今晚早点睡\n（轮尾提醒，不是主人说的）你刚才那段话被拦下了')
check('去轮尾提醒', !tail.includes('轮尾提醒') && tail.includes('今晚早点睡'), tail)

const quote = cleanQuery('> 上一句旧话\n我还想再看一眼那天的照片')
check('去引用块', !quote.includes('上一句旧话') && quote.includes('那天的照片'), quote)

const sr = cleanQuery('<system-reminder>内部提醒</system-reminder>\n先做整体模拟')
check('去 system-reminder', !sr.includes('system-reminder') && !sr.includes('内部提醒') && sr.includes('整体模拟'), sr)

const machine = cleanQuery('<goal_round>\n继续做\n[dsh-1] 内部')
check('去机器话行', !machine.includes('goal_round') && !machine.includes('[dsh-1]') && machine.includes('继续做'), machine)

check('空输入给空串', cleanQuery(null) === '' && cleanQuery('') === '')

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
