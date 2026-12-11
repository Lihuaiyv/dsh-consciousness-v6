// W2 回归：短版日记的升级路径——模型可用时 repairOldDiaries 把 source='short' 的重写成原版；
// 开关 memory.diary.short.upgrade=off 时不动短版。
// 运行：node test/w2-diary-upgrade.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, localDay } from '../src/db.js'
import { buildDiaryShort, repairOldDiaries } from '../src/modules/diary.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w2-upg-')), 'app.db'))
const aid = 'agt_w2_upg'
// 用前天：repairOldDiaries 的窗口是 day>=since && day<today（不碰今天）。
// 不能用「昨天」——本地日界是 04:00，凌晨 0–4 点时 localDay(now-1d) 仍等于「今天」，会被窗口排除。
const day = localDay(new Date(Date.now() - 2 * 86400000))
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)
db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,quality,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?)`).run('ev2_upg', aid, day, '把短版升级', '短版拼出来之后要能在模型回来时补成原版。',
  new Date(Date.now() - 26 * 3600e3).toISOString(), new Date(Date.now() - 25 * 3600e3).toISOString(), '["t1"]', 'model', nowIso)

const short = buildDiaryShort(db, aid, day, {})
check('先写成短版', short && short.source === 'short', short && short.source)

const body = '那天我把桌上摊着的东西一件件归位，又把还没说完的那句话重新写了一遍。'
const chat = async (messages) => {
  const sys = String((messages && messages[0] && messages[0].content) || '')
  if (/判断下面这段算不算/.test(sys)) return JSON.stringify({ like: 8, why: '像人写的' })
  return day + ' 周一\n\n' + (body.repeat(6))
}

// 1. 默认开关 on：短版被选中并重写成原版
{
  const out = await repairOldDiaries(db, aid, { chat, days: 7 })
  const row = db.prepare('SELECT source, version, refs FROM diaries WHERE agent_id=? AND day=?').get(aid, day)
  const refs = JSON.parse(row.refs || '{}')
  check('短版被重写成为原版', row.source === 'model' && out.written === 1, { out, source: row.source })
  check('版本号递增（1→2）', Number(row.version) === 2, row.version)
  check('重写前旧正文留了底', !!(refs.write && refs.write.prev_text), refs.write)
}

// 2. 开关 off：不再把短版当旧篇
{
  const db2 = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w2-upg2-')), 'app.db'))
  const aid2 = 'agt_w2_upg2'
  db2.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
    .run(aid2, '小测2', 'daily', 'active', nowIso)
  db2.prepare("INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
    .run(aid2, 'memory.diary.short.upgrade', 'off', nowIso)
  db2.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,quality,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run('ev2_upg2', aid2, day, '不改', '开关关着不该重写短版。',
    new Date(Date.now() - 26 * 3600e3).toISOString(), new Date(Date.now() - 25 * 3600e3).toISOString(), '["t2"]', 'model', nowIso)
  buildDiaryShort(db2, aid2, day, {})
  const out2 = await repairOldDiaries(db2, aid2, { chat, days: 7 })
  const row2 = db2.prepare('SELECT source FROM diaries WHERE agent_id=? AND day=?').get(aid2, day)
  check('开关 off 时短版不动', out2.tried === 0 && row2.source === 'short', { out2, source: row2.source })
  db2.close()
}

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
