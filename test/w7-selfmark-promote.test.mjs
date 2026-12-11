// 自标升格（2026-12-11）：夜里 review 的 keep 走 shouldPromote 三扇门，过了才写。
// dryRun 一行不写；单句讨论里的 project 批评 / world 断言会被门拒。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now, localDayAt } from '../src/db.js'
import { promoteSelfMarks } from '../src/modules/fact_promote.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-promote-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_promote'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'P', 'daily', 'active', now())
const day = localDayAt(new Date(), 4)
const putFrag = (id, turn, text) => db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
  .run(id, aid, 's1', turn, 1, 'user', text, now(), day)
putFrag('f_p1', 't_p1', '别催我睡觉。')
putFrag('f_p2', 't_p2', '每天八点起。')
putFrag('f_p3', 't_p3', '不能靠聚类。')
// 观测门要「件」：f1 进 e1、f2 进 e2
db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)').run('e1', 'f_p1', aid, day)
db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)').run('e2', 'f_p2', aid, day)

const item = (frag, turn, text, kind, predicate) => ({ verdict: 'keep', text, quote: text, kind, subject: '主人', predicate, fragment_id: frag, turn_id: turn })
const items = [
  item('f_p1', 't_p1', '别催我睡觉', 'boundary', 'boundary'),
  item('f_p1', 't_p1', '别催我睡觉', 'boundary', 'boundary'), // 同义重复：写第一条后 live 去重
  item('f_p2', 't_p2', '每天八点起', 'behavior', 'time_rule'), // 单件：观测门不过
  item('f_p3', 't_p3', '不能靠聚类', 'project', 'decision'),   // 单句批评：项目门不过
]
db.prepare('INSERT INTO flags(key,value) VALUES(?,?)').run('memory.fact.review.' + aid + '.' + day, JSON.stringify({ day, items }))

const dry = promoteSelfMarks(db, aid, { day, dryRun: true })
check('dry-run：认到 4 条 keep', dry.candidates === 4, dry)
check('dry-run：只计划 1 条（boundary/宣告门），一行不写', dry.promoted.length === 1 && dry.promoted[0].channel === 'explicit' && db.prepare('SELECT COUNT(1) n FROM fact_struct').get().n === 0 && db.prepare('SELECT COUNT(1) n FROM memory_items').get().n === 0, dry)

const real = promoteSelfMarks(db, aid, { day, dryRun: false })
const f1 = db.prepare('SELECT * FROM fact_struct WHERE memory_id=?').get(real.promoted[0].memory_id)
check('真写：落 1 条（boundary 宣告门）', real.promoted.length === 1 && real.promoted[0].channel === 'explicit', real)
check('拒 3 条：duplicate / single-event / project-fail', real.rejected.length === 3 && ['duplicate', 'single-event', 'project-fail'].every((r) => real.rejected.some((x) => x.reason === r)), real.rejected)
check('fact_struct 带 explicit=1 / subject_key / predicate', !!f1 && f1.explicit === 1 && f1.subject_key === '主人' && f1.predicate === 'boundary', f1)
check('support 1 条（via=selfmark），memory_items 1 条', db.prepare("SELECT COUNT(1) n FROM memory_support WHERE via='selfmark'").get().n === 1 && db.prepare("SELECT COUNT(1) n FROM memory_items WHERE type='fact' AND source='selfmark'").get().n === 1)

const again = promoteSelfMarks(db, aid, { day, dryRun: false })
check('重复调用不再落（live 去重），project/world 仍被拒', again.promoted.length === 0 && again.rejected.some((x) => x.reason === 'duplicate') && again.rejected.some((x) => x.reason === 'single-event') && again.rejected.some((x) => x.reason === 'project-fail') && db.prepare('SELECT COUNT(1) n FROM fact_struct').get().n === 1, again)

const none = promoteSelfMarks(db, aid, { day: '2026-11-15', dryRun: true })
check('没有 review 账 -> skipped', none.skipped === 'no-review', none)

// 半截账：memory_items 在、fact_struct 不在 → 补完（不是卡在 exists）
db.prepare('DELETE FROM fact_struct WHERE memory_id=?').run(f1.memory_id)
const repair = promoteSelfMarks(db, aid, { day, dryRun: false })
check('半截账能补写 fact_struct', repair.promoted.some((x) => x.memory_id === f1.memory_id && x.reason === 'promoted') && !!db.prepare('SELECT 1 FROM fact_struct WHERE memory_id=?').get(f1.memory_id), repair)

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
