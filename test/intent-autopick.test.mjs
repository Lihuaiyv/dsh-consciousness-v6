// 写路径不再手填 pick（2026-11-30）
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
  return db
}

let pass = 0
function test(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

test('只写 text、不写 pick 也能过', () => {
  const db = mk()
  const r = verifyPath([
    { text: '今天把档位检查接进落树' },
    { text: '落树不再把倒回当成正常' },
    { text: ANCHOR_TEXT },
  ], { db, aid: 'a' })
  assert.equal(r.ok, true)
})

test('顶段是终极原话 → 自动补成 root', () => {
  const db = mk()
  const r = verifyPath([{ text: '把交接文档写出来' }, { text: ANCHOR_TEXT }], { db, aid: 'a' })
  assert.equal(r.ok, true)
  assert.equal(r.segs[1].pick, 'root')
})

test('顶段不是终极 → 自动补成 new', () => {
  const db = mk()
  const r = verifyPath([{ text: '把交接文档写出来' }, { text: '下一个我看得懂昨天干到哪' }], { db, aid: 'a' })
  assert.equal(r.ok, true)
  assert.equal(r.segs[1].pick, 'new')
})

test('中间段 → 自动补成 child', () => {
  const db = mk()
  const r = verifyPath([{ text: '把交接文档写出来' }, { text: '写完之后下一个我能看懂' }, { text: ANCHOR_TEXT }], { db, aid: 'a' })
  assert.equal(r.ok, true)
  assert.equal(r.segs[0].pick, 'child')
  assert.equal(r.segs[1].pick, 'child')
})

test('显式给了 pick 不被覆盖', () => {
  const db = mk()
  const r = verifyPath([{ text: '把交接文档写出来', pick: 'same' }, { text: '写完之后下一个我能看懂' }, { text: ANCHOR_TEXT }], { db, aid: 'a' })
  // same 要求同文，这里不同文，应该被拒——说明显式的 pick 还在生效
  assert.equal(r.ok, false)
  assert.ok(String(r.reason).includes('same'))
})

console.log('\n通过 ' + pass + ' 项')
