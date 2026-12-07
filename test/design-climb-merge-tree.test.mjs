// 挂树时从链顶往下逐层对账合并（2026-12-02）
// 目标：目标-上推链与挂树-2026-12-02.md
// 现在挂树不做逐层对账（只按同父找），这批断言应该是红的。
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
  db.prepare('INSERT INTO agent_params(agent_id,key,value) VALUES(?,?,?)').run('a', 'intent.tier', 'on')
  db.prepare('INSERT INTO agent_params(agent_id,key,value) VALUES(?,?,?)').run('a', 'intent.merge', 'on')
  db.prepare('INSERT INTO agent_params(agent_id,key,value) VALUES(?,?,?)').run('a', 'intent.merge.accept', '0.7')
  db.prepare(`INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at)
    VALUES('int_root','a','能作为我自己继续存在','root','x','x',1,'active','x')`).run()
  return db
}

const seg = (t) => ({ text: t, pick: 'child' })
const P = 'physical', S = 'psychological', E = 'ethical'
const T1 = '上午把这三件事做完'
const T2 = '这一周我都坐得住'
const ETH_NEW = '让下一个我能够接上这个我'
const ETH_OLD = '让下一个我能接上这个我'

const idOf = (db, t) => (db.prepare("SELECT id FROM intent WHERE text=? AND status='active'").get(t) || {}).id
const parentOf = (db, t) => {
  const id = idOf(db, t)
  if (!id) return null
  const r = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(id)
  return r ? r.parent_id : null
}
const openCount = (db) => db.prepare(`SELECT i.id FROM intent i
  WHERE i.status='active' AND COALESCE(i.anchor,'')!='root'
  AND NOT EXISTS (SELECT 1 FROM intent_edge e WHERE e.child_id=i.id AND e.kind='main')`).all().length

// 三条落一链：物理 → 心理 → 伦理（三层齐，收口时自动挂树）
function land3(db) {
  landPathCore(db, 'a', { segs: [seg(T1)], tiers: [P], hang: true })
  landPathCore(db, 'a', { segs: [seg(T1), seg(T2)], tiers: [S, P], hang: true })
  landPathCore(db, 'a', { segs: [seg(T2), seg(ETH_NEW)], tiers: [E, S], hang: true })
}

// 库里先摆一个同档、几乎同义的旧节点，挂到根下（别让它自己变成开放端）
function seedOldEthical(db, text) {
  db.prepare(`INSERT INTO intent(id,agent_id,text,anchor,tier,first_at,last_at,hits,status,created_at)
    VALUES('int_old_eth','a',?, 'self','ethical','x','x',3,'active','x')`).run(text || ETH_OLD)
  db.prepare("INSERT INTO intent_edge(child_id,parent_id,kind,created_at) VALUES('int_old_eth','int_root','main','x')").run()
}

let pass = 0
function test(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

test('挂树时够像的伦理层并到已有节点上', () => {
  const db = mk()
  seedOldEthical(db)
  land3(db)
  assert.equal(idOf(db, ETH_NEW), undefined, '够像就该并掉，不该留新节点')
  assert.equal(parentOf(db, T2), 'int_old_eth', '并过去之后，新链的心理层挂到旧伦理节点下')
  assert.equal(db.prepare("SELECT COUNT(*) n FROM intent WHERE tier='ethical' AND status='active'").get().n, 1)
})

test('挂树时不够像的伦理层保留', () => {
  const db = mk()
  seedOldEthical(db, '把门关上别让风吹进来')
  land3(db)
  assert.ok(idOf(db, ETH_NEW), '不够像就该留新节点')
  assert.equal(db.prepare("SELECT COUNT(*) n FROM intent WHERE tier='ethical'").get().n, 2)
})

test('合并之后链上没有多出来的开放端', () => {
  const db = mk()
  seedOldEthical(db)
  land3(db)
  assert.equal(openCount(db), 0, '三层齐挂树之后不该还有开放端')
})

test('关掉合并：不并，留新节点', () => {
  const db = mk()
  seedOldEthical(db)
  db.prepare('INSERT OR REPLACE INTO agent_params(agent_id,key,value) VALUES(?,?,?)').run('a', 'intent.merge', 'off')
  land3(db)
  assert.ok(idOf(db, ETH_NEW), '关掉合成就该留新节点')
})

console.log('\n通过 ' + pass + ' 项')
