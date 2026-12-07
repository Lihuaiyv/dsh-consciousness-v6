/**
 * 动机库上推链断言（2026-12-02）：分档推进，每一档判过才往上。
 * 规则来自 docs/功能/7-记忆统一-v2-主线/设计-动机分层与分桶-2026-11-30.md（三档善 + 硬规则）
 * 与 改动-动机库上推闸门-2026-12-02.md：
 *   1. 物理层写 1~3 层，判过才许上推心理层（同档最多三层，第四层拒）
 *   2. 心理层判过才许到伦理层（不许跳档、不许倒回）
 *   3. 三档（物理 / 心理 / 伦理）各至少一层，才许挂到终极（根）；根自己不算伦理层
 *   4. 判不出档（unknown）的新段不许上推
 *   5. 所有进根的口（显式 root 段 / 自动挂根 / 收口 hangChain）同一把尺
 *   6. 收口落树（intent.land.mode=close）时，写版判好的档要跟着草稿走到落树，不能丢
 * 运行：node test/design-climb-chain.test.mjs
 */
import { DatabaseSync } from 'node:sqlite'
import { ensureMotivationSchema, rememberMotivationTurn, submitPlan } from '../src/modules/motivation.js'
import { ensureIntentSchema, landPathCore, hangChain, ANCHOR_TEXT } from '../src/modules/intent.js'
import { climbTierVerdict } from '../src/modules/intent_tier.js'

const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE events(id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL)`)
db.exec('CREATE TABLE flags(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
db.exec('CREATE TABLE agent_params(agent_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(agent_id,key))')
ensureMotivationSchema(db)
ensureIntentSchema(db)

let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass++; console.log('PASS ' + name) } else { fail++; console.log('FAIL ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 300))) }
}

const P = 'physical'
const S = 'psychological'
const E = 'ethical'
const near = (t, p) => ({ text: t, pick: p || 'child' })
const ROOT = near(ANCHOR_TEXT, 'root')

let seq = 0
/** 每个用例一个新 agent，自带一个根；tierOn=true 时把 intent.tier 开成 on。 */
function fresh({ tierOn = true } = {}) {
  const aid = 'ag' + (++seq)
  db.prepare("INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at,tier) VALUES(?,?,?,?,?,?,1,'active',?,NULL)")
    .run('root_' + aid, aid, ANCHOR_TEXT, 'root', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z')
  if (tierOn) db.prepare('INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)').run(aid, 'intent.tier', '"on"', '2026-12-02T00:00:00Z')
  // 本文件测的是「整条链一次检查」的口径（intent.stage=off）；分阶段口径见 design-climb-stage.test.mjs
  if (tierOn) db.prepare('INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)').run(aid, 'intent.stage', '"off"', '2026-12-02T00:00:00Z')
  return aid
}
function land(aid, segs, tiers, hang = true) {
  try {
    db.exec('BEGIN')
    const out = landPathCore(db, aid, { segs, tiers, hang })
    db.exec('COMMIT')
    return { out, err: null }
  } catch (e) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    return { out: null, err: String((e && e.message) || e) }
  }
}
const nodeBy = (aid, text) => db.prepare('SELECT * FROM intent WHERE agent_id=? AND text=?').get(aid, text)
const mainParent = (id) => { const r = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(id); return r ? r.parent_id : null }
const evCount = (aid, type) => db.prepare('SELECT COUNT(*) n FROM events WHERE agent_id=? AND type=?').get(aid, type).n
// tiers 一律按 topDown（远→近）给，和 landPathCore 约定一致。

// ===== 纯判：climbTierVerdict =====
{
  const v = (seqArr, o) => climbTierVerdict(seqArr, o)
  const f = (tier, extra) => ({ tier, fresh: true, root: false, ...(extra || {}) })
  check('纯判 物理一层→心理一层 过', v([f(S), f(P)], {}).ok)
  check('纯判 物理四层 tier-stack', v([f(P), f(P), f(P), f(P)], {}).reason === 'tier-stack')
  check('纯判 物理三层 过', v([f(P), f(P), f(P)], {}).ok)
  check('纯判 物理→伦理 tier-jump', v([f(E), f(P)], {}).reason === 'tier-jump')
  check('纯判 心理掉回物理再上 tier-backward', v([f(S), f(P), f(S)], {}).reason === 'tier-backward')
  check('纯判 新段 unknown tier-unjudged', v([f(S), f('unknown')], {}).reason === 'tier-unjudged')
  check('纯判 旧段 unknown 放行（只断开比较）', v([f(E), f('', { fresh: false }), f(P)], {}).ok)
  check('纯判 要挂根：根算伦理也缺伦理层 tier-incomplete',
    v([f(E, { root: true }), f(S), f(P)], { wantRoot: true }).reason === 'tier-incomplete')
  check('纯判 要挂根：三档齐 过', v([f(E, { root: true }), f(E), f(S), f(P)], { wantRoot: true }).ok)
  check('纯判 根不占同档层数（三层伦理+根不报 stack）', v([f(E, { root: true }), f(E), f(E), f(S), f(P)], { wantRoot: true }).ok)
}

// ===== 显式 root 段 =====
{
  const a = fresh()
  const r = land(a, [near('T物理一'), near('T心理一'), near('T伦理一'), ROOT], [E, E, S, P])
  check('物理→心理→伦理→根 过', r.err === null, r.err)
}
{
  const a = fresh()
  const r = land(a, [near('T物理一'), near('T心理一'), ROOT], [E, S, P])
  check('缺伦理层挂根被拒（根被判伦理也不算）tier-incomplete', r.err === 'tier-incomplete', r.err)
  check('被拒后一个节点都没落', !nodeBy(a, 'T物理一'))
}
{
  const a = fresh()
  const r = land(a, [near('T心理一'), near('T伦理一'), ROOT], [E, E, S])
  check('缺物理层挂根被拒 tier-incomplete', r.err === 'tier-incomplete', r.err)
}
{
  const a = fresh()
  const r = land(a, [near('T物理一'), near('T伦理一'), ROOT], [E, E, P])
  check('物理直接到伦理被拒 tier-jump', r.err === 'tier-jump', r.err)
}
{
  const a = fresh()
  const r = land(a, [near('T物理一'), near('T物理二'), near('T物理三'), near('T心理一'), near('T伦理一'), ROOT], [E, E, S, P, P, P])
  check('物理三层→心理→伦理→根 过', r.err === null, r.err)
}
{
  const a = fresh()
  const r = land(a, [near('T物理一'), near('T物理二'), near('T物理三'), near('T物理四')], [P, P, P, P])
  check('物理第四层被拒 tier-stack', r.err === 'tier-stack', r.err)
}
{
  const a = fresh()
  const r = land(a, [near('T物理一'), near('T心理一')], [S, 'unknown'])
  check('新段没判出档不许上推 tier-unjudged', r.err === 'tier-unjudged', r.err)
}
{
  const a = fresh()
  const r = land(a, [near('T物理一'), near('T心理一'), near('T物理二')], [P, S, P])
  check('心理判过之后掉回物理被拒 tier-backward', r.err === 'tier-backward', r.err)
}
{
  const a = fresh()
  const r = land(a, [near('T物理一'), near('T心理一'), near('T伦理一'), ROOT], null)
  check('开关 on 且没带档：挂根被拒（判层没给档不许上推）', r.err === 'tier-unjudged' || r.err === 'tier-incomplete', r.err)
}
{
  const a = fresh({ tierOn: false })
  const r = land(a, [near('T物理一'), near('T心理一'), near('T伦理一'), ROOT], null)
  check('开关不是 on：旧行为照旧（不判不拦）', r.err === null, r.err)
}

// ===== 自动挂根（顶段没写根那句）=====
{
  const a = fresh()
  const r = land(a, [near('T物理一'), near('T心理一'), near('T伦理一')], [E, S, P])
  const top = nodeBy(a, 'T伦理一')
  check('三档齐、没写根段：伦理层自动挂到根', r.err === null && top && mainParent(top.id) === 'root_' + a, { err: r.err, p: top && mainParent(top.id) })
}
{
  const a = fresh()
  const r = land(a, [near('T物理一'), near('T心理一')], [S, P])
  const top = nodeBy(a, 'T心理一')
  check('缺伦理、没写根段：不挂根', r.err === null && top && mainParent(top.id) === null, { err: r.err, p: top && mainParent(top.id) })
  check('不挂根时记一笔 intent.tier.open', evCount(a, 'intent.tier.open') === 1)
}
{
  const a = fresh({ tierOn: false })
  const r = land(a, [near('T物理一'), near('T心理一')], null)
  const top = nodeBy(a, 'T心理一')
  check('开关不是 on：自动挂根保持旧行为', r.err === null && top && mainParent(top.id) === 'root_' + a, { err: r.err, p: top && mainParent(top.id) })
}

// ===== 收口 hangChain =====
function mkNode(aid, id, text, tier, parent) {
  db.prepare("INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at,tier) VALUES(?,?,?,?,?,?,1,'active',?,?)")
    .run(id, aid, text, 'self', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z', tier)
  if (parent) db.prepare("INSERT INTO intent_edge(child_id,parent_id,kind,created_at) VALUES(?,?, 'main', ?)").run(id, parent, '2026-12-02T00:00:00Z')
}
{
  const a = fresh()
  mkNode(a, a + '_p', 'H物理一', P, a + '_s')
  mkNode(a, a + '_s', 'H心理一', S, null)
  const r = hangChain(db, a, { leafId: a + '_p', parentId: 'root_' + a })
  check('收口：缺伦理的链直接挂根被拒 tier-incomplete', r.ok === false && r.reason === 'tier-incomplete', r)
  check('被拒后链顶仍没有主父', mainParent(a + '_s') === null)
}
{
  const a = fresh()
  mkNode(a, a + '_p', 'H物理一', P, a + '_s')
  mkNode(a, a + '_s', 'H心理一', S, a + '_e')
  mkNode(a, a + '_e', 'H伦理一', E, null)
  const r = hangChain(db, a, { leafId: a + '_p', parentId: 'root_' + a })
  check('收口：三档齐的链挂根 过', r.ok === true && mainParent(a + '_e') === 'root_' + a, r)
}
{
  // 物理链接在一条已经通根、且自己三档齐的旧线（心理→伦理→根）下面：整条路径三档齐，放行
  const a = fresh()
  mkNode(a, a + '_e', 'H伦理一', E, 'root_' + a)
  mkNode(a, a + '_s', 'H心理一', S, a + '_e')
  mkNode(a, a + '_p', 'H物理一', P, null)
  const r = hangChain(db, a, { leafId: a + '_p', parentId: a + '_s' })
  check('收口：接到已通根的旧线下，整条路径三档齐 过', r.ok === true, r)
}
{
  // 接到通根但自己不齐的旧线（物理→根，缺心理伦理）：整条路径不齐，拒
  const a = fresh()
  mkNode(a, a + '_q', 'H旧物理线', P, 'root_' + a)
  mkNode(a, a + '_p', 'H物理一', P, null)
  const r = hangChain(db, a, { leafId: a + '_p', parentId: a + '_q' })
  check('收口：接到通根但不齐的旧线下被拒 tier-incomplete', r.ok === false && r.reason === 'tier-incomplete', r)
}
{
  // 接到没通根的节点下：只查档序，不要求三档齐
  const a = fresh()
  mkNode(a, a + '_s', 'H心理一', S, null)
  mkNode(a, a + '_p', 'H物理一', P, null)
  const r = hangChain(db, a, { leafId: a + '_p', parentId: a + '_s' })
  check('收口：接到没通根的节点下 过（不要求三档齐）', r.ok === true, r)
}
{
  const a = fresh({ tierOn: false })
  mkNode(a, a + '_p', 'H物理一', P, a + '_s')
  mkNode(a, a + '_s', 'H心理一', S, null)
  const r = hangChain(db, a, { leafId: a + '_p', parentId: 'root_' + a })
  check('收口：开关不是 on 时旧行为照旧', r.ok === true, r)
}

// ===== 收口落树（land.mode=close）：写版判好的档要走到落树 =====
function closeFlow(aid, turnId, path, tiers, { tierWith = true } = {}) {
  rememberMotivationTurn(aid, { turnId, text: '上推链断言', step: 0, sessionId: 's' + turnId })
  const v1 = submitPlan(db, aid, {
    sessionId: 's' + turnId, motive: '把档一路带到落树', source: 'user',
    items: [{ id: 'i' + turnId, text: '写版先交草稿', done: false, talk: true }],
    path, tiers: tierWith ? tiers : null, climbMode: 'off', landMode: 'close',
  })
  const v2 = submitPlan(db, aid, {
    sessionId: 's' + turnId, motive: '同前', source: 'user',
    items: [{ id: 'i' + turnId, text: '写版先交草稿', done: true, talk: true }],
    close: true, climbMode: 'off', landMode: 'close',
  })
  return { v1, v2 }
}
{
  const a = fresh()
  const { v1, v2 } = closeFlow(a, 'tc1',
    [near('C物理一'), near('C心理一'), near('C伦理一'), ROOT], [E, E, S, P])
  const n = nodeBy(a, 'C心理一')
  const top = nodeBy(a, 'C伦理一')
  check('收口落树：写版草稿带档，落树后节点有档', v1.ok && v2.ok && n && n.tier === S && nodeBy(a, 'C物理一').tier === P, { v1: v1.reason, v2: v2.reason, tier: n && n.tier })
  check('收口落树：三档齐挂到根', top && mainParent(top.id) === 'root_' + a, { p: top && mainParent(top.id) })
  const root = db.prepare("SELECT tier FROM intent WHERE id=?").get('root_' + a)
  check('收口落树：根仍然不带档', root && !root.tier, root)
}
{
  const a = fresh()
  const { v1, v2 } = closeFlow(a, 'tc2',
    [near('D物理一'), near('D心理一'), ROOT], [E, S, P])
  check('收口落树：缺伦理挂根被拒', v1.ok && !v2.ok && /tier-incomplete/.test(String(v2.reason)), { v1: v1.reason, v2: v2.reason })
  check('被拒后不留半截节点', !nodeBy(a, 'D物理一'))
}
{
  const a = fresh()
  const { v1, v2 } = closeFlow(a, 'tc3',
    [near('F物理一'), near('F心理一'), near('F伦理一'), ROOT], null, { tierWith: false })
  check('收口落树：开关 on 但草稿没档，挂根被拒（判过才许上推）', v1.ok && !v2.ok, { v1: v1.reason, v2: v2.reason })
}

console.log(`\n通过 ${pass} / ${pass + fail}`)
if (fail) process.exitCode = 1
