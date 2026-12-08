// W2-4 回归：日记素材读 events_v2 件（有件时优先）；refs 是 v2 数组。
// 运行：node test/w2-diary-refs.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { collectCandidates, writeStub } from '../src/modules/diary.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w2-diary-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_w2_d'
const day = '2026-12-01'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)

// 一件（ev2）+ 一条旧 episode（同 day）
db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,quality,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?)`)
  .run('ev2_d1', aid, day, '那天的一件', '那天发生了一件具体的事。', day + 'T10:00:00.000Z', day + 'T10:30:00.000Z', '["t1"]', 'model', nowIso)
db.prepare(`INSERT INTO episodes(id,agent_id,day,session_id,start_at,end_at,turns,title,summary,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?)`)
  .run('ep_old1', aid, day, 's1', day + 'T11:00:00.000Z', day + 'T11:30:00.000Z', 2, '旧纪要', '旧的纪要。', nowIso)

const cands = collectCandidates(db, aid, day)
check('素材里有件（ev2_）', cands.some((c) => c.id === 'ev2_d1' && c.source === 'ev2'), cands.map((c) => c.id))
check('有件那天不再带旧 episodes', !cands.some((c) => c.id === 'ep_old1'), cands.map((c) => c.id))

const saved = writeStub(db, aid, day, {})
const refs = JSON.parse(saved.refs || '{}')
check('refs 是 v2', refs.v === 2, refs)
check('refs.events 是数组且指到件', Array.isArray(refs.events) && refs.events.includes('ev2_d1'), refs.events)
check('refs.fragments 是数组', Array.isArray(refs.fragments), refs.fragments)

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
