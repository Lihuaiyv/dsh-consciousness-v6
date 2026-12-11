// W8-3 回归：双升格门（观测门 / 宣告门）+ 封顶。
// 运行：node test/w8-fact-gate.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { shouldPromote, explicitCountToday, promoteCaps, EXPLICIT_WORDS } from '../src/modules/fact_gate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const cand = { subject: '我', value: '8点起', kind: 'boundary', quote: '我以后都8点起，' }

// 1. 观测门：两个件 + 两条碎片
{
  const r = shouldPromote({ cand, support: { event_ids: ['e1', 'e2'], fragment_ids: ['f1', 'f2'] } })
  check('observe passes (2 events + 2 fragments)', r.ok && r.channel === 'observe', r)
}

// 2. 同一句进两件：件数够、碎片不够 -> 不许过观测门（刷门反例）
{
  const r = shouldPromote({ cand: { ...cand, kind: 'preference' }, support: { event_ids: ['e1', 'e2'], fragment_ids: ['f1'] } })
  check('same fragment in two events blocked', !r.ok && r.reason === 'need-two-fragments', r)
}

// 3. 两条碎片只在同一个件里 -> 也只算一件
{
  const r = shouldPromote({ cand: { ...cand, kind: 'preference' }, support: { event_ids: ['e1'], fragment_ids: ['f1', 'f2'] } })
  check('same event with two fragments blocked', !r.ok && r.reason === 'need-two-events', r)
}

// 4. 宣告门：单件 + rule/boundary + 施为词 + 第一人称
{
  const r = shouldPromote({ cand, support: { event_ids: ['e1'], fragment_ids: ['f1'] } })
  check('explicit passes', r.ok && r.channel === 'explicit', r)
}

// 5. 宣告门不认偏好类（偏好要观测）
{
  const r = shouldPromote({ cand: { ...cand, kind: 'preference' }, support: { event_ids: ['e1'], fragment_ids: ['f1'] } })
  check('explicit rejects preference kind', !r.ok && r.reason === 'single-event', r)
}

// 6. 问句不许升
{
  const r = shouldPromote({ cand: { ...cand, quote: '我以后都8点起吗？' }, support: { event_ids: ['e1'], fragment_ids: ['f1'] } })
  check('question rejected', !r.ok && r.reason === 'question', r)
}

// 7. 没主语不许升
{
  const r = shouldPromote({ cand: { ...cand, subject: ' ' }, support: { event_ids: ['e1', 'e2'], fragment_ids: ['f1', 'f2'] } })
  check('no subject rejected', !r.ok && r.reason === 'no-subject', r)
}

// 8. 宣告门每天封顶
{
  const r = shouldPromote({ cand, support: { event_ids: ['e1'], fragment_ids: ['f1'] }, explicitToday: 2, explicitCap: 2 })
  check('explicit cap enforced', !r.ok && r.reason === 'explicit-cap', r)
}

// 9. 封顶参数
{
  const e = promoteCaps('explicit')
  const o = promoteCaps('observe')
  check('explicit caps 0.6/0.7', e.confidence === 0.6 && e.injectWeight === 0.7 && e.explicit === 1, e)
  check('observe caps 0.8/1', o.confidence === 0.8 && o.injectWeight === 1 && o.explicit === 0, o)
}

// 10. 施为词表与当天配额查询
{
  check('EXPLICIT_WORDS matches 以后', EXPLICIT_WORDS.test('我以后都8点起'))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-gate-'))
  const db = openDb(path.join(dir, 'app.db'))
  check('explicitCountToday starts 0', explicitCountToday(db, '2026-12-10') === 0)
}

// 11. project 通道（2026-12-10 主人授权自定口径：单件+决定词可升，和个人类分开）
{
  const cand = { subject: '主人', kind: 'project', value: '从 W0 开始做', quote: '以后从 W0 开始做', predicate: 'decision' }
  const ok = shouldPromote({ cand, support: { event_ids: ['e1'], fragment_ids: ['f1'] } })
  check('project single event -> project channel', ok.ok === true && ok.channel === 'project', ok)
  const fail = shouldPromote({ cand: { ...cand, quote: '随便说说这轮', value: '随便说说' }, support: { event_ids: ['e1'], fragment_ids: ['f1'] } })
  check('project without decision word -> reject', fail.ok === false && fail.reason === 'project-fail', fail)
  const cap = shouldPromote({ cand, support: { event_ids: ['e1'], fragment_ids: ['f1'] }, explicitToday: 2 })
  check('project shares daily cap', cap.ok === false && cap.reason === 'explicit-cap', cap)
  const personal = shouldPromote({ cand: { ...cand, kind: 'preference' }, support: { event_ids: ['e1'], fragment_ids: ['f1'] } })
  check('personal single event rejected', personal.ok === false && personal.reason === 'single-event', personal)
  const caps = promoteCaps('project')
  check('project caps 0.6/0.7', caps.confidence === 0.6 && caps.injectWeight === 0.7, caps)
}

// 12. 工程轨指针门（G-3）
{
  const cand = { subject: 'gate.js', kind: 'boundary', material: 'work', value: 'file:src/modules/gate.js 以后都只读', quote: '以后都只读 gate.js', predicate: 'decision' }
  const ok = shouldPromote({ cand, support: { event_ids: ['e1'], fragment_ids: ['f1'] } })
  check('pointer single event -> pointer channel', ok.ok === true && ok.channel === 'pointer', ok)
  const noPtr = shouldPromote({ cand: { ...cand, value: '以后都只读' }, support: { event_ids: ['e1'], fragment_ids: ['f1'] } })
  check('work without pointer -> not pointer', noPtr.channel !== 'pointer', noPtr)
  const noDecision = shouldPromote({ cand: { ...cand, quote: '看一下 gate.js' }, support: { event_ids: ['e1'], fragment_ids: ['f1'] } })
  check('pointer without decision word -> pointer-fail', noDecision.ok === false && noDecision.reason === 'pointer-fail', noDecision)
  const cap = shouldPromote({ cand, support: { event_ids: ['e1'], fragment_ids: ['f1'] }, explicitToday: 2 })
  check('pointer shares daily cap', cap.ok === false && cap.reason === 'explicit-cap', cap)
  const caps = promoteCaps('pointer')
  check('pointer caps 0.6/0.7', caps.confidence === 0.6 && caps.injectWeight === 0.7, caps)
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
