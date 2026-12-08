/**
 * 因果库·读 · S6 追问工具 event_trace（2026-12-07）
 * 验：schema / render / execute 齐 / 问法 / 认人闸（工具里再判一次 + 宿主守卫按工具名拦）/ 没库没边不炸。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createActionTools } from '../src/modules/actions/index.js'
import { makeOwnerGuard, REASON_GUEST } from '../src/modules/owner_gate.js'
import { qqSessionPrefix } from '../src/modules/qq_bridge.js'
import { writeParam } from '../src/kernel.js'
import { makeDb, addEvent, addEdge, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('trace')
const { db } = T
db.prepare('INSERT INTO agents(id,name,created_at) VALUES(?,?,?)').run(AID, '小汐', new Date().toISOString())
const fr = [['user', '主人说的一句话'], ['assistant', '我回的一句话'], ['user', '再说一句'], ['assistant', '再回一句']]
addEvent(db, { id: 'A', title: '定新切法', cues: ['断崖规则'], day: '2026-12-03', frags: fr })
addEvent(db, { id: 'X', title: '调整起名和切分', cues: ['落差切分'], day: '2026-12-04', frags: fr })
addEdge(db, { from: 'A', to: 'X', kind: 'cause', pull: 0.9, confidence: 0.9, evidence: '追问刚定的规则没生效', reason: JSON.stringify({ why: '追问规则', frag: 'raw_X_0' }) })

let gate = { ok: true }
const tools = createActionTools({ getDb: () => db, getAgentId: () => AID, gateSearch: () => gate })
const tool = tools.find((t) => t.name === 'event_trace')
ok('工具存在，并和别的行动工具一样有 description / parameters / output.schema / render / execute', !!tool && tool.description && tool.parameters && tool.output.schema && typeof tool.output.render === 'function' && typeof tool.execute === 'function')
ok('不抢 memory_search 的名字，两个都在', tools.some((t) => t.name === 'memory_search') && tools.filter((t) => t.name === 'event_trace').length === 1)
ok('参数：ask 枚举 5 种问法，query / event_id 都不是必填', JSON.stringify(tool.parameters.properties.ask.enum) === '["why","after","settled","open","all"]' && !(tool.parameters.required || []).length, tool.parameters)

const off = await tool.execute({ query: '说到落差切分', ask: 'why' }, {})
ok('开关关着不读边', off.ok === false && String(off.text || '').includes('event.causal.inject') && !String(off.text || '').includes('定新切法'), off)
db.prepare("INSERT INTO flags(key,value) VALUES('event.causal.inject','on') ON CONFLICT(key) DO UPDATE SET value='on'").run()

const r1 = await tool.execute({ query: '说到落差切分', ask: 'why' }, {})
ok('execute：query 撞到 X，why 问法列出因', r1.ok && r1.text.includes('因（并列，不融合）') && r1.text.includes('定新切法'), r1)
ok('render：回执是 text 块', tool.output.render({}, r1)[0].type === 'text' && tool.output.render({}, r1)[0].text.includes('定新切法'))
const r2 = await tool.execute({ event_id: 'X' }, {})
ok('execute：event_id 直给，默认 all', r2.ok && r2.text.includes('因（并列') && r2.text.includes('后来：') && r2.text.length <= 600, r2.text.length)
const r3 = await tool.execute({ query: '今天天气不错' }, {})
ok('execute：没撞上 → ok=false，给人话，不炸', r3.ok === false && r3.text.includes('没撞上'))
ok('execute：什么参数都不给 → 不炸', (await tool.execute({}, {})).ok === false && (await tool.execute(undefined, {})).ok === false)
gate = { ok: false, reason: '这条会话不是主人本人' }
const r4 = await tool.execute({ event_id: 'X' }, {})
ok('认人闸（工具内第二道）：被拒时只回理由，不带任何记忆内容', r4.refused === '这条会话不是主人本人' && !r4.text && tool.output.render({}, r4)[0].text === '这条会话不是主人本人', r4)
gate = { ok: true }

// 宿主守卫按工具名拦（第一道）
{
  const OWNER = '10001', STRANGER = '20002'
  const OWNER_SID = qqSessionPrefix('u:' + OWNER) + '-abc123'
  const STRANGER_SID = qqSessionPrefix('u:' + STRANGER) + '-def456'
  writeParam(db, AID, 'qq.bridge.owner_qq', OWNER)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-trace-'))
  const mapFile = path.join(dir, 'qq-sessions.json')
  fs.writeFileSync(mapFile, JSON.stringify({ ['u:' + STRANGER]: STRANGER_SID }), 'utf8')
  const param = (k) => (k === 'qq.bridge.owner_qq' ? OWNER : k === 'gate.guest.enable' ? 'on' : '')
  const guard = makeOwnerGuard({ getDb: () => db, getAid: () => AID, param, findSessionsFile: () => mapFile, tool: 'event_trace' })
  ok('宿主守卫（tool=event_trace）：客人会话被拒', guard({ name: 'event_trace', agent: { id: STRANGER_SID } }) === REASON_GUEST)
  ok('宿主守卫：主人放行；网页会话放行', guard({ name: 'event_trace', agent: { id: OWNER_SID } }) === undefined && guard({ name: 'event_trace', agent: { id: 'sess_web_1' } }) === undefined)
  ok('宿主守卫：只看 event_trace，别的工具（含 memory_search 由它自己那条守卫管）一律放过', guard({ name: 'act_send', agent: { id: STRANGER_SID } }) === undefined && guard({ name: 'memory_search', agent: { id: STRANGER_SID } }) === undefined)
}

// 没库
{
  const nodb = createActionTools({ getDb: () => null, getAgentId: () => '' }).find((t) => t.name === 'event_trace')
  ok('没有库 / 没有意识体：回「现在查不了」，不炸', (await nodb.execute({ query: 'x' }, {})).ok === false)
}

T.close()
done()
