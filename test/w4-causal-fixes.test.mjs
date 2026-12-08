// W4 竖审修复回归：closed 件不判 / 换版本不封旧行 / done 指纹重判 / triage 全非法当失败 /
// 旧天没 doneAt 也放行 / uncertain 因果边降 related。
// 运行：node test/w4-causal-fixes.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import {
  judgeDay, judgeEvent, judgePairLink, daysToJudge, writeRow, isDone, sweepDangling,
} from '../src/modules/event_causal_link.js'

let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}
const nowIso = new Date().toISOString()
const mkDb = (tag) => {
  const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w4-fix-' + tag + '-')), 'app.db'))
  db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)').run('a1', '小测', 'daily', 'active', nowIso)
  return db
}
const insEv = (db, id, day, start, end, sid, title, summary, status = null) => db.prepare(`INSERT INTO events_v2(id,agent_id,day,start_at,end_at,turn_ids,session_id,title,summary,quotes,cues,status,mode,weight,quality,confidence,cut_rev,extra,created_at,feel_id)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, 'a1', day, day + 'T' + start + ':00.000Z', day + 'T' + end + ':00.000Z', '["t"]', sid, title, summary, '[]', '[]', status, 'x', 0.5, 'model', 0.8, 'x', '{}', nowIso, null)
const insFr = (db, id, sid, turn, seq, role, text, day, t) => db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day,form) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id, 'a1', sid, turn, seq, role, text, day + 'T' + t + ':00.000Z', day, 'text')
const insMem = (db, ev, fr, day) => db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)').run(ev, fr, 'a1', day)

// 1. closed 件不判（judgeDay 跳过）
{
  const db = mkDb('closed')
  insEv(db, 'c1', '2026-12-01', '10:00', '10:10', 's1', '闭口件', '已经被封口的件', 'closed')
  insFr(db, 'f1', 's1', 't1', 1, 'user', '闭口件里的原话', '2026-12-01', '10:00')
  insMem(db, 'c1', 'f1', '2026-12-01')
  const sum = await judgeDay(db, 'a1', '2026-12-01', { complete: () => '{}', canContinue: () => true })
  check('closed 件不判（events=0）', sum.events === 0, sum)
  db.close()
}

// 2. 换版本重判：新行是 candidate 时不封旧 confirmed 行
{
  const db = mkDb('ver')
  const row = (id, status, judge, validFrom) => ({
    id, agent_id: 'a1', from_id: 'ev2_x', to_id: 'ev2_y', kind: 'cause', direction: 'forward', pull: 0.9, level: 0,
    confidence: 0.9, evidence: '一句证据', status, resolution: null, judge,
    reason: '{"sealed":null}', valid_from: validFrom, valid_to: null, created_at: nowIso, updated_at: nowIso,
  })
  writeRow(db, 'a1', row('ee_old', 'confirmed', 'local:x@r6', '2026-12-01T10:00:00.000Z'), { nowIso })
  writeRow(db, 'a1', row('ee_new', 'candidate', 'local:x@r7', '2026-12-01T10:00:00.000Z'), { nowIso })
  const old = db.prepare("SELECT valid_to FROM event_edges WHERE id='ee_old'").get()
  check('新行 candidate 时不封旧 confirmed（旧行仍活着）', old && old.valid_to == null, old)
  db.close()
}

// 3. done 指纹：内容变了就重判
{
  const db = mkDb('sig')
  insEv(db, 's1', '2026-12-01', '10:00', '10:10', 's1', '根件', '内容一')
  insFr(db, 'f1', 's1', 't1', 1, 'user', '根件原话', '2026-12-01', '10:00')
  insMem(db, 's1', 'f1', '2026-12-01')
  const B = db.prepare("SELECT * FROM events_v2 WHERE id='s1'").get()
  const fake = () => '{}'
  const r1 = await judgeEvent(db, 'a1', B, { complete: fake })
  const done1 = JSON.parse(db.prepare("SELECT value FROM flags WHERE key LIKE 'event.causal.link.%done.%s1'").get().value)
  db.prepare("UPDATE events_v2 SET summary='内容二（重切更新过）' WHERE id='s1'").run()
  const B2 = db.prepare("SELECT * FROM events_v2 WHERE id='s1'").get()
  const r2 = await judgeEvent(db, 'a1', B2, { complete: fake })
  const done2 = JSON.parse(db.prepare("SELECT value FROM flags WHERE key LIKE 'event.causal.link.%done.%s1'").get().value)
  check('内容没变时不重判', r1.skipped !== 'sig' && !!done1.sig, { r1 })
  check('内容变了（summary）done 指纹变、重判', done2.sig !== done1.sig, { done1, done2 })
  db.close()
}

// 4. triage 全非法编号 → 记失败（不写 done）
{
  const db = mkDb('tri')
  insEv(db, 'p1', '2026-12-01', '09:00', '09:10', 's1', '前件', '前件的事')
  insFr(db, 'fp', 's1', 't1', 1, 'user', '前件原话', '2026-12-01', '09:00')
  insMem(db, 'p1', 'fp', '2026-12-01')
  insEv(db, 'b1', '2026-12-01', '10:00', '10:10', 's1', '后件', '后件的事')
  insFr(db, 'fb', 's1', 't2', 2, 'user', '后件原话', '2026-12-01', '10:00')
  insMem(db, 'b1', 'fb', '2026-12-01')
  const B = db.prepare("SELECT * FROM events_v2 WHERE id='b1'").get()
  const r = await judgeEvent(db, 'a1', B, { complete: () => JSON.stringify({ picks: [{ n: 99 }], new_line: false }) })
  check('triage 全非法 → 记失败', r.failed === 'triage' && !isDone(db, 'b1'), r)
  db.close()
}

// 5. 旧天没 doneAt 也进 daysToJudge（回填天放行）
{
  const db = mkDb('days')
  insEv(db, 'd1', '2026-12-01', '10:00', '10:10', 's1', '回填天', '回填天的事')
  const days = daysToJudge(db, 'a1', { today: '2026-12-09' })
  check('旧天没 doneAt 也放行', days.includes('2026-12-01'), days)
  db.close()
}

// 6. uncertain 因果边降 related weak（读得到）
{
  const db = mkDb('unc')
  insEv(db, 'u1', '2026-12-01', '10:00', '10:10', 's1', '上游件', '把缓存改成本地文件')
  insEv(db, 'u2', '2026-12-01', '10:30', '10:40', 's1', '下游件', '照缓存改成本地文件做完')
  insFr(db, 'fa', 's1', 't1', 1, 'user', '我们决定把缓存改成本地文件', '2026-12-01', '10:00')
  insFr(db, 'fb', 's1', 't2', 2, 'user', '把缓存改成本地文件之后 C 盘回到 224G', '2026-12-01', '10:30')
  insMem(db, 'u1', 'fa', '2026-12-01')
  insMem(db, 'u2', 'fb', '2026-12-01')
  const A = db.prepare("SELECT * FROM events_v2 WHERE id='u1'").get()
  const B = db.prepare("SELECT * FROM events_v2 WHERE id='u2'").get()
  const fake = () => JSON.stringify({
    relation: 'cause', arrow: 'unknown', tier: 3, evidence: '把缓存改成本地文件', uses: '把缓存改成本地文件',
    shared: '缓存', confidence: 0.9, why: '方向判不出', also: [],
  })
  const fragsA = db.prepare("SELECT f.* FROM event_members m JOIN fragments f ON f.id=m.fragment_id WHERE m.event_id='u1'").all()
  const fragsB = db.prepare("SELECT f.* FROM event_members m JOIN fragments f ON f.id=m.fragment_id WHERE m.event_id='u2'").all()
  const pj = await judgePairLink({ A, B, fragsA, fragsB, complete: fake, aid: 'a1' })
  check('uncertain 因果边降 related weak', pj.row && pj.row.kind === 'related' && pj.row.status === 'weak', pj.row && { kind: pj.row.kind, status: pj.row.status })
  db.close()
}

// 7. 端点还在但件已 closed：封口原因是 closed-endpoint，不是 dangling
{
  const db = mkDb('cls')
  insEv(db, 'ev2_x', '2026-12-01', '10:00', '10:10', 's1', '还在的件', '还在')
  insEv(db, 'ev2_y', '2026-12-01', '10:30', '10:40', 's1', '已封的件', '已封', 'closed')
  writeRow(db, 'a1', {
    id: 'ee_cls', agent_id: 'a1', from_id: 'ev2_x', to_id: 'ev2_y', kind: 'cause', direction: 'forward', pull: 0.9, level: 0,
    confidence: 0.9, evidence: '一句证据', status: 'confirmed', resolution: null, judge: 'local:x@r6',
    reason: '{}', valid_from: '2026-12-01T10:40:00.000Z', valid_to: null, created_at: nowIso, updated_at: nowIso,
  }, { nowIso })
  const n = sweepDangling(db, 'a1', { nowIso })
  const row = db.prepare("SELECT valid_to, reason FROM event_edges WHERE id='ee_cls'").get()
  const sealed = JSON.parse(row.reason).sealed
  check('closed 端点封成 closed-endpoint', n === 1 && row.valid_to && sealed === 'closed-endpoint', { n, sealed })
  db.close()
}

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
