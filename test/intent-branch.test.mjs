// 路径粗定位 + 支内分叉（2026-11-29）
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { pickBranch } from '../src/modules/intent_branch.js'
import { ensureVecTable, packVec } from '../src/modules/intent_vec.js'

const DIM = 64
function vec(seed) {
  const a = new Float32Array(DIM)
  for (let i = 0; i < DIM; i++) a[i] = Math.sin(seed * 13 + i * 0.7)
  let s = 0
  for (const x of a) s += x * x
  const m = Math.sqrt(s) || 1
  for (let i = 0; i < DIM; i++) a[i] /= m
  return a
}
function mk() {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE intent(id TEXT PRIMARY KEY, agent_id TEXT, text TEXT, status TEXT, anchor TEXT)')
  db.exec('CREATE TABLE intent_edge(parent_id TEXT, child_id TEXT, kind TEXT)')
  ensureVecTable(db)
  return db
}
function node(db, id, anchor) {
  db.prepare('INSERT INTO intent VALUES(?,?,?,?,?)').run(id, 'a', id, 'active', anchor || 'self')
}
function link(db, p, c) { db.prepare('INSERT INTO intent_edge VALUES(?,?,?)').run(p, c, 'main') }
function withVec(db, id, v) {
  db.prepare('INSERT INTO intent_vec VALUES(?,?,?,?,?,?)').run('a', id, 'h', v.length, packVec(v), '2026-11-29')
}

let pass = 0
function test(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

test('没有路径向量就明说', () => {
  const db = mk()
  const r = pickBranch(db, 'a', { pathVec: null })
  assert.equal(r.ok, false)
  assert.equal(r.note, 'no-path-vec')
})

test('没有根就明说', () => {
  const db = mk()
  const r = pickBranch(db, 'a', { pathVec: vec(1) })
  assert.equal(r.note, 'no-root')
})

test('根没有孩子就明说', () => {
  const db = mk()
  node(db, 'root', 'root')
  withVec(db, 'root', vec(1))
  const r = pickBranch(db, 'a', { pathVec: vec(1) })
  assert.equal(r.note, 'root-has-no-child')
})

test('粗定位挑中更像的那一支', () => {
  const db = mk()
  node(db, 'root', 'root')
  node(db, 'b1'); withVec(db, 'b1', vec(1))
  node(db, 'b2'); withVec(db, 'b2', vec(9))
  link(db, 'root', 'b1'); link(db, 'root', 'b2')
  const r = pickBranch(db, 'a', { pathVec: vec(1), minBranch: 0 })
  assert.equal(r.ok, true)
  assert.equal(r.branches[0].id, 'b1')
  assert.deepEqual(r.path, ['b1'])
})

test('支内会往下走孩子', () => {
  const db = mk()
  node(db, 'root', 'root')
  node(db, 'b1'); withVec(db, 'b1', vec(1))
  node(db, 'b1a'); withVec(db, 'b1a', vec(1))
  link(db, 'root', 'b1'); link(db, 'b1', 'b1a')
  const r = pickBranch(db, 'a', { pathVec: vec(1), minBranch: 0 })
  assert.equal(r.ok, true)
  assert.deepEqual(r.path, ['b1', 'b1a'])
})

test('差太远就不进支', () => {
  const db = mk()
  node(db, 'root', 'root')
  node(db, 'b1'); withVec(db, 'b1', vec(1))
  link(db, 'root', 'b1')
  const r = pickBranch(db, 'a', { pathVec: vec(5), minBranch: 0.99 })
  assert.equal(r.ok, false)
  assert.equal(r.note, 'no-branch-close-enough')
})

test('没有向量就跳过，不崩', () => {
  const db = mk()
  node(db, 'root', 'root')
  node(db, 'b1')
  link(db, 'root', 'b1')
  const r = pickBranch(db, 'a', { pathVec: vec(1) })
  assert.equal(r.ok, false)
})

console.log('\n通过 ' + pass + ' 项')
