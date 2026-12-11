// W8-4 接线：事实副句进注入（默认关；主位不明不出；零事实时与关掉完全一致）。
// 运行：node test/w8-fact-inject.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { buildInjection } from '../src/modules/injection.js'
import { putFactStruct, addSupport } from '../src/modules/fact_store.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-inject-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_inject'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'I', 'daily', 'active', now())
const setParam = (k, v) => db.prepare(
  'INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
).run(aid, k, String(v), now())

// 两个件、两条碎片
for (const [eid, fid, title, day] of [
  ['ev_1', 'f1', '定作息', '2026-12-09'],
  ['ev_2', 'f2', '再确认一次', '2026-12-10'],
]) {
  db.prepare('INSERT INTO events_v2(id,agent_id,day,start_at,end_at,turn_ids,title,summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(eid, aid, day, day + 'T10:00:00Z', day + 'T10:05:00Z', '[]', title, 'x', now())
  db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)').run(eid, fid, aid, day)
}

// 一条事实（结构与两条出处）
db.prepare('INSERT INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .run('mem_1', aid, 'fact', '8点起', 'nightly-candidate', now(), now())
putFactStruct(db, {
  memory_id: 'mem_1', subject: '我', subject_key: '我', predicate: 'time_rule',
  value: '8点起', value_key: '8点起', kind: 'boundary', polarity: '+', valid_from: '2026-12-09', recorded_at: now(),
})
addSupport(db, { memory_id: 'mem_1', fragment_id: 'f1', quote: '我以后都8点起，' })
addSupport(db, { memory_id: 'mem_1', fragment_id: 'f2', quote: '以后别在十点后叫我。' })

const ctx = { text: '在吗', main: 'event', mainEventId: 'ev_1' }

// 1. 关着：不出
{
  setParam('memory.facts.v2', 'off')
  const r = buildInjection(db, aid, ctx, 'web')
  check('off -> no fact line', !String(r.text || '').includes('8点起'), r.text)
}

// 2. 开着且主位明确：出两行（事实 + 出处）
{
  setParam('memory.facts.v2', 'on')
  const r = buildInjection(db, aid, ctx, 'web')
  const t = String(r.text || '')
  check('on -> fact line present', t.includes('8点起'), t)
  check('on -> source line present', t.includes('来自《'), t)
}

// 3. 主位不明：一条都不出（保证默认调用方行为不变）
{
  const r = buildInjection(db, aid, { text: '在吗' }, 'web')
  check('no main -> no fact line', !String(r.text || '').includes('8点起'), r.text)
}

// 3b. valid_to 已过：不进注入
{
  db.prepare('UPDATE fact_struct SET valid_to=? WHERE memory_id=?').run('2020-01-01', 'mem_1')
  const r = buildInjection(db, aid, ctx, 'web')
  check('expired fact not injected', !String(r.text || '').includes('8点起'), r.text)
  db.prepare('UPDATE fact_struct SET valid_to=NULL WHERE memory_id=?').run('mem_1')
}

// 4. 冷启动：零事实时，开与关的注入一致
{
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-inject2-'))
  const db2 = openDb(path.join(dir2, 'app.db'))
  db2.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
    .run('agt_empty', 'E', 'daily', 'active', now())
  const p = (k, v) => db2.prepare(
    'INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
  ).run('agt_empty', k, String(v), now())
  p('memory.facts.v2', 'off')
  const a = buildInjection(db2, 'agt_empty', { text: '在吗', main: 'event', mainEventId: 'e0' }, 'web')
  p('memory.facts.v2', 'on')
  const b = buildInjection(db2, 'agt_empty', { text: '在吗', main: 'event', mainEventId: 'e0' }, 'web')
  check('cold start identical', String(a.text || '') === String(b.text || ''), [a.text, b.text])
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
