// W1-4 回归：防重复窗口从 40 扩到 200——排在第 76 的 pattern 也要被算进「露过几次」。
// 运行：node test/w1-self-repeat-window.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { event } from '../src/kernel.js'
import { recentSelfIds, shownCounts, markShown } from '../src/modules/self_repeat.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w1-rep-')), 'app.db'))
const aid = 'agt_w1_rep'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)

// 造 76 条自己的事：第 76 条（最早）就是那条「排第 76」的 pattern
const ins = db.prepare(`INSERT INTO memory_items(id,agent_id,type,mark,text,source,w0,weight,stability,difficulty,
  last_decay_at,valid_at,invalid_at,status,created_at,deleted_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
for (let i = 1; i <= 76; i++) {
  ins.run('mem_' + i, aid, i === 76 ? 'pattern' : 'fact', 'normal', '第 ' + i + ' 条自己的事', 'self',
    0.5, 0.5, 1, 5, nowIso, null, null, 'active', new Date(Date.now() - i * 60000).toISOString(), null, 1)
}

const ids = recentSelfIds(db, aid)
check('默认窗口 200 收得到第 76 条', ids.includes('mem_76'), ids.length)
check('收的条数够（76 条都在窗口里）', ids.length === 76, ids.length)

event(db, aid, 'memory.self.shown', { ids: ['mem_76'], ts: Date.now() })
event(db, aid, 'memory.self.shown', { ids: ['mem_76'], ts: Date.now() })
const counts = shownCounts(db, aid, ids, 24)
check('第 76 条露过 2 次被数到', counts.get('mem_76') === 2, [...counts.entries()])

const marked = markShown(db, aid, ['mem_1'])
check('markShown 落一笔', marked === 1)

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
