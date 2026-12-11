// 显式入口 20 句 fixture：10 真宣告（该收）+ 10 任务口令（该拒）。
// 运行：node scripts/facts-explicit-fixture.mjs
import { matchExplicit } from '../src/modules/fact_explicit.js'

const POS = [
  '以后都八点起。',
  '记住我不吃辣。',
  '以后别在深夜给我发消息。',
  '不许再删备份。',
  '必须用中文回我。',
  '以后所有文档都放 docs 下面。',
  '记住：周五不谈工作。',
  '以后别催我睡觉。',
  '只能先问我再动数据库。',
  '再也不要用表格回复。',
]
const NEG = [
  '记住明天交报告。',
  '记一下跑门禁。',
  '别忘了写文档。',
  '记住帮我查一下那条记录。',
  '以后都八点起吗？',
  '你今天有点累。',
  '帮我看看这段代码。',
  '这次先这样吧。',
  '   ',
  '明天记得发邮件。',
]

let tp = 0
let fn = 0
let fp = 0
let tn = 0
for (const s of POS) {
  const r = matchExplicit(s)
  if (r.ok) tp++
  else { fn++; console.log('MISS', JSON.stringify(s), r.reason) }
}
for (const s of NEG) {
  const r = matchExplicit(s)
  if (!r.ok) tn++
  else { fp++; console.log('FALSE_ACCEPT', JSON.stringify(s), r.quote) }
}
const recall = POS.length ? +(tp / POS.length).toFixed(2) : 0
const falseRate = NEG.length ? +(fp / NEG.length).toFixed(2) : 0
const pass = recall >= 0.9 && falseRate <= 0.1
console.log(JSON.stringify({ pos: POS.length, neg: NEG.length, tp, fn, fp, tn, recall, falseRate, pass }))
process.exit(pass ? 0 : 1)
