/**
 * 一条路 · 一步式入口（2026-12-03，目标：把动机树的写入收成一条路）。
 * 入口只要两样：这轮做了哪件事（一句话）+ 接在哪（上一条 / 新链 / 树）。
 * 不再要求写的人填 pick / why / 段数 / same / carry。
 * 现在还没有这个入口，这批断言应该是红的。
 * 运行：node test/design-one-entry.test.mjs
 */
import { DatabaseSync } from 'node:sqlite'
import { ensureMotivationSchema, rememberMotivationTurn } from '../src/modules/motivation.js'
import { ensureIntentSchema, ANCHOR_TEXT, stageGateOn } from '../src/modules/intent.js'
import { createActionTools } from '../src/modules/actions/index.js'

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

// 假模型：按句子里的字样回档
const fakeModel = {
  async complete(req) {
    const lines = String(req.text || '').split('\n').map((l) => l.match(/^(\d+)\.\s*(.+)$/)).filter(Boolean)
    return JSON.stringify({
      tiers: lines.map((m) => ({
        i: Number(m[1]),
        tier: /伦理/.test(m[2]) ? 'ethical' : /心理/.test(m[2]) ? 'psychological' : /物理/.test(m[2]) ? 'physical' : 'unknown',
      })),
    })
  },
}

let aid = 'oe0'
let seq = 0
const tools = createActionTools({ getDb: () => db, getAgentId: () => aid, getModel: () => fakeModel })
const planNote = tools.find((t) => t.name === 'plan_note')

function newAgent() {
  aid = 'oe' + (++seq)
  const T0 = '2026-12-03T00:00:00Z'
  db.prepare("INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at,tier) VALUES(?,?,?,?,?,?,1,'active',?,NULL)")
    .run('root_' + aid, aid, ANCHOR_TEXT, 'root', T0, T0, T0)
  for (const [k, v] of [['intent.tier', '"on"'], ['intent.land.mode', '"on"']]) {
    db.prepare('INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)').run(aid, k, v, T0)
  }
}
const SESS = 'sess'
let turn = 0
function call(args) { return planNote.execute(args, { agent: { id: SESS } }) }
function startTurn() { rememberMotivationTurn(aid, { turnId: 'oe' + (++turn), text: '一步式入口', step: 0, sessionId: SESS }) }
const base = (extra) => ({
  motive: '试试一步式入口能不能一路走下去', source: 'user',
  items: [{ id: 'k1', text: '交一句话看它落在哪', done: true, talk: true }],
  close: true,
  ...extra,
})
const node = (text) => db.prepare('SELECT * FROM intent WHERE agent_id=? AND text=?').get(aid, text)
const parentOf = (text) => {
  const n = node(text)
  if (!n) return null
  const r = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(n.id)
  return r ? r.parent_id : null
}

// ===== 1. 一句话 + 去处（新链）：不需要 pick、why =====
{
  newAgent(); startTurn()
  const r = await call(base({ step: { text: '物理我说这周把门修好了', at: 'new' } }))
  check('一步式新链：不带 pick/why 也能交', r && r.ok === true, r)
  check('一步式新链：句子落进树里', !!node('物理我说这周把门修好了'))
}

// ===== 2. 一句话 + 去处（接上一条）：自动接在上一条下面 =====
{
  newAgent(); startTurn()
  await call(base({ step: { text: '物理我说这周把门修好了', at: 'new' } }))
  startTurn()
  const r = await call(base({ step: { text: '心理我说这阵子心是定的', at: 'top' } }))
  check('一步式接上一条：能交', r && r.ok === true, r)
  console.log('DEBUG nodes:', JSON.stringify(db.prepare('SELECT text,tier,status FROM intent WHERE agent_id=?').all(aid)))
  check('一步式接上一条：挂在上一条上面', parentOf('物理我说这周把门修好了') === (node('心理我说这阵子心是定的') || {}).id, parentOf('物理我说这周把门修好了'))
}

// ===== 3. 一句话 + 去处（挂树）：三档齐才挂 =====
{
  newAgent(); startTurn()
  await call(base({ step: { text: '物理我说这周把门修好了', at: 'new' } }))
  startTurn()
  await call(base({ step: { text: '心理我说这阵子心是定的', at: 'top' } }))
  startTurn()
  const r3 = await call(base({ step: { text: '伦理这些做成了，下一个我还认这个我', at: 'top' } }))
  check('一步式接上一条（第三层）：能交', r3 && r3.ok === true, r3)
  startTurn()
  console.log('DEBUG3 tiers:', JSON.stringify(db.prepare("SELECT payload FROM events WHERE agent_id=? AND type='intent.tier'").all(aid).map((r) => JSON.parse(r.payload))))
  const r = await call(base({ step: { at: 'tree' }, close: true, items: [{ id: 'k1', text: '交一句话看它落在哪', done: true, talk: true }] }))
  check('一步式挂树：能交', r && r.ok === true, r)
  const root = db.prepare('SELECT id FROM intent WHERE agent_id=? AND anchor=?').get(aid, 'root')
  const top = node('伦理这些做成了，下一个我还认这个我')
  check('一步式挂树：链接到了树上', top && parentOf('伦理这些做成了，下一个我还认这个我') === root.id, { top: !!top, parent: parentOf('伦理这些做成了，下一个我还认这个我') })
}

// ===== 5. 不选去处：连交两句，第二句自动接在第一句下面 =====
{
  newAgent(); startTurn()
  const r1 = await call(base({ step: { text: '物理不选去处先交一句' } }))
  check('不填 at 也能交（第一条）', r1 && r1.ok === true, r1)
  startTurn()
  const r2 = await call(base({ step: { text: '心理不选去处再交一句' } }))
  check('不填 at 也能交（第二条）', r2 && r2.ok === true, r2)
  check('第二条自动接在第一条上面', parentOf('物理不选去处先交一句') === (node('心理不选去处再交一句') || {}).id, parentOf('物理不选去处先交一句'))
}

// ===== 4. 老写法（一次写一串）已经不存在：传了等于没传，不会落节点 =====
{
  newAgent(); startTurn()
  const r = await call(base({ path: [{ text: '物理旧写法这两层', pick: 'new', why: '旧路要写清楚这一层答了什么' }], close: false }))
  check('老写法传了等于没传（不落节点）', r && r.ok === true && !node('物理旧写法这两层'), r)
}

// ===== 6. 用 step 交的版本不带 legacy（它不是老路）=====
{
  newAgent(); startTurn()
  const r = await call(base({ step: { text: '物理用新写法交一句' } }))
  check('新写法回执不带 legacy', r && r.ok === true && !r.legacy, r)
}

// ===== 7. 总闸：entry=one 时判层固定开，不用再配 intent.tier =====
{
  newAgent()
  db.prepare('INSERT OR REPLACE INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)').run(aid, 'intent.tier', '"off"', '2026-12-03T00:00:00Z')
  db.prepare('INSERT OR REPLACE INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)').run(aid, 'intent.entry', '"one"', '2026-12-03T00:00:00Z')
  check('总闸 one：tier=off 也照样开判层', stageGateOn(db, aid) === true, stageGateOn(db, aid))
}

// ===== 8. 不设总闸 / legacy：回到老行为（tier=off 就不开）=====
{
  newAgent()
  db.prepare('INSERT OR REPLACE INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)').run(aid, 'intent.tier', '"off"', '2026-12-03T00:00:00Z')
  check('不设总闸：tier=off 就不开（不把现网带翻）', stageGateOn(db, aid) === false, stageGateOn(db, aid))
}

if (fail) process.exitCode = 1
