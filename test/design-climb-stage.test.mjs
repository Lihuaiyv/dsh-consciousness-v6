/**
 * 动机库分阶段上推断言（2026-12-02）：一档一档往上，不回头、不跨档。
 *   1. 新链从物理起，一版只写物理的 1~3 层，判过
 *   2. 下一版只许从这条链的开放端（顶，没有主父）往上续一档：心理（1~3 层），判过
 *   3. 再下一版续伦理（1~3 层），判过
 *   4. 三档都写完，才许单独一版挂到终极（根）；挂根这一版不带新层
 *   5. 一版只写一档；不回头、不跨档；没判出档的不许上推
 * 开关：intent.tier=on 且 intent.stage 不是 off（默认开）。
 * 运行：node test/design-climb-stage.test.mjs
 */
import { DatabaseSync } from 'node:sqlite'
import { ensureMotivationSchema, rememberMotivationTurn, submitPlan } from '../src/modules/motivation.js'
import { ensureIntentSchema, landPathCore, stageVerdict, ANCHOR_TEXT } from '../src/modules/intent.js'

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
const T0 = '2026-12-02T00:00:00Z'

let seq = 0
function fresh({ stage = null } = {}) {
  const aid = 'sg' + (++seq)
  db.prepare("INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at,tier) VALUES(?,?,?,?,?,?,1,'active',?,NULL)")
    .run('root_' + aid, aid, ANCHOR_TEXT, 'root', T0, T0, T0)
  db.prepare('INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)').run(aid, 'intent.tier', '"on"', T0)
  if (stage) db.prepare('INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)').run(aid, 'intent.stage', JSON.stringify(stage), T0)
  return aid
}
function mk(aid, key, text, tier, parentKey) {
  db.prepare("INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at,tier) VALUES(?,?,?,?,?,?,1,'active',?,?)")
    .run(aid + key, aid, text, 'self', T0, T0, T0, tier)
  if (parentKey) db.prepare("INSERT INTO intent_edge(child_id,parent_id,kind,created_at) VALUES(?,?, 'main', ?)").run(aid + key, aid + parentKey, T0)
}
const seg = (text, tier, root) => ({ text, tier, root: !!root })
const V = (aid, segs, o) => stageVerdict(db, aid, segs, o)
const why = (r) => (r.ok ? 'ok' : r.reason)

// 近→远
// ===== 一、新链：从物理起，一版一档，1~3 层 =====
{
  const a = fresh()
  check('新链：物理 1 层 过', V(a, [seg('N物理一', P)]).ok)
  check('新链：物理 3 层 过', V(a, [seg('N物理一', P), seg('N物理二', P), seg('N物理三', P)]).ok)
  check('新链：物理第 4 层 tier-stack', why(V(a, [seg('N物理一', P), seg('N物理二', P), seg('N物理三', P), seg('N物理四', P)])) === 'tier-stack', V(a, [seg('N物理一', P), seg('N物理二', P), seg('N物理三', P), seg('N物理四', P)]))
  check('新链：首版从心理起 tier-start', why(V(a, [seg('N心理一', S)])) === 'tier-start')
  check('新链：首版从伦理起 tier-start', why(V(a, [seg('N伦理一', E)])) === 'tier-start')
  check('一版混档（物理+心理）tier-mixed', why(V(a, [seg('N物理一', P), seg('N心理一', S)])) === 'tier-mixed')
  check('没判出档 tier-unjudged', why(V(a, [seg('N物理一', 'unknown')])) === 'tier-unjudged')
  check('档为空 tier-unjudged', why(V(a, [seg('N物理一', '')])) === 'tier-unjudged')
}

// ===== 二、续写：只许从开放端往上一档 =====
{
  const a = fresh()
  mk(a, 'p1', 'O物理一', P, 'p2')
  mk(a, 'p2', 'O物理二', P, null)
  check('续写：物理 → 再物理（第 3 层）过', V(a, [seg('O物理二', P), seg('O物理三', P)]).ok)
  check('续写：物理判过 → 心理 过', V(a, [seg('O物理二', P), seg('O心理一', S)]).ok)
  check('续写：旧物理顶 + 新心理两层 过（旧段不算混档）', V(a, [seg('O物理二', P), seg('O心理一', S), seg('O心理二', S)]).ok)
  check('续写：物理 → 伦理 跳档 tier-jump', why(V(a, [seg('O物理二', P), seg('O伦理一', E)])) === 'tier-jump')
  check('续写：旧段档以库为准（传错档不算数）', V(a, [seg('O物理二', E), seg('O心理一', S)]).ok)
}
{
  const a = fresh()
  mk(a, 'p1', 'O物理一', P, 'p2')
  mk(a, 'p2', 'O物理二', P, 'p3')
  mk(a, 'p3', 'O物理三', P, null)
  check('续写：物理已 3 层再写第 4 层 tier-stack', why(V(a, [seg('O物理三', P), seg('O物理四', P)])) === 'tier-stack')
  check('续写：物理已 3 层 → 心理 过', V(a, [seg('O物理三', P), seg('O心理一', S)]).ok)
}
{
  const a = fresh()
  mk(a, 'p1', 'O物理一', P, 'p2')
  mk(a, 'p2', 'O物理二', P, 's1')
  mk(a, 's1', 'O心理一', S, null)
  check('续写：心理 → 回头写物理 tier-backward', why(V(a, [seg('O心理一', S), seg('O新物理', P)])) === 'tier-backward')
  check('续写：心理 → 伦理 过', V(a, [seg('O心理一', S), seg('O伦理一', E)]).ok)
}
{
  const a = fresh()
  mk(a, 'p1', 'O物理一', P, 's1')
  mk(a, 's1', 'O心理一', S, 'x1')
  mk(a, 'x1', 'O别的上层', S, null)
  check('续写：旧顶已有主父（不是开放端）tier-not-open', why(V(a, [seg('O心理一', S), seg('O伦理一', E)])) === 'tier-not-open')
}

// ===== 三、挂根：三档写完才许，单独一版 =====
{
  const a = fresh()
  mk(a, 'p1', 'R物理一', P, 's1')
  mk(a, 's1', 'R心理一', S, 'e1')
  mk(a, 'e1', 'R伦理一', E, null)
  const root = seg(ANCHOR_TEXT, E, true)
  check('挂根：三档齐，单独一版 过', V(a, [seg('R伦理一', E), root]).ok, V(a, [seg('R伦理一', E), root]))
  check('挂根：这一版带新层 tier-root-alone', why(V(a, [seg('R伦理一', E), seg('R伦理二', E), root])) === 'tier-root-alone')
  check('挂根：写全链（旧段）再接根 过', V(a, [seg('R物理一', P), seg('R心理一', S), seg('R伦理一', E), root]).ok)
}
{
  const a = fresh()
  mk(a, 'p1', 'R物理一', P, 's1')
  mk(a, 's1', 'R心理一', S, null)
  check('挂根：只有物理+心理 tier-incomplete', why(V(a, [seg('R心理一', S), seg(ANCHOR_TEXT, E, true)])) === 'tier-incomplete')
}
{
  const a = fresh()
  mk(a, 's1', 'R心理一', S, 'e1')
  mk(a, 'e1', 'R伦理一', E, null)
  check('挂根：缺物理 tier-incomplete', why(V(a, [seg('R伦理一', E), seg(ANCHOR_TEXT, E, true)])) === 'tier-incomplete')
}
{
  const a = fresh()
  check('挂根：没有任何旧层，直接写根 tier-incomplete', why(V(a, [seg(ANCHOR_TEXT, E, true)])) === 'tier-incomplete')
}

// ===== 四、落树：一档一档走，顶最后才挂 =====
function land(aid, segs, tiers) {
  try {
    db.exec('BEGIN')
    const out = landPathCore(db, aid, { segs, tiers, hang: true })
    db.exec('COMMIT')
    return { out, err: null }
  } catch (e) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    return { out: null, err: String((e && e.message) || e) }
  }
}
const n = (aid, text) => db.prepare('SELECT * FROM intent WHERE agent_id=? AND text=?').get(aid, text)
const par = (id) => { const r = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(id); return r ? r.parent_id : null }
const c = (text, pick) => ({ text, pick: pick || 'child' })
{
  const a = fresh()
  // 版 1：物理两层（近→远 [P1,P2]；tiers 远→近）
  const r1 = land(a, [c('W物理一'), c('W物理二', 'new')], [P, P])
  check('版1 物理两层落下', r1.err === null && n(a, 'W物理一').tier === P && par(n(a, 'W物理一').id) === n(a, 'W物理二').id, r1.err)
  // 版 2：从开放端 W物理二 往上续心理
  const r2 = land(a, [c('W物理二', 'child'), c('W心理一', 'new')], [S, P])
  check('版2 心理接在物理顶上', r2.err === null && par(n(a, 'W物理二').id) === n(a, 'W心理一').id, r2.err)
  // 一口气越档：版 3 想直接到伦理之上写根——还没有伦理层
  const bad = land(a, [c('W心理一', 'child'), c(ANCHOR_TEXT, 'root')], [E, S])
  check('版3 心理之后不写伦理就挂根被拒', bad.err === 'tier-incomplete', bad.err)
  check('被拒后心理顶仍是开放端', par(n(a, 'W心理一').id) === null)
  const r3 = land(a, [c('W心理一', 'child'), c('W伦理一', 'new')], [E, S])
  check('版3 伦理接在心理顶上', r3.err === null && par(n(a, 'W心理一').id) === n(a, 'W伦理一').id, r3.err)
  // 2026-12-02：三层齐（推到终点）收口这一版就自动挂树，不再需要单独一版带根。
  check('伦理写完、三层齐：收口自动挂树', par(n(a, 'W伦理一').id) === 'root_' + a)
  const rootNode = db.prepare('SELECT tier FROM intent WHERE id=?').get('root_' + a)
  check('根仍不带档', rootNode && !rootNode.tier)
}
{
  const a = fresh()
  const r = land(a, [c('X物理一'), c('X心理一'), c('X伦理一'), c(ANCHOR_TEXT, 'root')], [E, E, S, P])
  check('一口气写完四层被拒（挂根这一版不许带新层）', r.err === 'tier-root-alone', r.err)
  const r0 = land(fresh(), [c('X物理一'), c('X心理一'), c('X伦理一')], [E, S, P])
  check('一口气写三档被拒（一版只许一档）', r0.err === 'tier-mixed', r0.err)
}
{
  const a = fresh({ stage: 'off' })
  const r = land(a, [c('Y物理一'), c('Y心理一'), c('Y伦理一'), c(ANCHOR_TEXT, 'root')], [E, E, S, P])
  check('intent.stage=off：回到整条检查（一口气写完能过）', r.err === null, r.err)
}

// ===== 五、提交（submitPlan）放宽：分阶段下一版可以只写 1 层 =====
function sub(aid, turnId, items, extra) {
  rememberMotivationTurn(aid, { turnId, text: '分阶段', step: 0, sessionId: 's' + turnId })
  return submitPlan(db, aid, { sessionId: 's' + turnId, motive: '分阶段上推：一档一档往上写，写完一档判过再写下一档', source: 'user', items, climbMode: 'off', landMode: 'write', ...extra })
}
{
  const a = fresh()
  const r = sub(a, 'u1', [{ id: 'k1', text: '写一层物理', done: false }], { path: [{ text: 'U物理一层在这', pick: 'new' }], tiers: [P], stageMode: 'on' })
  check('分阶段：一版只写 1 层 new 能交', r.ok === true, r.reason)
  const a2 = fresh()
  const r2 = sub(a2, 'u2', [{ id: 'k1', text: '写一层物理', done: false }], { path: [{ text: 'U物理一层在这', pick: 'new' }], tiers: [P], stageMode: 'off' })
  check('不分阶段：单句 new 仍然 path-too-flat', r2.ok === false && /path-too-flat/.test(String(r2.reason)), r2.reason)
}

console.log(`\n通过 ${pass} / ${pass + fail}`)
if (fail) process.exitCode = 1
