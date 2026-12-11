// W8-4 回归：两跳证据、副句三种情况、出处行 29 字。
// 运行：node test/w8-fact-read.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { twoHop, sublineRule, formatSubline } from '../src/modules/fact_read.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-read-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_w8_read'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'W8', 'daily', 'active', now())

// 造：两条事实 -> 各自碎片 -> 各自件
db.prepare('INSERT INTO events_v2(id,agent_id,day,start_at,end_at,turn_ids,title,summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('ev_1', aid, '2026-12-09', '2026-12-09T23:00:00Z', '2026-12-09T23:10:00Z', '[]', '整理事实库文档', 'x', now())
db.prepare('INSERT INTO events_v2(id,agent_id,day,start_at,end_at,turn_ids,title,summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('ev_2', aid, '2026-12-10', '2026-12-10T23:00:00Z', '2026-12-10T23:10:00Z', '[]', '跑通候选影子', 'x', now())
for (const [fid, eid] of [['f1', 'ev_1'], ['f2', 'ev_2']]) {
  db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)')
    .run(eid, fid, aid, '2026-12-09')
}
db.prepare('INSERT INTO memory_support(memory_id,fragment_id,quote,via) VALUES(?,?,?,?)')
  .run('mem_1', 'f1', '我以后都8点起，', 'candidate')
db.prepare('INSERT INTO memory_support(memory_id,fragment_id,quote,via) VALUES(?,?,?,?)')
  .run('mem_1', 'f2', '以后别在十点后叫我。', 'candidate')

// 1. 两跳拿到件标题与一句原话
{
  const rows = twoHop(db, ['mem_1'])
  check('twoHop returns one row', rows.length === 1, rows)
  check('twoHop finds event title', rows[0].title === '整理事实库文档', rows[0])
  check('twoHop keeps quote', rows[0].quote === '我以后都8点起，', rows[0])
}

// 2. 副句规则
{
  check('thread -> show', sublineRule({ main: 'thread' }).show === true)
  check('event same + others -> show', sublineRule({ main: 'event', mainEventId: 'ev_1', factEventIds: ['ev_1', 'ev_2'] }).show === true)
  check('event same only -> drop-redundant', sublineRule({ main: 'event', mainEventId: 'ev_1', factEventIds: ['ev_1'] }).reason === 'drop-redundant')
  check('event unrelated -> drop', sublineRule({ main: 'event', mainEventId: 'ev_1', factEventIds: ['ev_2'] }).show === false)
  check('memory same subject -> drop', sublineRule({ main: 'memory', mainSubjectKey: '我', factSubjectKey: '我' }).show === false)
  check('memory diff subject -> show', sublineRule({ main: 'memory', mainSubjectKey: '我', factSubjectKey: '猫' }).show === true)
}

// 3. 出处行 ≤ 30 字（标题 12 + 5 + quote 12 = 29）
{
  const s = formatSubline({ fact: '我以后都八点起床了', title: '一个特别特别特别长的件标题', quote: '我以后都8点起，晚上也别叫我。' })
  check('source line <= 30 chars', s.source.length <= 30, s.source.length)
  check('fact line <= 40 chars', s.fact.length <= 40)
  check('source keeps 来自 prefix', s.source.startsWith('来自《'), s.source)
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
