// W1-7 回归：记账口径——surfaced_items 有 ref_kind；retrieval_log 拆四列。
// 运行：node test/w1-ledger.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { recordSurfaced } from '../src/modules/surfacing.js'
import { logRetrieval, retrievalStats } from '../src/modules/retrieval_log.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w1-led-')), 'app.db'))
const aid = 'agt_w1_led'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', new Date().toISOString())

recordSurfaced(db, aid, [{ id: 'mem_abc', text: '一条记忆', via: 'anchor' }, { id: 'hev_1', text: '一件旧事', via: 'link' }])
const rows = db.prepare("SELECT memory_id, ref_kind FROM surfaced_items WHERE agent_id=? ORDER BY memory_id DESC").all(aid)
check('ref_kind 记下 mem / hev', rows.length === 2 && rows.find((r) => r.memory_id === 'mem_abc').ref_kind === 'mem' && rows.find((r) => r.memory_id === 'hev_1').ref_kind === 'hev', rows)

logRetrieval(db, aid, { scene: 'S1', query: 'q', items: 5, tokens: 100, ms: 10, hit_n: 3, quota_n: 1, injected_n: 2, used_n: 1 })
const r = db.prepare('SELECT hit_n,quota_n,injected_n,used_n,items FROM retrieval_log WHERE agent_id=?').get(aid)
check('retrieval_log 四个数分开记', r && r.hit_n === 3 && r.quota_n === 1 && r.injected_n === 2 && r.used_n === 1, r)

// 2026-12-07（W1-deep4）：聚合也要把四个数带出来，否则拆开等于没拆
const st = retrievalStats(db, aid, 7)
const sc = (st.scenes || [])[0]
check('retrievalStats 带出四个数', !!sc && sc.hit === 3 && sc.quota === 1 && sc.injected === 2 && sc.used === 1, st.scenes)

// 2026-12-08（复查）：统一读口只记一次账——pick 内部已写 read.port.pick / event.inject / surfaced_items，
// 调用方（features.eventLineForTurn）原来又补了一条 surfaced，真库同 memory_id 多行能对上。
{
  const { setFlag } = await import('../src/kernel.js')
  const { eventLineForTurn } = await import('../src/features.js')
  const db2 = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w1-pick-')), 'app.db'))
  const aid2 = 'agt_w1_pick'
  const nowIso = new Date().toISOString()
  db2.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
    .run(aid2, '小测2', 'daily', 'active', nowIso)
  db2.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,cues,quality,confidence,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run('ev2_led', aid2, '2026-12-01', '记账口径', '把注入的记账拆成四个数',
    '2026-12-01T10:00:00.000Z', '2026-12-01T10:30:00.000Z', '["t1"]', '["记账口径"]', 'model', 0.8, nowIso)
  setFlag(db2, 'read.port.unified', 'on')
  setFlag(db2, 'read.port.v2', 'on')
  const line = eventLineForTurn(db2, aid2, '记账口径怎么算')
  const nPick = db2.prepare("SELECT COUNT(*) n FROM events WHERE agent_id=? AND type='read.port.pick'").get(aid2).n
  const nInj = db2.prepare("SELECT COUNT(*) n FROM events WHERE agent_id=? AND type='event.inject'").get(aid2).n
  const nSurf = db2.prepare("SELECT COUNT(*) n FROM surfaced_items WHERE agent_id=? AND memory_id='ev2_led'").get(aid2).n
  check('统一读口出了线', !!line && line.includes('记账口径'), line)
  check('记账只一次：read.port.pick=1', nPick === 1, nPick)
  check('记账只一次：event.inject=1', nInj === 1, nInj)
  check('记账只一次：surfaced_items=1', nSurf === 1, nSurf)
  db2.close()
}

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
