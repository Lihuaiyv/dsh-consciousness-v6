// P0-3 回归：抽取提示词带「观察日」+ 两条反例；跑一步时把 day 传进去。
// 运行：node test/w8-fact-prompt.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { buildSystem, runFactCandidateStep } from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

// 1. 提示词里有观察日
{
  const s = buildSystem('2026-12-09')
  check('system has observation day', s.includes('观察日 2026-12-09'), s.slice(0, 400))
  check('system has greeting counterexample', s.includes('寒暄'), s)
  check('system has question counterexample', s.includes('问句当事实'), s)
}
// 2. 没给 day 就不写观察日（向后兼容）
check('no day -> no observation line', !buildSystem('').includes('观察日'))

// 3. 跑一步时 day 真的进了提示词
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-prompt-'))
  const db = openDb(path.join(dir, 'app.db'))
  const aid = 'agt_prompt'
  db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
    .run(aid, 'P', 'daily', 'active', now())
  db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('f1', aid, 's1', 't1', 1, 'user', '我以后都8点起。', '2026-12-09T10:00:00Z', '2026-12-09')
  let seen = ''
  const fake = async ({ system }) => { seen = String(system); return { text: '{"facts":[]}' } }
  const r = await runFactCandidateStep({
    db, aid, day: '2026-12-09',
    complete: fake,
    params: { shadow: 'on', setFlag: () => {} },
  })
  check('step ok', r.ok === true, r)
  check('step passes day to system prompt', seen.includes('观察日 2026-12-09'), seen.slice(0, 300))
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
