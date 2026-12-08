// W3-3 回归：planner 影子——只记账，不改挑条。
// 运行：node test/w3-planner-shadow.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { pickReadLine } from '../src/modules/read_port.js'
import { getFlag, setFlag } from '../src/kernel.js'
import { planInjection, tokensOf } from '../src/modules/planner.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w3pl-')), 'app.db'))
const aid = 'agt_w3pl'
const day = '2026-12-01'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小划', 'daily', 'active', nowIso)
db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,cues,quality,confidence,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run('ev2_p', aid, day, '海边散步', '去海边走了一圈，风很大。',
  day + 'T10:00:00.000Z', day + 'T10:30:00.000Z', '["t1"]', '["海边散步"]', 'model', 0.8, nowIso)

setFlag(db, 'read.port.v2', 'on')
setFlag(db, 'inject.planner', 'shadow')
const line = pickReadLine(db, aid, { query: '海边散步' })
check('挑条照旧出得来（影子不改注入）', !!line && !!line.line, line)
const log = getFlag(db, 'inject.planner.shadow')
check('记了影子账（有 total / picked）', !!log && JSON.parse(log).total >= 0 && !!JSON.parse(log).picked, log)

setFlag(db, 'inject.planner', 'off')
const line2 = pickReadLine(db, aid, { query: '海边散步' })
check('off 时也能出条', !!line2, line2)
check('planner 纯函数：tokensOf 有值', tokensOf({ text: '海边散步的事我记得' }) >= 1)
const plan = planInjection([{ source: 'event', id: 'ev2_p', text: '海边散步', score: 0.9 }])
check('planInjection 形状对', Array.isArray(plan.kept) && !!plan.tokens, plan)

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
