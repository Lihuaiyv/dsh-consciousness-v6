// W0-C 回归：缺日补写走 catchUpDiaryDays——只写日记，不跑 runNightly 的整夜步骤。
// 运行：node test/w0-diary-catchup.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now, localDay } from '../src/db.js'
import { attachDb } from '../src/algo/index.js'
import { catchUpDiaryDays } from '../src/host/workers.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w0-catchup-'))
const db = openDb(path.join(dir, 'app.db'))
attachDb(db)
const aid = 'agt_w0_c'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'W0C', 'daily', 'active', now())

const dayOf = (n) => localDay(new Date(Date.now() - n * 86400000))
const d1 = dayOf(2)
const d2 = dayOf(3)
const d3 = dayOf(4)
const ins = db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,tool,meta,created_at,day) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
for (const [day, i] of [[d1, 1], [d2, 2], [d3, 3]]) {
  ins.run('raw_' + day + '_u', aid, 's_' + day, null, 1, 'user', '那天我说了一件' + day + '的事', null, null, day + 'T10:00:00.000Z', day)
  ins.run('raw_' + day + '_a', aid, 's_' + day, null, 2, 'assistant', '我记着' + day + '这件事', null, null, day + 'T10:01:00.000Z', day)
}

const done = await catchUpDiaryDays(db, aid, {
  days: [d1, d2, d3],
  limit: 2,
  // 测试不依赖真模型：走 v1 的 summarize 口；生产默认走 v2（diary.js），由 diary 测试覆盖。
  v1: true,
  summarize: async () => '那一天的事，我写下来了。',
})

check('一次 tick 最多补 limit 天', done.length === 2, done)
check('两篇日记都写出来了', done.every((x) => x.built), done)
check('日记标了 late=1', db.prepare('SELECT COUNT(*) n FROM diaries WHERE agent_id=? AND day IN (?,?) AND late=1').get(aid, d1, d2).n === 2)
check('没有跑整夜（consolidation_log 一行都没有）',
  db.prepare('SELECT COUNT(*) n FROM consolidation_log WHERE agent_id=?').get(aid).n === 0)

// 2026-12-07（W2-4b）：没有 chat / summarize 时回落 v1 规则稿——无模型机器上补 21 天不能是 0 篇
const d4 = dayOf(5)
ins.run('raw_' + d4 + '_u', aid, 's_' + d4, null, 1, 'user', '第五天说的话', null, null, d4 + 'T10:00:00.000Z', d4)
ins.run('raw_' + d4 + '_a', aid, 's_' + d4, null, 2, 'assistant', '第五天我回的话', null, null, d4 + 'T10:01:00.000Z', d4)
const noModel = await catchUpDiaryDays(db, aid, { days: [d4], limit: 1 })
check('无模型也写得出一篇（规则稿）', noModel.length === 1 && noModel[0].built === d4, noModel)

try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* windows 锁 */ }
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
