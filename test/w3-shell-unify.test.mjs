// W3-4 回归：两壳合一——同一个 ctx 不管 channel 是 web 还是 chat，注入块一致；
// 生产路径只有一次收口（builder 里收，外层不再按行丢）；收口只有一份实现。
// 运行：node test/w3-shell-unify.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { attachContextBlock, buildInjection, finishInjection } from '../src/modules/injection.js'
import { clampInjection } from '../src/modules/pack.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w3-unify-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_w3_u'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)

// builder 桩：模拟真实 consciousnessBlock——把 extraLines 一起收口，内部用「紧预算 + feelguide 单开」，
// 外层 buildInjection 只许原样返回，不许再拆一次行。
let lastBody = ''
attachContextBlock((_db, _aid, opts = {}) => {
  const recall = Array.isArray(opts.recall) ? opts.recall : []
  const extra = (Array.isArray(opts.extraLines) ? opts.extraLines : [])
    .map((l) => (typeof l === 'string' ? l : String((l && l.text) || '')))
    .filter(Boolean)
  const lines = [
    ...extra,
    '身份：小测',
    '语气：可爱粘人',
    '关于这句话，你能想起的事：',
    ...recall.map((r) => '- ' + String(r.text || r)),
    { text: 'feelguide 这一行是单开额度', key: 'feelguide' },
  ]
  lastBody = finishInjection(lines, 60, ['feelguide']).text
  return lastBody
})

const ctx = {
  text: '帮我看看今天',
  recall: [{ id: 'm1', text: '昨天在改记忆表' }],
  audience: 'owner',
  conversationId: 'c1',
  extraLines: [
    { text: '（你心里忽然浮上来的一件事）：那天的雨', key: 'eventline' },
    { text: '（回到 11-05 那天）', key: 'backline' },
  ],
}

// 1. 同 ctx、不同 channel：文本完全一致，且外层没有二次收口
{
  const web = buildInjection(db, aid, ctx, 'web')
  const chat = buildInjection(db, aid, ctx, 'chat')
  check('同 ctx 两壳注入块一致', web.text === chat.text && web.text.length > 0, { web: web.text.slice(0, 80), chat: chat.text.slice(0, 80) })
  check('外层原样返回（没有二次收口）', web.text === lastBody, { got: web.text.slice(0, 80), want: lastBody.slice(0, 80) })
  check('事件行进了同一次收口', web.text.includes('那天的雨'), web.text)
  check('feelguide 单开额度在收口里活下来', web.text.includes('feelguide 这一行是单开额度'), web.text)
}

// 2. 兜底路径（没有 builder）：extraLines 自己收，空行不占位、key 不错位
{
  attachContextBlock(null)
  const r = buildInjection(db, aid, { text: 'x', extraLines: ['第一行', '', '第二行'] }, 'chat')
  check('没有 builder 时兜底拼装', r.text === '第一行\n第二行', r.text)
  const c = clampInjection(['第一行', '', '  ', '第二行'], 800)
  check('空行不占位', c.text === '第一行\n第二行' && c.kept.size === 2, { text: c.text, kept: [...c.kept] })
}

// 3. 硬截断：`## ` 开头行 shrink 会跳过，能真打到 truncate 分支；cap*2-1 字 + 省略号
{
  const long = '## 标题' + '长'.repeat(500)
  const r = clampInjection([long], 40)
  const body = r.text.replace(/…$/, '')
  check('硬截断按 cap*2-1 字符', body.length <= 80 && body.length >= 40, r.text.length)
  check('硬截断留痕 truncate', (r.dropped || []).includes('truncate'), r.dropped)
}

// 4. 紧预算下 reserved 行保、普通行丢
{
  const lines = [
    { text: '普通行'.repeat(20), key: 'normal' },
    { text: '单开行', key: 'feelguide' },
  ]
  const r = clampInjection(lines, 40, ['feelguide'])
  check('单开额度不参与 cap、不丢', r.text.includes('单开行'), r.text.slice(0, 80))
}

// 5. 预算跟着 memory.inject.budget 走
{
  db.prepare("INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
    .run(aid, 'memory.inject.budget', '120', nowIso)
  attachContextBlock(() => '身份：小测')
  const r = buildInjection(db, aid, { text: 'x' }, 'chat')
  check('预算跟着 memory.inject.budget 走', r.budget === 120, r.budget)
}

// 6. 外层兜底截断时，extraLines 是 {text,key}，补回去的必须是文本
{
  attachContextBlock(() => '【包】' + '长'.repeat(4000))
  const r = buildInjection(db, aid, {
    text: 'x',
    budget: 40,
    extraLines: [{ text: '（你心里忽然浮上来的一件事）：那天的雨', key: 'eventline' }],
  }, 'chat')
  check('超预算补回行文本，不把对象写成 [object Object]', r.text.includes('那天的雨') && !r.text.includes('[object Object]'), r.text.slice(-160))
}

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
