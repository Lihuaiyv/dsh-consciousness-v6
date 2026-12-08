// W2#6 回归：日记短版（件标题 + 摘要拼，不调模型）与 version 链。
// 运行：node test/w2-diary-version.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { buildDiaryShort, writeStub } from '../src/modules/diary.js'
import { buildDiary } from '../src/modules/archive.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w2-diary-ver-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_w2_v'
const day = '2026-12-01'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'work', 'active', nowIso)

const insEv = db.prepare(`INSERT INTO events_v2(id,agent_id,day,title,summary,start_at,end_at,turn_ids,quality,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?)`)
insEv.run('ev2_v1', aid, day, '把记忆表补上', '把 event_state 和 turn_bridge 两表建好并回填，覆盖到位。', day + 'T10:00:00.000Z', day + 'T10:30:00.000Z', '["t1"]', 'model', nowIso)
insEv.run('ev2_v2', aid, day, '写复现脚本', '给 M-02 写了一个稳定复现脚本，旧规则会丢第二句。', day + 'T11:00:00.000Z', day + 'T11:30:00.000Z', '["t2"]', 'model', nowIso)

const get = () => db.prepare('SELECT * FROM diaries WHERE agent_id=? AND day=?').get(aid, day)

// 1. 短版写入：source='short'、version=1、refs v2、write.variant='short'
{
  const s = buildDiaryShort(db, aid, day, { reason: 'test' })
  const row = get()
  const refs = JSON.parse(row.refs || '{}')
  check('短版写出来了', !!(s && s.text), s)
  check('source=short、version=1', row.source === 'short' && Number(row.version) === 1, { source: row.source, version: row.version })
  check('refs 仍是 v2 且指到件', refs.v === 2 && Array.isArray(refs.events) && refs.events.includes('ev2_v1'), refs)
  check('refs.write.variant=short', refs.write && refs.write.variant === 'short', refs.write)
  check('正文带件标题与摘要', row.text.includes('把记忆表补上') && row.text.includes('event_state'), row.text.slice(0, 120))
}

// 2. 重写（force）：version 递增到 2，version_from 记 1
{
  buildDiaryShort(db, aid, day, { force: true, reason: 'test-rewrite' })
  const row = get()
  const refs = JSON.parse(row.refs || '{}')
  check('重写后 version=2', Number(row.version) === 2, row.version)
  check('refs.write.version_from=1', refs.write && refs.write.version_from === 1, refs.write)
}

// 3. 原版入口 buildDiary({short:true}) 也走短版
{
  db.prepare('DELETE FROM diaries WHERE agent_id=? AND day=?').run(aid, day)
  const s = await buildDiary(db, aid, day, { short: true, reason: 'entry' })
  check('buildDiary({short:true}) 走短版', !!(s && s.source === 'short'), s && s.source)
}

// 4. 原版/短版共用一条版本链：stub(v1) → short force(v2)
{
  db.prepare('DELETE FROM diaries WHERE agent_id=? AND day=?').run(aid, day)
  const stub = writeStub(db, aid, day, {})
  check('素材卡先写成 v1', Number(stub.version) === 1, stub.version)
  buildDiaryShort(db, aid, day, { force: true })
  const row = get()
  const refs = JSON.parse(row.refs || '{}')
  check('短版重写后 version=2 且 source=short', Number(row.version) === 2 && row.source === 'short', { v: row.version, s: row.source })
  check('rewritten_from=stub', refs.write && refs.write.rewritten_from === 'stub', refs.write)
}

// 5. 没有件的日子返回 null（不写空篇）
{
  const empty = buildDiaryShort(db, aid, '2026-12-02', { force: true })
  check('没有件返回 null', empty === null, empty)
}

// 6. 2026-12-08（复查）：force 重写要把旧正文留在 refs.write.prev_text（diaries 没有历史表）
{
  const before = get().text
  buildDiaryShort(db, aid, day, { force: true })
  const refs = JSON.parse(get().refs || '{}')
  check('重写后旧正文留在 refs.write.prev_text', refs.write && refs.write.prev_text === String(before).slice(0, 1000), { prev: refs.write && refs.write.prev_text && refs.write.prev_text.slice(0, 40) })
}

// 7. 2026-12-08（复查）：注入读口能认出短版（refs.write.variant 不再是只写不读）
{
  const { recentDiaryLines } = await import('../src/modules/archive.js')
  const lines = recentDiaryLines(db, aid, 3650, 300)
  const hit = lines.find((l) => l.includes('2026-12-01'))
  check('短版在注入行里标「骨架稿」', !!hit && hit.includes('骨架稿'), hit)
}

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
