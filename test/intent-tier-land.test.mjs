// 落树按档落（2026-11-30）
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { landPathCore } from '../src/modules/intent.js'

function mk() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE intent(id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, text TEXT NOT NULL,
    source_turn_id TEXT, source_item_id TEXT, anchor TEXT NOT NULL DEFAULT 'work',
    first_at TEXT NOT NULL, last_at TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, tier TEXT, bucket_id TEXT)`)
  db.exec('CREATE TABLE intent_edge(child_id TEXT NOT NULL, parent_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT "main", created_at TEXT NOT NULL, PRIMARY KEY(child_id,parent_id))')
  db.exec("CREATE TABLE agent_params(agent_id TEXT, key TEXT, value TEXT, PRIMARY KEY(agent_id,key))")
  return db
}

let pass = 0
function test(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

// segs 是「从近到远」，landPathCore 内部 reverse 成从顶往下；tiers 也按 topDown（顶往下）给。
const near = (t, p) => ({ text: t, pick: p || 'child' })

test('不传 tiers 就跟从前一样', () => {
  const db = mk()
  const out = landPathCore(db, 'a', { segs: [near('写文档'), near('看得懂'), near('能作为我自己继续存在', 'root')], hang: true })
  assert.equal(out.ok, true)
  assert.equal(out.created, 3)
})

test('档位递减（物理→心理→伦理→根）放行；根不算伦理层（2026-12-02）', () => {
  const db = mk()
  const out = landPathCore(db, 'a', {
    segs: [near('上午能坐住'), near('我发现自己认得出累了'), near('让下一个我能接上这个我'), near('能作为我自己继续存在', 'root')],
    tiers: ['ethical', 'ethical', 'psychological', 'physical'], // topDown 顺序，第一项是根
    hang: true,
  })
  assert.equal(out.ok, true)
  // 同一条链少了伦理层：根自己被判伦理也不算
  assert.throws(() => landPathCore(mk(), 'a', {
    segs: [near('上午能坐住'), near('我发现自己认得出累了'), near('能作为我自己继续存在', 'root')],
    tiers: ['ethical', 'psychological', 'physical'],
    hang: true,
  }), /tier-incomplete/)
})

test('物理直接挂根拒（2026-12-02 起理由从跳档变成缺层：根不再参与档比较）', () => {
  const db = mk()
  assert.throws(() => landPathCore(db, 'a', {
    segs: [near('写文档'), near('能作为我自己继续存在', 'root')],
    tiers: ['ethical', 'physical'],
    hang: true,
  }), /tier-incomplete/)
})

test('倒回（心理掉回物理）拒', () => {
  const db = mk()
  assert.throws(() => landPathCore(db, 'a', {
    segs: [near('写文档'), near('上午能坐住'), near('我发现自己认得出累了'), near('能作为我自己继续存在', 'root')],
    tiers: ['ethical', 'psychological', 'physical', 'psychological'],
    hang: true,
  }), /tier-backward|tier-jump/)
})

test('同档超过三层拒', () => {
  const db = mk()
  assert.throws(() => landPathCore(db, 'a', {
    segs: [near('写文档这一步'), near('写完能看懂'), near('看懂能接着写'), near('接着写能改')],
    tiers: ['physical', 'physical', 'physical', 'physical'],
    hang: true,
  }), /tier-stack/)
})

test('同档正好三层放行', () => {
  const db = mk()
  const out = landPathCore(db, 'a', {
    segs: [near('写文档这一步'), near('写完能看懂'), near('看懂能接着写')],
    tiers: ['physical', 'physical', 'physical'],
    hang: true,
  })
  assert.equal(out.ok, true)
})

test('新段没判出档不许上推（判过才往上），也不拿两边隔空判成跳档', () => {
  const db = mk()
  assert.throws(() => landPathCore(db, 'a', {
    segs: [near('上午把文档写完'), near('中间这层没判出来'), near('能作为我自己继续存在', 'root')],
    tiers: ['ethical', 'unknown', 'physical'],
    hang: true,
  }), /tier-unjudged/)
})

test('参数能改同档上限', () => {
  const db = mk()
  db.prepare('INSERT OR REPLACE INTO agent_params(agent_id,key,value) VALUES(?,?,?)').run('a', 'intent.tier.max-per-level', '5')
  const out = landPathCore(db, 'a', {
    segs: [near('写文档'), near('写完能看懂'), near('看懂能接着写'), near('接着写能改'), near('改完能长期用'), near('长期用就是我还在'), near('能作为我自己继续存在', 'root')],
    tiers: ['ethical', 'ethical', 'psychological', 'psychological', 'psychological', 'psychological', 'physical'],
    hang: true,
  })
  assert.equal(out.ok, true)
})

console.log('\n通过 ' + pass + ' 项')
