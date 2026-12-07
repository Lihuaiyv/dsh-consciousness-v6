/**
 * 三个工具分开（2026-12-03，按主人规则重写）。
 * plan_note 只管这轮做什么（可以带上 chain）；climb_chain 交链，插件只叫判官；
 * hang_chain 只做挂树——三层不齐不挂，说清缺什么，不再自己补句子。
 */
import { DatabaseSync } from 'node:sqlite'
import { ensureMotivationSchema, rememberMotivationTurn } from '../src/modules/motivation.js'
import { ensureIntentSchema, ANCHOR_TEXT } from '../src/modules/intent.js'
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

const fakeModel = {
  async complete(req) {
    const text = String(req.text || '')
    if (/上推/.test(text)) return '是\n上一句是为了下一句'
    if (/是不是/.test(text)) return '是\n对得上'
    return ''
  },
}

const THREE = [
  { text: '上午十点把第三列那扇门的合页换了三个螺丝', tier: 'physical' },
  { text: '这一周每天都在改同一扇门，改到第三天不烦了', tier: 'psychological' },
  { text: '这条线是我自己认的，下一个我接着走不用问为什么', tier: 'ethical' },
]

let aid = 'tt0'
let seq = 0
const tools = createActionTools({ getDb: () => db, getAgentId: () => aid, getModel: () => fakeModel })
const byName = (n) => tools.find((t) => t.name === n)
const planNote = byName('plan_note')

function newAgent() {
  aid = 'tt' + (++seq)
  const T0 = '2026-12-03T00:00:00Z'
  db.prepare("INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at,tier) VALUES(?,?,?,?,?,?,1,'active',?,NULL)")
    .run('root_' + aid, aid, ANCHOR_TEXT, 'root', T0, T0, T0)
  for (const [k, v] of [['intent.tier', '"on"'], ['intent.land.mode', '"on"'], ['intent.entry', '"one"']]) {
    db.prepare('INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)').run(aid, k, v, T0)
  }
}
const SESS = 'sess'
let turn = 0
function startTurn() { rememberMotivationTurn(aid, { turnId: 'tt' + (++turn), text: '三工具', step: 0, sessionId: SESS }) }
const base = (extra) => ({
  motive: '试试三个工具各管各的，别互相抢活干', source: 'user',
  items: [{ id: 'k1', text: '交一句话看它推不推得动', done: true, talk: true }],
  ...extra,
})
const node = (text) => db.prepare('SELECT * FROM intent WHERE agent_id=? AND text=?').get(aid, text)
const parentOf = (text) => {
  const n = node(text)
  if (!n) return null
  const r = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(n.id)
  return r ? r.parent_id : null
}

// ===== 1. 三个工具都在 =====
check('有 climb_chain 这个工具', !!byName('climb_chain'))
check('有 hang_chain 这个工具', !!byName('hang_chain'))

// ===== 2. climb_chain：我给三层，它判完落下 =====
if (byName('climb_chain')) {
  newAgent(); startTurn()
  const r = await byName('climb_chain').execute({ chain: THREE }, { agent: { id: SESS } })
  const tiers = db.prepare('SELECT text,tier FROM intent WHERE agent_id=? AND tier IS NOT NULL').all(aid)
  check('我给的链一次落下三层', r && r.ok === true && tiers.length === 3, { ok: r && r.ok, tiers: tiers.map((x) => x.tier) })
  check('三层分别是物理心理伦理', ['physical', 'psychological', 'ethical'].every((t) => tiers.some((x) => x.tier === t)), tiers.map((x) => x.tier))
}

// ===== 3. plan_note 不管树：不传句子也能过 =====
{
  newAgent(); startTurn()
  const r = await planNote.execute(base({}), { agent: { id: SESS } })
  check('plan_note 只管动作也能过', r && r.ok === true, r)
}

// ===== 4. hang_chain 只做挂树：三层齐才挂 =====
if (byName('hang_chain')) {
  newAgent(); startTurn()
  await byName('climb_chain').execute({ chain: THREE }, { agent: { id: SESS } })
  const r = await byName('hang_chain').execute({}, { agent: { id: SESS } })
  check('挂树能成', r && r.ok === true, r)
  const root = db.prepare("SELECT id FROM intent WHERE agent_id=? AND anchor='root'").get(aid)
  check('链顶挂到了根上', parentOf(THREE[2].text) === root.id, { parent: parentOf(THREE[2].text) })
}

// ===== 5. 三层不齐：不挂，说清缺什么（不再自己补句子）=====
if (byName('hang_chain')) {
  newAgent(); startTurn()
  await byName('climb_chain').execute({ chain: THREE.slice(0, 1) }, { agent: { id: SESS } })
  const r = await byName('hang_chain').execute({}, { agent: { id: SESS } })
  check('不齐就不挂，说清缺什么', r && r.ok === false && /还没齐/.test(String(r.reason || '')), r)
  check('不齐时一个节点都没多出来', db.prepare('SELECT COUNT(*) n FROM intent WHERE agent_id=? AND tier IS NOT NULL').get(aid).n === 1)
}

console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项')
if (fail) process.exitCode = 1
