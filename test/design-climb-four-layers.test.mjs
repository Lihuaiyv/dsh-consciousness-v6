// 三层上推 + 收口挂树（2026-12-02）
// 规则：一版一层，逐版往上落；三层写齐之前不挂，挂留给收口。
// segs 近→远；tiers 按 landPathCore 的约定是顶→近。
// 跑法：node test/design-climb-four-layers.test.mjs
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { landPathCore, hangChain, nextLayerStep } from '../src/modules/intent.js'
import { layerShapeVerdict, layerBriefOf, LAYER_BRIEF } from '../src/modules/intent_tier.js'

function mk() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE intent(id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, text TEXT NOT NULL,
    source_turn_id TEXT, source_item_id TEXT, anchor TEXT NOT NULL DEFAULT 'work',
    first_at TEXT NOT NULL, last_at TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, tier TEXT, bucket_id TEXT)`)
  db.exec('CREATE TABLE intent_edge(child_id TEXT NOT NULL, parent_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT "main", created_at TEXT NOT NULL, PRIMARY KEY(child_id,parent_id))')
  db.exec("CREATE TABLE agent_params(agent_id TEXT, key TEXT, value TEXT, PRIMARY KEY(agent_id,key))")
  db.prepare('INSERT INTO agent_params(agent_id,key,value) VALUES(?,?,?)').run('a', 'intent.tier', 'on')
  return db
}

const seg = (t) => ({ text: t, pick: 'child' })
const T1 = '上午把这三件事做完'      // 物理
const T2 = '这一周我都坐得住'        // 心理
const T3 = '让下一个我能接上这个我'  // 伦理
const ROOT = '能作为我自己继续存在'
const n = (db) => db.prepare('SELECT COUNT(*) n FROM intent').get().n
const idOf = (db, t) => db.prepare('SELECT id FROM intent WHERE text=?').get(t).id
const parentOf = (db, t) => {
  const r = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(idOf(db, t))
  return r ? r.parent_id : null
}

// 第一版：物理一层
function land1(db) {
  return landPathCore(db, 'a', { segs: [seg(T1)], tiers: ['physical'], hang: true })
}
// 第二版：带旧顶，续心理
function land2(db) {
  return landPathCore(db, 'a', { segs: [seg(T1), seg(T2)], tiers: ['psychological', 'physical'], hang: true })
}
// 第三版：带旧顶，续伦理
function land3(db) {
  return landPathCore(db, 'a', { segs: [seg(T2), seg(T3)], tiers: ['ethical', 'psychological'], hang: true })
}
function mkRoot(db) {
  const r = db.prepare(`INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at)
    VALUES(?,?,?,'root',?,?,1,'active',?)`).run('int_root', 'a', ROOT, '2026-12-02', '2026-12-02', '2026-12-02')
  return r
}

let pass = 0
function test(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name) } catch (e) { console.log('FAIL ' + name + '：' + e.message); process.exitCode = 1 }
}

test('第一版一层：落，但不挂', () => {
  const db = mk()
  const out = land1(db)
  assert.equal(out.ok, true)
  assert.equal(n(db), 1)
  assert.equal(parentOf(db, T1), null)
})

test('第二版续心理：落，不挂', () => {
  const db = mk()
  land1(db); land2(db)
  assert.equal(n(db), 2)
  assert.equal(parentOf(db, T2), null)
})

test('第三版续伦理：落，还是不挂', () => {
  const db = mk()
  land1(db); land2(db); land3(db)
  assert.equal(n(db), 3)
  assert.equal(parentOf(db, T3), null)
})

test('三层齐了，收口自动挂树', () => {
  const db = mk()
  mkRoot(db)
  land1(db); land2(db); land3(db)
  assert.equal(parentOf(db, T3), 'int_root', '三层齐了应该自动挂树')
})

test('关掉 auto-hang：推完不挂，留给单独一版', () => {
  const db = mk()
  mkRoot(db)
  db.prepare('INSERT INTO agent_params(agent_id,key,value) VALUES(?,?,?)').run('a', 'intent.stage.auto-hang', 'off')
  land1(db); land2(db); land3(db)
  assert.equal(parentOf(db, T3), null, '关掉开关就不该自动挂')
})

test('只有两层就收口挂树：被拒', () => {
  const db = mk()
  mkRoot(db)
  land1(db); land2(db)
  const r = hangChain(db, 'a', { leafId: idOf(db, T1), parentId: 'int_root' })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'tier-incomplete')
  assert.equal(parentOf(db, T2), null)
})

test('四层形状：每层 1~3 条都行', () => {
  assert.equal(layerShapeVerdict(['physical']).ok, false, '只写一层不够')
  assert.equal(layerShapeVerdict(['physical', 'psychological']).ok, false, '两层不够')
  assert.equal(layerShapeVerdict(['physical', 'psychological', 'ethical']).ok, true)
  assert.equal(layerShapeVerdict(['physical', 'physical', 'physical', 'psychological', 'psychological', 'ethical']).ok, true)
  assert.equal(layerShapeVerdict(['physical', 'physical', 'physical', 'physical', 'psychological', 'ethical']).ok, false, '物理层 4 条超了')
})

test('四层形状：缺伦理层拒', () => {
  const v = layerShapeVerdict(['physical', 'psychological'])
  assert.equal(v.ok, false)
  assert.equal(v.reason, 'layer-empty')
  assert.equal(v.layer, 'ethical')
})

test('四层形状：跳层、倒回都拒', () => {
  assert.equal(layerShapeVerdict(['physical', 'ethical']).reason, 'layer-jump')
  assert.equal(layerShapeVerdict(['psychological', 'physical']).reason, 'layer-backward')
})

test('挂树时某层 4 条：被拒', () => {
  const db = mk()
  mkRoot(db)
  const ins = (id, text, tier, anchor) => db.prepare('INSERT INTO intent(id,agent_id,text,anchor,tier,first_at,last_at,hits,status,created_at) VALUES(?,?,?,?,?,\'x\',\'x\',1,\'active\',\'x\')').run(id, 'a', text, anchor, tier)
  const edge = (c, p) => db.prepare("INSERT INTO intent_edge(child_id,parent_id,kind,created_at) VALUES(?,?,'main','x')").run(c, p)
  ins('p1', '物理一', 'physical', 'work')
  ins('p2', '物理二', 'physical', 'self')
  ins('p3', '物理三', 'physical', 'self')
  ins('p4', '物理四', 'physical', 'self')
  ins('ps', '心理一', 'psychological', 'self')
  ins('pe', '伦理一', 'ethical', 'self')
  edge('p1', 'p2'); edge('p2', 'p3'); edge('p3', 'p4'); edge('p4', 'ps'); edge('ps', 'pe')
  const r = hangChain(db, 'a', { leafId: 'p1', parentId: 'int_root' })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'layer-too-many')
})

test('库里已有一条开放链：再新起一条拒', () => {
  const db = mk()
  land1(db)
  assert.throws(() => landPathCore(db, 'a', {
    segs: [seg('另一条全新的物理事')],
    tiers: ['physical'],
    hang: true,
  }), /chain-open-exists:上午把这三件事做完/)
  assert.equal(n(db), 1, '被拒之后一条都不该多')
})

test('接着那条链顶往上写：过', () => {
  const db = mk()
  land1(db)
  const out = landPathCore(db, 'a', {
    segs: [seg(T1), seg(T2)],
    tiers: ['psychological', 'physical'],
    hang: true,
  })
  assert.equal(out.ok, true)
  assert.equal(parentOf(db, T2), null)
  assert.equal(parentOf(db, T1), idOf(db, T2))
})

test('写作要求带档名、但不给例子', () => {
  for (const b of LAYER_BRIEF) {
    assert.equal(/比如|例如|示例|譬如/.test(b), false, '不许给例子：' + b)
  }
  assert.ok(LAYER_BRIEF[0].includes('物理层'))
  assert.ok(LAYER_BRIEF[1].includes('心理层'))
  assert.ok(LAYER_BRIEF[2].includes('伦理层'))
})

test('每层要求取得到，越界兜到最后一层', () => {
  assert.ok(layerBriefOf(0).includes('具体事'))
  assert.ok(layerBriefOf(1).includes('一段时间'))
  assert.ok(layerBriefOf(2).includes('还在不在'))
  assert.equal(layerBriefOf(9), LAYER_BRIEF[3])
})

test('nextLayerStep：空库第 0 层，落一层变 1，三层后到 3', () => {
  const db = mk()
  assert.equal(nextLayerStep(db, 'a').index, 0)
  land1(db)
  assert.equal(nextLayerStep(db, 'a').index, 1)
  land2(db)
  assert.equal(nextLayerStep(db, 'a').index, 2)
  land3(db)
  assert.equal(nextLayerStep(db, 'a').index, 3)
})

console.log('\n通过 ' + pass + ' 项')
