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

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
