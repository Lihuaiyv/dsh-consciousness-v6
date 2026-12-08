// W3-1 回归：联想种子切活库（read.port.v2）。
// - on：候选的 event 源是 ev2_ 件，want=0
// - shadow：注入仍走旧路（这里旧路空 → 无 event 候选），但记了影子账
// 运行：node test/w3-seeds.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { collectCandidates } from '../src/modules/candidate_pool.js'
import { getFlag, setFlag } from '../src/kernel.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w3-')), 'app.db'))
const aid = 'agt_w3'
const day = '2026-12-01'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小读', 'daily', 'active', nowIso)
const ins = db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,cues,quality,confidence,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
ins.run('ev2_sea', aid, day, '去看海', '去看了海，风很大', day + 'T10:00:00.000Z', day + 'T10:30:00.000Z', '["t1"]', '["看海回来","海边散步"]', 'model', 0.8, nowIso)
ins.run('ev2_cat', aid, day, '喂猫', '喂了猫，它不理我', day + 'T12:00:00.000Z', day + 'T12:30:00.000Z', '["t2"]', '["喂猫","猫粮"]', 'model', 0.8, nowIso)

setFlag(db, 'read.port.v2', 'on')
const on = collectCandidates(db, aid, { query: '今天看海回来的路上风好大', limit: 3 })
const evOn = on.filter((c) => c.source === 'event')
check('on：事件候选来自件（ev2_）', evOn.length >= 1 && evOn.every((c) => String(c.id).startsWith('ev2_')), evOn.map((c) => c.id))
check('on：want 降权到 0', evOn.every((c) => c.meta && Number(c.meta.want) === 0), evOn.map((c) => c.meta))
check('on：撞到「看海」那件', evOn.some((c) => c.id === 'ev2_sea'), evOn.map((c) => c.id))

setFlag(db, 'read.port.v2', 'shadow')
const shadow = collectCandidates(db, aid, { query: '今天看海回来的路上风好大', limit: 3 })
check('shadow：注入仍走旧路（这里无旧事件 → 无 event 候选）', shadow.filter((c) => c.source === 'event').length === 0, shadow.map((c) => c.source))
const shadowLog = getFlag(db, 'read.port.v2.shadow')
check('shadow：记了影子账（有 v2 键）', !!shadowLog && JSON.parse(shadowLog).v2.includes('ev2_sea'), shadowLog)

// 2026-12-08（复查）：抓手为空时，件 summary 的 2-gram 要能补一路；
// 但刚结束 30 分钟内的件不算（那是复述，不是想起）——两条都要真的打到。
setFlag(db, 'read.port.v2', 'on')
ins.run('ev2_sum', aid, '2026-11-01', '整理记忆表', '整理记忆表的时候发现悬空边',
  '2026-11-01T10:00:00.000Z', '2026-11-01T10:30:00.000Z', '["t9"]', '[]', 'model', 0.8, nowIso)
const sumHit = collectCandidates(db, aid, { query: '悬空边怎么处理', limit: 5 })
check('summary 2-gram 补路能撞上（cues 为空）', sumHit.some((c) => c.id === 'ev2_sum'), sumHit.map((c) => c.id))
ins.run('ev2_fresh', aid, day, '刚切完的件', '刚切完的件不该被自己撞上',
  nowIso, nowIso, '["t10"]', '[]', 'model', 0.8, nowIso)
const freshHit = collectCandidates(db, aid, { query: '刚切完的件不该被自己撞上', limit: 5 })
check('刚结束 30 分钟内的件不进种子（summary 路也过滤）', !freshHit.some((c) => c.id === 'ev2_fresh'), freshHit.map((c) => c.id))

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
