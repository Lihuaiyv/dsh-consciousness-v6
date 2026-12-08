// W4 回归：判边进夜间管线（causalLinkStep）——开关、锁、判一天、写 confirmed 边、幂等。
// 运行：node test/w4-causal-step.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { causalLinkStep } from '../src/modules/nightly.js'
import { acquireTickLock, releaseTickLock } from '../src/modules/event_causal_link.js'

let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w4-step-')), 'app.db'))
const aid = 'agt_w4_step'
const day = '2026-12-01'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)
const setFlag = (k, v) => db.prepare('INSERT INTO flags(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v)

const insEv = db.prepare(`INSERT INTO events_v2(id,agent_id,day,start_at,end_at,turn_ids,session_id,title,summary,quotes,cues,status,mode,weight,quality,confidence,cut_rev,extra,created_at,feel_id)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
insEv.run('ev2_w4a', aid, day, day + 'T10:00:00.000Z', day + 'T10:10:00.000Z', '["t1"]', 's1', '定缓存方案', '决定把缓存换成本地文件', '[]', '["缓存"]', null, 'shadow', 0.5, 'model', 0.8, 'x', '{}', nowIso, null)
insEv.run('ev2_w4b', aid, day, day + 'T10:30:00.000Z', day + 'T10:40:00.000Z', '["t2"]', 's1', '按缓存方案改完', '照 A 的结论把缓存改成本地文件', '[]', '["缓存"]', null, 'shadow', 0.5, 'model', 0.8, 'x', '{}', nowIso, null)
const insFr = db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day,form) VALUES(?,?,?,?,?,?,?,?,?,?)')
insFr.run('frag_w4a', aid, 's1', 't1', 1, 'user', '我们决定把缓存改成本地文件', day + 'T10:00:00.000Z', day, 'text')
insFr.run('frag_w4b', aid, 's1', 't2', 2, 'user', '按上次说的，把缓存改成本地文件之后，C 盘回到 224G', day + 'T10:30:00.000Z', day, 'text')
const insMem = db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)')
insMem.run('ev2_w4a', 'frag_w4a', aid, day)
insMem.run('ev2_w4b', 'frag_w4b', aid, day)
setFlag('events.cut.v2.' + day + '.doneAt', '2026-12-02T00:00:00.000Z')

const fake = ({ label, text }) => {
  if (label === 'causal:triage') return JSON.stringify({ picks: [], new_line: true })
  if (label !== 'causal:seam') return '{}'
  const m = String(text || '')
  if (m.includes('我们决定把缓存改成本地文件') && m.includes('按上次说的')) {
    return JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 3, evidence: '把缓存改成本地文件', uses: '把缓存改成本地文件', shared: '缓存', confidence: 0.9, why: 'B 用了 A 的结论', also: [] })
  }
  return JSON.stringify({ relation: 'none', why: '无' })
}

// 1. 开关 off：跳过
{
  const r = await causalLinkStep(db, aid, { opt: { causalComplete: fake } })
  check('开关 off 时跳过', r.ok === true && r.skipped === 'off', r)
}

// 2. 开关 on：判一天、写 confirmed 边、done 账
setFlag('event.causal.write', 'on')
{
  const r = await causalLinkStep(db, aid, { opt: { causalComplete: fake } })
  const edge = db.prepare("SELECT * FROM event_edges WHERE agent_id=? AND from_id='ev2_w4a' AND to_id='ev2_w4b' AND valid_to IS NULL").get(aid)
  check('开关 on 时判了一天', r.ok === true && r.day === day && r.judged === 2, r)
  check('写了 confirmed cause 边', !!edge && edge.status === 'confirmed' && edge.kind === 'cause', edge)
  check('边数 = 1（另一件无因不写 confirmed）', db.prepare('SELECT COUNT(*) n FROM event_edges WHERE agent_id=?').get(aid).n === 1, db.prepare('SELECT COUNT(*) n FROM event_edges WHERE agent_id=?').get(aid).n)
  check('锁已释放', db.prepare("SELECT COUNT(*) n FROM flags WHERE key='event.causal.link.busy'").get().n === 0)
}

// 3. 幂等：再跑一次没有待判天
{
  const r = await causalLinkStep(db, aid, { opt: { causalComplete: fake } })
  check('判完的天不再进（days:0）', r.ok === true && r.days === 0, r)
}

// 4. 锁被占时跳过（不重复叫模型）
{
  setFlag('events.cut.v2.2026-12-02.doneAt', 'x')
  // 造第二天的件，让 daysToJudge 有活（必须带碎片——没碎片的件现在记 fail 不判）
  insEv.run('ev2_w4c', aid, '2026-12-02', '2026-12-02T10:00:00.000Z', '2026-12-02T10:10:00.000Z', '["t3"]', 's2', '另一件', '另一件的事', '[]', '["x"]', null, 'shadow', 0.5, 'model', 0.8, 'x', '{}', nowIso, null)
  insFr.run('frag_w4c', aid, 's2', 't3', 1, 'user', '另一件真的做了点事', '2026-12-02T10:00:00.000Z', '2026-12-02', 'text')
  insMem.run('ev2_w4c', 'frag_w4c', aid, '2026-12-02')
  const tok = acquireTickLock(db, { by: 'test' })
  check('拿锁成功', !!tok)
  const r = await causalLinkStep(db, aid, { opt: { causalComplete: fake } })
  check('锁被占时跳过（busy）', r.ok === true && r.skipped === 'busy', r)
  releaseTickLock(db, tok)
  const r2 = await causalLinkStep(db, aid, { opt: { causalComplete: fake } })
  check('放锁后能继续判', r2.ok === true && r2.day === '2026-12-02', r2)
}

// 4b. 2026-12-08（横审 P1-1）：锁归属——只放自己的锁；过期锁可被接走
{
  const tokA = acquireTickLock(db, { by: 'A' })
  check('A 拿到锁', !!tokA)
  releaseTickLock(db, 'not-a-token')
  check('别人的 token 放不掉锁', db.prepare("SELECT COUNT(*) n FROM flags WHERE key='event.causal.link.busy'").get().n === 1)
  releaseTickLock(db, tokA)
  check('自己的 token 放得掉', db.prepare("SELECT COUNT(*) n FROM flags WHERE key='event.causal.link.busy'").get().n === 0)
  // 过期锁（at 往前 31 分钟）可以被接走
  db.prepare("INSERT INTO flags(key,value) VALUES('event.causal.link.busy',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(JSON.stringify({ by: 'stale', at: Date.now() - 31 * 60e3, token: 'old' }))
  const tokB = acquireTickLock(db, { by: 'B' })
  check('过期锁可被接走', !!tokB && tokB !== 'old')
  releaseTickLock(db, tokB)
}

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
