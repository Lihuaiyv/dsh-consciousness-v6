// 路径段数可调（2026-11-30）：一层一层写的硬闸
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { verifyPath, ANCHOR_TEXT } from '../src/modules/intent.js'

function mk() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE intent(id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, text TEXT NOT NULL,
    source_turn_id TEXT, source_item_id TEXT, anchor TEXT NOT NULL DEFAULT 'work',
    first_at TEXT NOT NULL, last_at TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, tier TEXT, bucket_id TEXT)`)
  db.exec('CREATE TABLE intent_edge(child_id TEXT NOT NULL, parent_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT "main", created_at TEXT NOT NULL, PRIMARY KEY(child_id,parent_id))')
  db.exec('CREATE TABLE agent_params(agent_id TEXT, key TEXT, value TEXT, PRIMARY KEY(agent_id,key))')
  return db
}
function setMax(db, n, aid = 'a') {
  db.prepare('INSERT OR REPLACE INTO agent_params(agent_id,key,value) VALUES(?,?,?)').run(aid, 'intent.path.max-segs', String(n))
}
const path = [
  { text: '把交接文档写出来' },
  { text: '下一个我看得懂昨天干到哪' },
  { text: '不用再从头问一遍' },
  { text: '能作为我自己继续存在' },
]

let pass = 0
function test(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

test('没设参数时还是老样子（六段以内都收）', () => {
  const db = mk()
  const r = verifyPath(path, { db, aid: 'a' })
  assert.equal(r.ok, true)
})

test('设成两段：四段直接拒', () => {
  const db = mk()
  setMax(db, 2)
  const r = verifyPath(path, { db, aid: 'a' })
  assert.equal(r.ok, false)
  assert.ok(String(r.reason).startsWith('path-too-many-segs'))
})

test('设成两段：两段放行', () => {
  const db = mk()
  setMax(db, 2)
  const r = verifyPath(path.slice(0, 2), { db, aid: 'a' })
  assert.equal(r.ok, true)
})

test('拒的时候把上限说在理由里', () => {
  const db = mk()
  setMax(db, 2)
  const r = verifyPath(path, { db, aid: 'a' })
  assert.ok(String(r.reason).includes('2'))
  assert.ok(String(r.reason).includes('一层一层写'))
})

test('参数非法（0 或负）就回默认六', () => {
  const db = mk()
  setMax(db, 0)
  const r = verifyPath(path, { db, aid: 'a' })
  assert.equal(r.ok, true)
})

console.log('\n通过 ' + pass + ' 项')
