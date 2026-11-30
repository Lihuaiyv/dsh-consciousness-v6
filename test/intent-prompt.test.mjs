/**
 * 进提示词的读口（2026-11-30）：只摆本会话的手头；上层要核过；终点不进。
 * 运行：node test/intent-prompt.test.mjs
 */
import { DatabaseSync } from 'node:sqlite'
import { ensureMotivationSchema } from '../src/modules/motivation.js'
import {
  ensureIntentSchema, promptIntentLine, noteIntentInjectShadow, ANCHOR_TEXT,
} from '../src/modules/intent.js'
import { getParam } from '../src/kernel.js'
import { makeWorld } from './eval-persona/setup.mjs'
import { consciousnessBlock } from '../index.js'

const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE events(
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, type TEXT NOT NULL,
  payload TEXT NOT NULL, created_at TEXT NOT NULL)`)
ensureMotivationSchema(db)
ensureIntentSchema(db)

let pass = 0
let fail = 0
const assert = (cond, msg) => {
  if (cond) { pass++; console.log('PASS ' + msg) } else { fail++; console.log('FAIL ' + msg) }
}
const chars = (s) => Array.from(String(s || '')).length
const AT = '2026-11-30T12:00:00.000Z'

function putPlan(row) {
  db.prepare(`INSERT INTO plan(id,agent_id,turn_id,seq,items_json,deferred_json,submitted_at,conversation_id,line_id,path_json,upwalk_json,judge_json)
    VALUES(@id,@agent_id,@turn_id,@seq,'[]','[]',@submitted_at,@conversation_id,@line_id,@path_json,@upwalk_json,@judge_json)`).run({
    id: row.id,
    agent_id: row.aid || 'a1',
    turn_id: row.turn || row.id,
    seq: row.seq || 1,
    submitted_at: row.at || AT,
    conversation_id: row.conv,
    line_id: row.lineId || null,
    path_json: row.path ? JSON.stringify(row.path) : null,
    upwalk_json: row.upwalk ? JSON.stringify(row.upwalk) : null,
    judge_json: row.judge ? JSON.stringify(row.judge) : null,
  })
}
function putNode(id, text, opt = {}) {
  const at = opt.at || AT
  db.prepare(`INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(
    id, opt.aid || 'a1', text, opt.anchor || 'work', at, at, opt.hits == null ? 1 : opt.hits, opt.status || 'active', at,
  )
}
function putEdge(child, parent) {
  db.prepare(`INSERT INTO intent_edge(child_id,parent_id,kind,created_at) VALUES(?,?,?,?)`).run(child, parent, 'main', AT)
}
function hop(i, lower, upper, opt = {}) {
  return {
    i, lower, upper,
    rel: opt.rel || 'yes',
    restate: !!opt.restate,
    weak: !!opt.weak,
    fresh: opt.fresh === undefined ? 'yes' : opt.fresh,
  }
}
const ev = () => db.prepare('SELECT COUNT(*) AS n FROM events').get().n

const none = promptIntentLine(db, 'a1', { conversationId: '' })
assert(none.mode === 'none' && none.text === '', '没会话：空')

const bare = promptIntentLine(db, 'a1', { conversationId: 'conv-empty' })
assert(bare.mode === 'none' && bare.text === '', '没路径：空')

putNode('root1', ANCHOR_TEXT, { anchor: 'root' })
const onlyRoot = promptIntentLine(db, 'a1', { conversationId: 'conv-empty' })
assert(onlyRoot.text === '' && !onlyRoot.text.includes(ANCHOR_TEXT), '只有根：不摆终点')

putPlan({
  id: 'p1', conv: 'c1',
  path: [
    { text: '认下这次接反', why: '独特自答不该进提示词' },
    { text: '上面没核过', why: '另一句自答' },
    { text: ANCHOR_TEXT, pick: 'root' },
  ],
})
const near = promptIntentLine(db, 'a1', { conversationId: 'c1' })
assert(near.mode === 'near' && near.text.includes('手头：认下这次接反'), '只摆手头：' + near.text)
assert(near.text.includes('树还没有这一笔'), '没落树要说还没落下')
assert(near.text.includes('11-30'), '写上那天')
assert(!near.text.includes('上面没核过') && !near.text.includes('独特自答') && !near.text.includes(ANCHOR_TEXT), '没核过的上层、自答、终点都不进')
assert(!near.text.includes('终点还锁着') && !near.text.includes('可能接得上'), '不摆阶段门和候选')
assert(ev() === 0, '读一次不写事件')

const heldWalk = {
  layers: [
    hop(1, '认下这次接反', '接住的那一层'),
    hop(2, '接住的那一层', '再往上那层'),
  ],
}
putPlan({
  id: 'p2', conv: 'c2', seq: 2, at: '2026-11-30T13:00:00.000Z',
  path: [
    { text: '认下这次接反', why: '自答甲' },
    { text: '接住的那一层', why: '自答乙' },
    { text: '再往上那层', why: '自答丙' },
  ],
  upwalk: heldWalk,
})
const held = promptIntentLine(db, 'a1', { conversationId: 'c2' })
assert(held.mode === 'held' && held.text.includes('接住的上一层：接住的那一层'), '核过才摆上一层')
assert(held.text.includes('做成「手头」之后才会发生'), '上一层的说明在')
assert(held.text.includes('再上一层：再往上那层'), '第二跳核过才摆再上一层')
assert(!held.text.includes('自答甲'), '自答仍然不进')

putPlan({
  id: 'p3', conv: 'c3',
  path: [{ text: '近处一句' }, { text: '弱的上层' }],
  upwalk: { layers: [hop(1, '近处一句', '弱的上层', { weak: true })] },
})
assert(!promptIntentLine(db, 'a1', { conversationId: 'c3' }).text.includes('弱的上层'), '弱桥不摆')

putPlan({
  id: 'p4', conv: 'c4',
  path: [{ text: '近处一句' }, { text: '复述上层' }],
  upwalk: { layers: [hop(1, '近处一句', '复述上层', { restate: true })] },
})
assert(!promptIntentLine(db, 'a1', { conversationId: 'c4' }).text.includes('复述上层'), '复述不摆')

putPlan({
  id: 'p5', conv: 'c5',
  path: [{ text: '近处一句' }, { text: '不新鲜上层' }],
  upwalk: { layers: [hop(1, '近处一句', '不新鲜上层', { fresh: 'no' })] },
})
assert(!promptIntentLine(db, 'a1', { conversationId: 'c5' }).text.includes('不新鲜上层'), 'fresh=no 不摆')

putPlan({
  id: 'p6', conv: 'c6',
  path: [{ text: '近处一句' }, { text: '对不上的上层' }],
  upwalk: { layers: [hop(1, '另一句近处', '对不上的上层')] },
})
assert(!promptIntentLine(db, 'a1', { conversationId: 'c6' }).text.includes('对不上的上层'), '原文对不上不摆')

putPlan({
  id: 'p7', conv: 'c7',
  path: [{ text: '近处一句' }, { text: '被判平的上层' }],
  upwalk: { layers: [hop(1, '近处一句', '被判平的上层')] },
  judge: { layers: [{ i: 1, verdict: 'flat' }] },
})
assert(!promptIntentLine(db, 'a1', { conversationId: 'c7' }).text.includes('被判平的上层'), '老判官判平不摆')

putPlan({
  id: 'p8', conv: 'c8',
  path: [{ text: '近处一句' }, { text: '接住的那一层' }, { text: '第二跳偏弱' }],
  upwalk: { layers: [hop(1, '近处一句', '接住的那一层'), hop(2, '接住的那一层', '第二跳偏弱', { weak: true })] },
})
const oneUp = promptIntentLine(db, 'a1', { conversationId: 'c8' })
assert(oneUp.text.includes('接住的上一层：接住的那一层') && !oneUp.text.includes('第二跳偏弱'), '第二跳不核过就不摆再上一层')

putPlan({ id: 'p9a', conv: 'c9', seq: 1, at: '2026-11-30T10:00:00.000Z', path: [{ text: '更早的手头' }] })
putPlan({ id: 'p9b', conv: 'c9', seq: 2, at: '2026-11-30T14:00:00.000Z', path: [{ text: '更新的手头' }] })
assert(promptIntentLine(db, 'a1', { conversationId: 'c9' }).text.includes('手头：更新的手头'), '更新的一版盖过更早的')

putPlan({ id: 'p10a', conv: 'c10', seq: 1, at: '2026-11-30T10:00:00.000Z', path: [{ text: '还在的手头' }] })
putPlan({ id: 'p10b', conv: 'c10', seq: 2, at: '2026-11-30T15:00:00.000Z', path: null })
assert(promptIntentLine(db, 'a1', { conversationId: 'c10' }).text.includes('手头：还在的手头'), '后面一版没路径，不挡住更早那句')

putPlan({ id: 'p11', conv: 'c11-other', path: [{ text: '别的会话的事' }] })
assert(!promptIntentLine(db, 'a1', { conversationId: 'c1' }).text.includes('别的会话的事'), '不看见别的会话')

putNode('leaf1', '落到树上的手头', { hits: 3 })
putNode('par1', '树上接住的父')
putEdge('leaf1', 'par1')
putPlan({
  id: 'p12', conv: 'c12', lineId: 'leaf1',
  path: [{ text: '落到树上的手头' }, { text: '树上接住的父' }],
  upwalk: { layers: [hop(1, '落到树上的手头', '树上接住的父')] },
})
const hitsBefore = db.prepare('SELECT hits FROM intent WHERE id=?').get('leaf1').hits
const landed = promptIntentLine(db, 'a1', { conversationId: 'c12' })
const hitsAfter = db.prepare('SELECT hits FROM intent WHERE id=?').get('leaf1').hits
assert(landed.landed && landed.text.includes('已经落到你这条线上') && landed.text.includes('手头：落到树上的手头'), '活叶子用落上树的说法')
assert(landed.text.includes('接住的上一层：树上接住的父'), '父节点要对得上判决')
assert(hitsBefore === hitsAfter && ev() === 0, '不涨 hits、不写事件：' + hitsBefore + '→' + hitsAfter)

putNode('leaf2', '只有叶子')
putNode('anchorP', ANCHOR_TEXT, { anchor: 'root' })
putEdge('leaf2', 'anchorP')
putPlan({
  id: 'p13', conv: 'c13', lineId: 'leaf2',
  upwalk: { layers: [hop(1, '只有叶子', ANCHOR_TEXT)] },
})
const noTop = promptIntentLine(db, 'a1', { conversationId: 'c13' })
assert(noTop.text.includes('手头：只有叶子') && !noTop.text.includes(ANCHOR_TEXT) && !noTop.text.includes('接住的上一层'), '父是终点就不摆')

putNode('sleep1', '沉下去的叶子', { status: 'dormant' })
putPlan({
  id: 'p14', conv: 'c14', lineId: 'sleep1',
  path: [{ text: '沉下去的叶子' }],
})
const slept = promptIntentLine(db, 'a1', { conversationId: 'c14' })
assert(slept.text.includes('手头：沉下去的叶子') && slept.text.includes('树还没有这一笔') && !slept.landed, '沉了的叶子退回草稿说法')

putPlan({
  id: 'p15', conv: 'c15',
  path: [{ text: '预算里的手头要留下来' }, { text: '预算装不下的上层句子确实比较长一些' }],
  upwalk: { layers: [hop(1, '预算里的手头要留下来', '预算装不下的上层句子确实比较长一些')] },
})
const tight = promptIntentLine(db, 'a1', { conversationId: 'c15', budget: 120 })
assert(tight.text.includes('手头：预算里的手头要留下来') && !tight.text.includes('预算装不下') && chars(tight.text) <= 120, '超预算先拿掉上层：' + chars(tight.text))

const shadow1 = promptIntentLine(db, 'a1', { conversationId: 'c1' })
noteIntentInjectShadow(db, 'a1', 'c1', shadow1)
noteIntentInjectShadow(db, 'a1', 'c1', shadow1)
const shadow2 = promptIntentLine(db, 'a1', { conversationId: 'c2' })
noteIntentInjectShadow(db, 'a1', 'c1', shadow2)
assert(ev() === 2, '影子：同一内容只记一笔，变了再记：' + ev())

const longUpper = '接'.repeat(60)
putPlan({
  id: 'p16', conv: 'c16',
  path: [{ text: '近处一句够长' }, { text: longUpper }],
  upwalk: { layers: [hop(1, '近处一句够长', longUpper + '被截掉的尾巴')] },
})
const cutHop = promptIntentLine(db, 'a1', { conversationId: 'c16' })
assert(cutHop.text.includes('接住的上一层：' + longUpper) && !cutHop.text.includes('被截掉的尾巴'), '六十个码元截断后仍算同一句')
const shortPrefix = '近处一句够长'
putPlan({
  id: 'p17', conv: 'c17',
  path: [{ text: shortPrefix }, { text: shortPrefix + '另外一截' }],
  upwalk: { layers: [hop(1, shortPrefix, shortPrefix + '另外一截完全不同')] },
})
assert(!promptIntentLine(db, 'a1', { conversationId: 'c17' }).text.includes('接住的上一层'), '短于六十的前缀不算同一句')

assert(getParam(db, 'a1', 'intent.inject') === 'on', '默认 on')
assert(getParam(db, 'a1', 'intent.inject.budget') === 320, '默认预算 320')

{
  const w = makeWorld()
  try {
    w.db.prepare(`INSERT INTO plan(id,agent_id,turn_id,seq,items_json,deferred_json,submitted_at,conversation_id,path_json)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(
      'pln_w', w.aid, 'tw', 1, '[]', '[]', AT, 'conv-prompt',
      JSON.stringify([{ text: '认下这次接反', why: '不该出现的自答' }]),
    )
    const block = consciousnessBlock(w.db, w.aid, { conversationId: 'conv-prompt' })
    assert(block.includes('## 你在做的事') && block.includes('手头：认下这次接反'), 'on：提示词里有手头')
    assert(!block.includes(ANCHOR_TEXT) && !block.includes('不该出现的自答'), '提示词里没有终点和自答')
    const guest = consciousnessBlock(w.db, w.aid, { conversationId: 'conv-prompt', audience: 'stranger' })
    assert(!guest.includes('认下这次接反'), '陌生人不摆')
    const noConv = consciousnessBlock(w.db, w.aid)
    assert(!noConv.includes('## 你在做的事'), '没会话号不摆这段')
  } finally { w.close() }
}

console.log('通过 ' + pass + ' / ' + (pass + fail))
process.exit(fail ? 1 : 0)
