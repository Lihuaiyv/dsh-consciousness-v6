/**
 * 提交口 · 上推（2026-12-03 按主人规则重写）。
 *
 * 规则：句子由写的人在调用时直接给（chain），插件只叫判官逐句判；
 * 三层、一层 1-3 句、下一句必须是上一句的上推（层内层外都算）、判过才落、判不过打回。
 * 运行：node test/design-climb-actions.test.mjs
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

let modelMode = 'ok'
const fakeModel = {
  async complete(req) {
    if (modelMode === 'throw') throw new Error('model down')
    const text = String(req.text || '')
    if (/上推/.test(text)) {
      if (modelMode === 'noup') return '不是\n这两句不是一层推一层'
      return '是\n上一句是为了下一句'
    }
    if (/是不是/.test(text)) {
      if (modelMode === 'unknown') return '不知道'
      return '是\n理由：对得上'
    }
    return ''
  },
}

const SESS = 'sess-climb'
let aid = ''
const newAgent = () => {
  aid = 'a_' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6)
  const T0 = '2026-12-03T00:00:00Z'
  db.prepare("INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at,tier) VALUES(?,?,?,?,?,?,1,'active',?,NULL)")
    .run('root_' + aid, aid, ANCHOR_TEXT, 'root', T0, T0, T0)
  for (const [k, v] of [['intent.tier', '"on"'], ['intent.entry', '"one"']]) {
    db.prepare('INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)').run(aid, k, v, T0)
  }
}
const startTurn = () => {
  rememberMotivationTurn(aid, { turnId: 't_' + Math.random().toString(16).slice(2, 8), text: '这轮做事', step: 0, sessionId: SESS })
}
const tools = createActionTools({ getDb: () => db, getAgentId: () => aid, getModel: () => (modelMode === 'nomodel' ? null : fakeModel) })
const byName = (n) => tools.find((x) => x.name === n)
const parentOf = (t) => {
  const r = db.prepare('SELECT id FROM intent WHERE agent_id=? AND text=? LIMIT 1').get(aid, t)
  if (!r) return null
  const e = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(r.id)
  return e ? String(e.parent_id) : null
}
const THREE = [
  { text: '上午十点把第三列那扇门的合页换了三个螺丝', tier: 'physical' },
  { text: '下午把拆下来的旧合页扔了，工具归位', tier: 'physical' },
  { text: '这一周每天都在改同一扇门，改到第三天不烦了', tier: 'psychological' },
  { text: '这条线是我自己认的，下一个我接着走不用问为什么', tier: 'ethical' },
]

// ===== 1. 三层给齐：逐句判，判过才落 =====
{
  newAgent(); startTurn(); modelMode = 'ok'
  const r = await byName('climb_chain').execute({ chain: THREE }, { agent: { id: SESS } })
  const rows = db.prepare('SELECT text,tier FROM intent WHERE agent_id=? AND tier IS NOT NULL ORDER BY created_at').all(aid)
  check('句子由我给，判过都落了', r && r.ok === true && rows.length === 4, { r, n: rows.length })
  check('三层各带档', ['physical', 'psychological', 'ethical'].every((t) => rows.some((x) => x.tier === t)), rows.map((x) => x.tier))
  check('物理第一句挂在物理第二句下面', parentOf('上午十点把第三列那扇门的合页换了三个螺丝') === db.prepare('SELECT id FROM intent WHERE agent_id=? AND text=?').get(aid, '下午把拆下来的旧合页扔了，工具归位').id, parentOf('上午十点把第三列那扇门的合页换了三个螺丝'))
  check('物理第二句挂在心理下面', parentOf('下午把拆下来的旧合页扔了，工具归位') === db.prepare('SELECT id FROM intent WHERE agent_id=? AND text=?').get(aid, '这一周每天都在改同一扇门，改到第三天不烦了').id, parentOf('下午把拆下来的旧合页扔了，工具归位'))
  check('伦理顶上还没挂根（留给 hang_chain）', parentOf('这条线是我自己认的，下一个我接着走不用问为什么') === null)
}

// ===== 2. 判官说不是：打回，不落 =====
{
  newAgent(); startTurn(); modelMode = 'unknown'
  const r = await byName('climb_chain').execute({ chain: THREE }, { agent: { id: SESS } })
  const rows = db.prepare('SELECT text FROM intent WHERE agent_id=? AND tier IS NOT NULL').all(aid)
  check('判官答不清楚就打回', r && r.ok === false && r.bounce === true, r)
  check('打回那句不落链', rows.length === 0, rows)
  modelMode = 'ok'
}

// ===== 3. 上推判不过：也打回 =====
{
  newAgent(); startTurn(); modelMode = 'noup'
  const r = await byName('climb_chain').execute({ chain: THREE }, { agent: { id: SESS } })
  check('不是上一句的上推要打回', r && r.ok === false && r.bounce === true && /上推/.test(String(r.reason || '')), r)
  modelMode = 'ok'
}

// ===== 4. 三层不齐不能挂 =====
{
  newAgent(); startTurn(); modelMode = 'ok'
  await byName('climb_chain').execute({ chain: THREE.slice(0, 2) }, { agent: { id: SESS } })
  const r = await byName('hang_chain').execute({}, { agent: { id: SESS } })
  check('三层不齐不能挂', r && r.ok === false && /还没齐/.test(String(r.reason || '')), r)
}

// ===== 5. 三层齐能挂到根上 =====
{
  newAgent(); startTurn(); modelMode = 'ok'
  await byName('climb_chain').execute({ chain: THREE }, { agent: { id: SESS } })
  const r = await byName('hang_chain').execute({}, { agent: { id: SESS } })
  check('三层齐能挂', r && r.ok === true, r)
  check('伦理顶上接到了根', parentOf('这条线是我自己认的，下一个我接着走不用问为什么') === 'root_' + aid, parentOf('这条线是我自己认的，下一个我接着走不用问为什么'))
}

// ===== 6. 再挂一次不出事（幂等） =====
{
  const r = await byName('hang_chain').execute({}, { agent: { id: SESS } })
  check('已经挂过再挂一次不出事', r && r.ok === true && !!r.hung, r)
}

// ===== 7. plan_note 不给句子也能过（链不动） =====
{
  newAgent(); startTurn(); modelMode = 'ok'
  const r = await byName('plan_note').execute({
    motive: '这一轮把第三列那扇门修利索，别让它再响', source: 'user',
    items: [{ id: 'k1', text: '把门修好', done: true, talk: true }],
  }, { agent: { id: SESS } })
  check('plan_note 不给句子也能过', r && r.ok === true, r)
  check('不给 chain 时链不动', /没给 chain/.test(String((r && r.chainAuto && r.chainAuto.reason) || '')), r && r.chainAuto)
}

// ===== 8. plan_note 带上 chain：收口自动挂树 =====
{
  newAgent(); startTurn(); modelMode = 'ok'
  const r = await byName('plan_note').execute({
    motive: '这一轮把第三列那扇门修利索，别让它再响', source: 'user', chain: THREE,
    items: [{ id: 'k1', text: '把门修好', done: true, talk: true }],
    close: true,
  }, { agent: { id: SESS } })
  check('plan_note 能带上链并挂树', r && r.ok === true && r.chainAuto && r.chainAuto.ok === true && r.hangAuto && r.hangAuto.ok === true, r)
}

console.log(`\n通过 ${pass} / ${pass + fail}`)
if (fail) process.exitCode = 1
