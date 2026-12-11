// 自标事实 mark_fact（2026-12-11）：影子期只落 flags；04:00 日界；key 带 aid；
// text 必须能在 quote 里逐字找到；preference/project ≤20；写时查重；≤2/天。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now, localDay, localDayAt } from '../src/db.js'
import { createActionTools } from '../src/modules/actions/index.js'
import { PLAN_EXEMPT } from '../src/modules/motivation.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

// 日界：00:00–03:59 算前一天，04:00 起算当天
check('日界 04:00：00:30 算前一天', localDayAt(new Date('2026-12-11T00:30:00'), 4) === '2026-12-10')
check('日界 04:00：03:59 算前一天', localDayAt(new Date('2026-12-11T03:59:00'), 4) === '2026-12-10')
check('日界 04:00：04:00 算当天', localDayAt(new Date('2026-12-11T04:00:00'), 4) === '2026-12-11')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-selfmark-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_selfmark'
const aid2 = 'agt_selfmark2'
const aid3 = 'agt_selfmark3'
const aid4 = 'agt_selfmark4'
for (const [id, name] of [[aid, 'S'], [aid2, 'S2'], [aid3, 'S3'], [aid4, 'S4']]) {
  db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)').run(id, name, 'daily', 'active', now())
}
const sid = 'sess_selfmark'
const sid2 = 'sess_selfmark2'
const sid3 = 'sess_selfmark3'
const sid4 = 'sess_selfmark4'
const day = localDayAt(new Date(), 4)
db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('frag_sm', aid, sid, 'turn_sm', 1, 'user', '记住我不吃辣。以后别放香菜。', now(), day)
const LONG_TEXT = '一二三四五六七八九十一二三四五六七八九十一'
const LONG_QUOTE = '记住：' + LONG_TEXT + '。'
db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('frag_sm2', aid2, sid2, 'turn_sm2', 1, 'user', LONG_QUOTE, now(), day)
db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('frag_sm3', aid3, sid3, 'turn_sm3', 1, 'user', '别催我睡觉。不要催我睡觉。遇到熊先是害怕，然后才能思考解决方法。', now(), day)
db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('frag_sm4', aid4, sid4, 'turn_sm4', 1, 'user', '不要催我睡觉。', now(), day)

const tools = createActionTools({
  getDb: () => db,
  getAgentId: () => aid,
  getAgentIdForSession: (sidIn) => sidIn === sid2 ? aid2 : (sidIn === sid3 ? aid3 : (sidIn === sid4 ? aid4 : aid)),
})
const tool = tools.find((t) => t.name === 'mark_fact')
const exec = { agent: { id: sid } }
const exec2 = { agent: { id: sid2 } }
const exec3 = { agent: { id: sid3 } }
const exec4 = { agent: { id: sid4 } }
const flags = () => db.prepare("SELECT COUNT(1) n FROM flags WHERE key LIKE 'memory.fact.selfmark.%'").get().n

check('有 mark_fact 这个工具', !!tool)
check('mark_fact 在计划豁免里（入料不用先交计划）', PLAN_EXEMPT.has('mark_fact'))
check('参数有 text / quote / kind / subject', !!(tool && tool.parameters && tool.parameters.properties && tool.parameters.properties.text && tool.parameters.properties.quote && tool.parameters.properties.kind && tool.parameters.properties.subject))

const r1 = await tool.execute({ text: '我不吃辣', quote: '记住我不吃辣。', kind: 'preference' }, exec)
check('第一条能记，影子计数 1/2', r1.ok === true && r1.today === 1 && r1.cap === 2, r1)
check('只写 flags，fact_struct 仍是 0 行', flags() === 1 && db.prepare('SELECT COUNT(1) n FROM fact_struct').get().n === 0)
const key1 = db.prepare("SELECT key FROM flags WHERE key LIKE 'memory.fact.selfmark.%' LIMIT 1").get().key
const stored = JSON.parse(db.prepare("SELECT value FROM flags WHERE key=? LIMIT 1").get(key1).value)
check('subject 默认「主人」，kind 落进 flags，key 带 aid', stored.subject === '主人' && stored.kind === 'preference' && stored.text === '我不吃辣' && key1 === 'memory.fact.selfmark.' + aid + '.' + day + '.1', { key1, stored })

const badQuote = await tool.execute({ text: '我不吃辣', quote: '我不吃香菜', kind: 'preference' }, exec)
check('quote 不在原话里 -> 拒', badQuote.ok === false && /quote/.test(String(badQuote.skipped)), badQuote)

const badKind = await tool.execute({ text: '我不吃辣', quote: '记住我不吃辣。', kind: 'nope' }, exec)
check('kind 不在枚举 -> 拒', badKind.ok === false && /kind/.test(String(badKind.skipped)), badKind)

const badText = await tool.execute({ text: '不吃香菜', quote: '记住我不吃辣。', kind: 'preference' }, exec)
check('text 不在 quote 里 -> 拒', badText.ok === false && /text/.test(String(badText.skipped)), badText)

const r2 = await tool.execute({ text: '别放香菜', quote: '以后别放香菜。', kind: 'boundary', subject: '主人' }, exec)
const dup = await tool.execute({ text: '我不吃辣', quote: '记住我不吃辣。', kind: 'preference' }, exec)
const r3 = await tool.execute({ text: '记住我不吃辣。', quote: '记住我不吃辣。', kind: 'preference' }, exec)
check('第 2 条还能记，重复的拒，第 3 条被日上限拒', r2.ok === true && dup.ok === false && /记过/.test(String(dup.skipped)) && r3.ok === false && /上限/.test(String(r3.skipped)), { r2, dup, r3 })

// kind 限长：preference 21 字拒，boundary 21 字过（第二个意识体，配额独立）
const tooLong = await tool.execute({ text: LONG_TEXT, quote: LONG_QUOTE, kind: 'preference' }, exec2)
check('preference 超过 20 字 -> 拒', tooLong.ok === false && /太长/.test(String(tooLong.skipped)), tooLong)
const okBoundary = await tool.execute({ text: LONG_TEXT, quote: LONG_QUOTE, kind: 'boundary' }, exec2)
check('boundary 21 字能过（另一实例配额独立）', okBoundary.ok === true && okBoundary.today === 1, okBoundary)

// G17 同义规则：别/不要 算同一条（同一天）
const syn1 = await tool.execute({ text: '别催我睡觉', quote: '别催我睡觉。', kind: 'boundary' }, exec3)
const syn2 = await tool.execute({ text: '不要催我睡觉', quote: '不要催我睡觉。', kind: 'boundary' }, exec3)
check('同义规则：先说「别催我睡觉」能记，再说「不要催我睡觉」被拒', syn1.ok === true && syn2.ok === false && /记过/.test(String(syn2.skipped)), { syn1, syn2 })

// G18 world 类
const world = await tool.execute({ text: '遇到熊先是害怕', quote: '遇到熊先是害怕，然后才能思考解决方法。', kind: 'world' }, exec3)
check('world 类能记（predicate 落 world）', world.ok === true && world.today === 2, world)

// G19 跨天去重：昨天记过同一条规则，今天换一种写法也拒
db.prepare('INSERT INTO flags(key,value) VALUES(?,?)').run('memory.fact.selfmark.' + aid4 + '.2026-12-01.1', JSON.stringify({ text: '别催我睡觉', quote: '别催我睡觉。', kind: 'boundary', subject: '主人', day: '2026-12-01', turn_id: 't_old' }))
const crossDay = await tool.execute({ text: '不要催我睡觉', quote: '不要催我睡觉。', kind: 'boundary' }, exec4)
check('跨天同义也拒（最近已经记过）', crossDay.ok === false && /最近/.test(String(crossDay.skipped)), crossDay)

db.prepare("INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)")
  .run(aid, 'memory.facts.selfmark', JSON.stringify('off'), now())
const off = await tool.execute({ text: '我不吃辣', quote: '记住我不吃辣。', kind: 'preference' }, exec)
check('开关 off -> 拒', off.ok === false && /关着/.test(String(off.skipped)), off)

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
