// 2026-12-03：上推的句子由写的人直接给（chain），插件只叫判官。
// 验：三层能落、一层 1-3 句、判过才落、判不过打回、判官叫不动不落。
import { DatabaseSync } from 'node:sqlite'
import { ensureIntentSchema, ANCHOR_TEXT } from '../src/modules/intent.js'
import { createActionTools } from '../src/modules/actions/index.js'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok })
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(detail || '')))
}

function mkdb(aid) {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE events(id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL)`)
  db.exec('CREATE TABLE flags(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  db.exec('CREATE TABLE agent_params(agent_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(agent_id,key))')
  ensureIntentSchema(db)
  const T0 = '2026-12-03T00:00:00Z'
  db.prepare("INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at,tier) VALUES(?,?,?,?,?,?,1,'active',?,NULL)")
    .run('root_' + aid, aid, ANCHOR_TEXT, 'root', T0, T0, T0)
  for (const [k, v] of [['intent.tier', '"on"'], ['intent.entry', '"one"']]) {
    db.prepare('INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)').run(aid, k, v, T0)
  }
  return db
}

const three = [
  { text: '上午十点把第三列那扇门的合页换了三个螺丝', tier: 'physical' },
  { text: '这一周每天都在改同一扇门，改到第三天不烦了', tier: 'psychological' },
  { text: '这条线是我自己认的，下一个我接着走不用问为什么', tier: 'ethical' },
]

// 1) 三层能落：判官一律说「是」
{
  const aid = 'chain_ok'
  const db = mkdb(aid)
  const model = { complete: async (req) => (/是不是/.test(String(req.text || '')) ? '是\n对得上' : '') }
  const tools = createActionTools({ getDb: () => db, getAgentId: () => aid, getModel: () => model })
  const r = await tools.find((x) => x.name === 'climb_chain').execute({ chain: three }, { agent: { id: 's' } })
  const rows = db.prepare('SELECT text,tier FROM intent WHERE agent_id=? AND tier IS NOT NULL').all(aid)
  check('三层都落了', r && r.ok === true && rows.length === 3, { r, n: rows.length })
  check('层序对：物理→心理→伦理', rows.map((x) => x.tier).sort().join(',') === 'ethical,physical,psychological', rows)
}

// 2) 判不过：打回，不落那一句
{
  const aid = 'chain_bounce'
  const db = mkdb(aid)
  let n = 0
  const model = {
    complete: async (req) => {
      if (!/是不是/.test(String(req.text || ''))) return ''
      n++
      return n === 2 ? '不是\n这不是这段时间的状态' : '是\n对得上'
    },
  }
  const tools = createActionTools({ getDb: () => db, getAgentId: () => aid, getModel: () => model })
  const r = await tools.find((x) => x.name === 'climb_chain').execute({ chain: three }, { agent: { id: 's' } })
  const rows = db.prepare('SELECT text FROM intent WHERE agent_id=? AND tier IS NOT NULL').all(aid)
  check('判不过要打回（bounce + 说第几句）', r && r.ok === false && r.bounce === true && r.at === 1, { r })
  check('打回的那句不落链', rows.length === 1, rows)
  check('打回理由带判官的原话', r && String(r.reason || '').includes('这段时间的状态'), r && r.reason)
}

// 3) 判官叫不动：一句都不落
{
  const aid = 'chain_nomodel'
  const db = mkdb(aid)
  const tools = createActionTools({ getDb: () => db, getAgentId: () => aid, getModel: () => null })
  const r = await tools.find((x) => x.name === 'climb_chain').execute({ chain: three }, { agent: { id: 's' } })
  const rows = db.prepare('SELECT text FROM intent WHERE agent_id=? AND tier IS NOT NULL').all(aid)
  check('没有模型时说清判官叫不动', r && r.ok === false && /判官/.test(String(r.reason || '')), r)
  check('没有模型时一句都不落', rows.length === 0, rows)
}

// 4) 一层最多 3 句：第 4 句形状不对要拦
{
  const aid = 'chain_shape'
  const db = mkdb(aid)
  const model = { complete: async () => '是\n对得上' }
  const tools = createActionTools({ getDb: () => db, getAgentId: () => aid, getModel: () => model })
  const four = [
    { text: '上午十点把第三列那扇门的合页换了三个螺丝', tier: 'physical' },
    { text: '下午又把合页拆下来重装了一遍', tier: 'physical' },
    { text: '晚上把门推了推确认不响了', tier: 'physical' },
    { text: '十一点又把门擦了一遍', tier: 'physical' },
  ]
  const r = await tools.find((x) => x.name === 'climb_chain').execute({ chain: four }, { agent: { id: 's' } })
  check('一层超过 3 句要被拦', r && r.ok === false && /形状|三层/.test(String(r.reason || '')), r)
}

// 5) 层内两句不是上推关系：要打回
{
  const aid = 'chain_up'
  const db = mkdb(aid)
  const model = {
    complete: async (req) => {
      const t = String(req.text || '')
      if (/上推/.test(t)) return '不是\n这两句并着说，不是一层推一层'
      if (/是不是/.test(t)) return '是\n对得上'
      return ''
    },
  }
  const tools = createActionTools({ getDb: () => db, getAgentId: () => aid, getModel: () => model })
  const two = [
    { text: '上午十点把第三列那扇门的合页换了三个螺丝', tier: 'physical' },
    { text: '下午顺手把工具都归了位', tier: 'physical' },
    { text: '这一周每天都在改同一扇门，改到第三天不烦了', tier: 'psychological' },
  ]
  const r = await tools.find((x) => x.name === 'climb_chain').execute({ chain: two }, { agent: { id: 's' } })
  const rows = db.prepare('SELECT text FROM intent WHERE agent_id=? AND tier IS NOT NULL').all(aid)
  check('层内不是上推要打回', r && r.ok === false && r.bounce === true && r.at === 1, { r })
  check('层内打回的那句不落链', rows.length === 1, rows)
}

const bad = results.filter((x) => !x.ok)
console.log('\n通过 ' + (results.length - bad.length) + ' / ' + results.length)
if (bad.length) process.exitCode = 1
