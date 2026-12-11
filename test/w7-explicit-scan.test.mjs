// 显式扫描接线回归：候选步零模型并入「明说记住」的句子。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { runFactCandidateStep } from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w7-exp-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_exp'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'E', 'daily', 'active', now())
const day = '2026-12-09'
db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('frag_exp', aid, 's1', 't1', 1, 'user', '记住我不吃辣。', day + 'T10:00:00Z', day)

let flag = null
const fake = async () => ({ text: '{"facts":[]}' })
const r = await runFactCandidateStep({ db, aid, day, complete: fake, params: { shadow: 'on', explicit: 'on', setFlag: (k, v) => { flag = v } } })
check('ok', r.ok === true, r)
check('model candidates 0, explicit 1', r.candidates === 0 && r.explicit === 1, r)
const snap = JSON.parse(flag)
const c = (snap.candidates || [])[0] || {}
check('candidate via=explicit and quote verbatim', c.via === 'explicit' && c.quote === '记住我不吃辣。', c)
check('stats.explicit = 1', Number(snap.stats && snap.stats.explicit) === 1, snap.stats && snap.stats.explicit)

// 开关 off（夜里真实默认）：不扫显式，一个候选都不出
let flagOff = null
const rOff = await runFactCandidateStep({ db, aid, day, complete: fake, params: { shadow: 'on', explicit: 'off', setFlag: (k, v) => { flagOff = v } } })
const snapOff = JSON.parse(flagOff)
check('explicit off -> 0', rOff.ok === true && rOff.explicit === 0 && (snapOff.candidates || []).length === 0, rOff)

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
