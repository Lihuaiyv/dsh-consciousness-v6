// 显式入口回归（M-3 / L-1）：零模型、quote 逐字、任务口令拒。
// 运行：node test/w7-fact-explicit.test.mjs
import { matchExplicit } from '../src/modules/fact_explicit.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

// 该收（真宣告 / 规则）
check('以后都八点起 -> ok', matchExplicit('以后都八点起。').ok === true)
check('记住我不吃辣 -> ok', matchExplicit('记住我不吃辣。').ok === true)
check('以后别在深夜发消息 -> ok', matchExplicit('以后别在深夜发消息。').ok === true)
check('不许再删备份 -> ok', matchExplicit('不许再删备份。').ok === true)
check('必须用中文回 -> ok', matchExplicit('必须用中文回。').ok === true)
check('quote 逐字取自原句', matchExplicit('好的，记住我不吃辣。').quote === '记住我不吃辣。')
check('via=explicit / kind_hint=boundary', (() => { const r = matchExplicit('以后都八点起。'); return r.via === 'explicit' && r.kind_hint === 'boundary' })())

// 该拒（任务口令 / 问句 / 无显式动词 / 空）
// 2026-12-11 收紧后所有拒收统一返回 reason='no-sentence-verb'（不再分 task_directive/question），
// 这里只锁「必须拒」这个行为，不锁内部原因字符串。
check('记住明天交报告 -> 拒', matchExplicit('记住明天交报告。').ok === false)
check('记一下跑门禁 -> 拒', matchExplicit('记一下跑门禁。').ok === false)
check('别忘了写文档 -> 拒', matchExplicit('别忘了写文档。').ok === false)
check('问句 -> 拒', matchExplicit('以后都八点起吗？').ok === false)
check('无显式动词 -> 拒', matchExplicit('我今天有点累。').ok === false)
// 2026-12-11 v3：整条消息不是一句就拒（真库 40 条命中里 27 条是长消息里的讨论/任务/文档原文）
check('整条消息两句 -> 拒', matchExplicit('记住我不吃辣。以后别放香菜。').ok === false)
check('空 -> empty', matchExplicit('   ').reason === 'empty')

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
