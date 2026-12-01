/**
 * 动机库门禁用例（2026-11-26，内存库，不碰真库）。
 * 覆盖：路径校验、两段式（写只存草稿 / close 才落树）、四选一落边、防环、拒收不写行、跨轮不串草稿。
 * 门禁按 PASS/FAIL 行计数，末尾报「通过 N / N」。
 */
import { DatabaseSync } from 'node:sqlite'
import { ensureMotivationSchema, rememberMotivationTurn, submitPlan } from '../src/modules/motivation.js'
import { ensureIntentSchema, touchPath, verifyPath, intentData, planPathState, readIntentLine } from '../src/modules/intent.js'

const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE events(
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, type TEXT NOT NULL,
  payload TEXT NOT NULL, created_at TEXT NOT NULL)`)
ensureMotivationSchema(db)
ensureIntentSchema(db)
// 2026-11-29 阶段门：读口要「写过两版才解锁」，这里给一个很早的起点，让历史版本算数
db.exec('CREATE TABLE IF NOT EXISTS flags(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
db.prepare("INSERT OR REPLACE INTO flags(key,value) VALUES('intent.locked.since','2000-01-01T00:00:00.000Z')").run()

let pass = 0
let fail = 0
const assert = (cond, msg) => {
  if (cond) { pass++; console.log('PASS ' + msg) } else { fail++; console.log('FAIL ' + msg) }
}

const seg = (text, pick) => ({ text, pick })
const rows = () => db.prepare('SELECT COUNT(*) AS n FROM intent').get().n

// ---- verifyPath 纯校验 ----
assert(!verifyPath([]).ok, '空路径拒收')
assert(verifyPath([seg('短', 'new')]).reason === 'seg-length:1', '段太短拒收')
assert(verifyPath([seg('这是一段足够长的文字', 'child'), seg('顶上那一层', 'child')]).reason === 'top-pick-invalid', '顶段 child 拒收')
assert(verifyPath([seg('近层文字在这里', 'child'), seg('远层文字不一样', 'same'), seg('更远的顶', 'new')]).reason === 'same-text-mismatch:2', 'same 不同文拒收')
assert(verifyPath([seg('近层文字在这里', 'child'), seg('中间那一层', 'child'), seg('更远的顶', 'new')]).ok, '合法三段通过')

// ---- 两段式：写只存草稿 ----
const beforeWrite = rows()
rememberMotivationTurn('a1', { turnId: 't1', text: '把动机库补上测试', step: 0, sessionId: 's1' })
const w = submitPlan(db, 'a1', {
  sessionId: 's1',
  motive: '把动机库补上测试', source: 'user',
  items: [{ id: 'p1', text: '写动机库的门禁用例', done: false }],
  path: [
    seg('把动机库补上测试', 'child'),
    seg('让动机库真能用起来', 'child'),
    seg('让记忆能撑住我是谁', 'new'),
  ],
})
assert(w.ok, '写版提交成功：' + (w.reason || ''))
const wrow = db.prepare('SELECT line_id, path_json FROM plan WHERE turn_id=? ORDER BY rowid DESC LIMIT 1').get('t1')
assert(!!wrow.line_id, '写时 line_id 已填（S2：写版就落）')
assert(!!wrow.path_json, '写时 path_json 存了草稿')
assert(rows() === beforeWrite + 3, '写时 intent 就建了 3 个节点（S2：写版就落）')
const s2near = db.prepare("SELECT id FROM intent WHERE text=? ORDER BY last_at DESC LIMIT 1").get('把动机库补上测试')
const s2edge = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(s2near.id)
assert(!!s2edge, '写版落的链有链内主边（不是三个孤点）')

// ---- 四选一：child 落边 ----
const c = touchPath(db, 'a1', {
  turnId: 't1',
  path: [
    seg('把动机库补上测试', 'child'),
    seg('让动机库真能用起来', 'child'),
    seg('让记忆能撑住我是谁', 'new'),
  ],
})
assert(c.ok && c.segments === 3, '三段路径落库')
const mid = db.prepare("SELECT id, anchor FROM intent WHERE text='让动机库真能用起来'").get()
const near = db.prepare("SELECT id, anchor FROM intent WHERE text='把动机库补上测试'").get()
const top = db.prepare("SELECT id, anchor FROM intent WHERE text='让记忆能撑住我是谁'").get()
assert(!!mid && !!near && !!top, '三层节点都在')
assert(near.anchor === 'work', '最近那层 anchor=work')
assert(mid.anchor === 'self' && top.anchor === 'self', '上层 anchor=self')
const e1 = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(near.id)
assert(!!e1 && e1.parent_id === mid.id, '近段挂在中间层下')
const e2 = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(mid.id)
assert(!!e2 && e2.parent_id === top.id, '中间层挂在顶层下')

// ---- close 才落树 + 跨轮不串草稿 ----
const beforeClose = rows()
const cl = submitPlan(db, 'a1', {
  sessionId: 's1',
  motive: '同前', source: 'user',
  items: [{ id: 'p1', text: '写动机库的门禁用例', done: true }, { id: 'p2', text: '收口说一句', done: true, talk: true }],
  note: '收口',
  close: true,
})
assert(cl.ok, 'close 版提交成功：' + (cl.reason || ''))
assert(!!cl.lineId, 'close 时从草稿落树')
assert(rows() === beforeClose, '草稿已存在，落树不新增行')
const clRow = db.prepare(`SELECT path_json, path_from FROM plan ORDER BY submitted_at DESC, rowid DESC LIMIT 1`).get()
assert(!clRow.path_json, '收口不把草稿抄成本版路径')

rememberMotivationTurn('a1', { turnId: 't2', text: '下一轮不写路径也收口', step: 0, sessionId: 's1' })
const cl2 = submitPlan(db, 'a1', {
  sessionId: 's1',
  motive: '下一轮不写路径也收口', source: 'user',
  items: [{ id: 'q1', text: '不写路径也收口', done: true, talk: true }],
  note: '收口',
  close: true,
})
assert(cl2.ok && !cl2.lineId, '跨轮不串上一轮草稿：' + JSON.stringify({ ok: cl2.ok, lineId: cl2.lineId, reason: cl2.reason }))

// ---- 拒收不写行 ----
const beforeBad = rows()
const bad = touchPath(db, 'a1', { path: [seg('长'.repeat(65), 'new')] })
assert(!bad.ok && String(bad.reason).startsWith('seg-length'), '超长拒收')
assert(rows() === beforeBad, '拒收不写行')

// ---- 防环 ----
const cyc = touchPath(db, 'a1', {
  path: [seg('把动机库补上测试', 'parent'), seg('让记忆能撑住我是谁', 'same')],
})
assert(!cyc.ok && cyc.reason === 'cycle', '成环被拒：' + JSON.stringify(cyc))
assert(rows() === beforeBad, '成环不写行')

// ---- 同文再交：只复用，不新建、不谎报落了 ----
rememberMotivationTurn('a1', { turnId: 'tx', text: '同一句再交一次', step: 0, sessionId: 's1' })
const again = submitPlan(db, 'a1', {
  sessionId: 's1',
  motive: '同一句再交一次，看看会不会只复用', source: 'user',
  items: [{ id: 'r1', text: '同一句再交一次', done: false }],
  note: '同一句再交',
  path: [seg('让记忆能撑住我是谁', 'same')],
})
assert(again.ok && again.reused === 1 && again.landed === 0,
  '同一句再交只复用：' + JSON.stringify({ ok: again.ok, reused: again.reused, landed: again.landed, reason: again.reason }))

// ---- 页面数据 ----
const d = intentData(db, 'a1')
assert(d.ok && d.counts.total === 3, '页面数据三条线')
assert(d.tree.length === 1 && d.tree[0].text === '让记忆能撑住我是谁', '树根是顶层')

// ---- 强制点搬到收口（2026-11-26）：第一版不再强制，收口必须表态 ----
rememberMotivationTurn('a1', { turnId: 't3', text: '验证强制点搬到收口', step: 0, sessionId: 's2' })
const firstOk = submitPlan(db, 'a1', {
  sessionId: 's2', motive: '验证强制点搬到收口', source: 'user',
  items: [{ id: 'r1', text: '第一版先不表态', done: false }],
  enforcePath: true,
})
assert(!firstOk.ok && String(firstOk.reason).startsWith('say-something-required'), '2026-11-29 收紧：第一版也要表态：' + (firstOk.reason || ''))
const closeNoSay = submitPlan(db, 'a1', {
  sessionId: 's2', motive: '这一版故意不表态来验它', source: 'user',
  items: [{ id: 'r1', text: '第一版先不表态', done: true, talk: true }],
  note: '收口',
  close: true,
  enforcePath: true,
})
assert(!closeNoSay.ok && String(closeNoSay.reason).startsWith('say-something-required'), '收口不表态被拒：' + JSON.stringify(closeNoSay))

// ---- 三态记账（2026-11-26）：写了理由不再算「没表态」 ----
const skipCnt = () => db.prepare("SELECT COUNT(*) AS n FROM events WHERE type='intent.path.skip'").get().n
const missCnt = () => db.prepare("SELECT COUNT(*) AS n FROM events WHERE type='intent.path.missing'").get().n
const beforeSkip = skipCnt()
const beforeMiss = missCnt()
rememberMotivationTurn('a1', { turnId: 't4', text: '写理由不该算没表态', step: 0, sessionId: 's3' })
const withSkip = submitPlan(db, 'a1', {
  sessionId: 's3', motive: '写理由不该算没表态', source: 'user',
  items: [{ id: 's1', text: '写一句理由看账', done: true, talk: true }],
  pathSkip: '这轮只跟他说一句，手上确实没有新的一跳',
  enforcePath: true,
})
assert(withSkip.ok && withSkip.pathState === 'skip', '写了理由记成 skip：' + JSON.stringify(withSkip))
assert(skipCnt() === beforeSkip + 1 && missCnt() === beforeMiss, '写了理由不再记 missing')

// ---- carry（承）：每轮只爬第一跳，上层接旧线 id（2026-11-26）----
// 设计：docs/功能/7-记忆统一-v2-主线/设计-承-机制-2026-11-26.md
const beforeCarry = rows()
const rootHits = db.prepare('SELECT hits FROM intent WHERE id=?').get(top.id).hits

const noTarget = touchPath(db, 'a1', { path: [{ text: '接一条不存在的线', pick: 'carry', carryId: 'int_nope' }] })
assert(!noTarget.ok && noTarget.reason === 'carry-target-missing', 'carry 目标不存在拒收：' + JSON.stringify(noTarget))
assert(rows() === beforeCarry, 'carry 拒收不写行')

const backToSelf = touchPath(db, 'a1', { path: [{ text: '让记忆能撑住我是谁', pick: 'carry', carryId: mid.id }] })
assert(!backToSelf.ok && backToSelf.reason === 'cycle', 'carry 承接自己的子孙被拒：' + JSON.stringify(backToSelf))

const mixed = verifyPath([seg('近层这句话够长', 'child'), seg('远层这句话也长', 'carry')])
assert(!mixed.ok && mixed.reason === 'carry-position', 'carry 不在最近一层拒收：' + JSON.stringify(mixed))

const carried = touchPath(db, 'a1', { path: [{ text: '本轮这一跳接上旧线', pick: 'carry', carryId: top.id }] })
assert(carried.ok, 'carry 正常承接成功：' + JSON.stringify(carried))
assert(rows() === beforeCarry + 1, 'carry 只加这一跳，旧层不复制')
const newRow = db.prepare("SELECT id FROM intent WHERE text='本轮这一跳接上旧线'").get()
const ne = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(newRow.id)
assert(!!ne && ne.parent_id === top.id, 'carry：新节点挂在旧线节点下')
const rootAfter = db.prepare('SELECT hits FROM intent WHERE id=?').get(top.id).hits
assert(rootAfter === rootHits, 'carry 不涨旧节点 hits（接上不算重爬）')

// ---- 卡片四态（2026-11-26）：别再让「写了理由」和「什么都没写」长得一样 ----
assert(planPathState({ lineId: 'int_x', chain: [{ text: 'a' }] }).kind === 'chained', '四态：挂着线 → chained')
assert(planPathState({ lineId: null, path: [{ text: '这一跳', pick: 'new' }] }).kind === 'draft', '四态：交了路径草稿 → draft（等收口落树）')
const skipSt = planPathState({ lineId: null, path: [], pathSkip: '这轮只报数，不挂新路径' })
assert(skipSt.kind === 'skip' && skipSt.text.includes('这轮只报数'), '四态：写了理由 → skip 且理由原样带出')
assert(planPathState({ lineId: null, path: [], pathSkip: '' }).kind === 'none', '四态：什么都没写 → none')

// ---- 第二批（2026-11-26）：path 一句话 / skip 四条件 / 拒收带候选 ----
rememberMotivationTurn('a1', { turnId: 't5', text: '一句话也能挂', step: 0, sessionId: 's4' })
const flat = submitPlan(db, 'a1', {
  sessionId: 's4', motive: '一句话就想挂上路径', source: 'user',
  items: [{ id: 'o1', text: '用一句话交路径', done: true, talk: true }],
  path: '让动机库修稳',
  enforcePath: true,
})
assert(!flat.ok && String(flat.reason).startsWith('path-too-flat'), '单句 new 拒收（2026-11-27）：' + JSON.stringify({ ok: flat.ok, reason: flat.reason }))
const oneLiner = submitPlan(db, 'a1', {
  sessionId: 's4', motive: '一句话也能挂上路径', source: 'user',
  items: [{ id: 'o1', text: '用一句话交路径', done: true, talk: true }],
  path: [seg('一句话也要往上问一层', 'child'), seg('让记忆能撑住我是谁', 'same')],
  enforcePath: true,
})
assert(oneLiner.ok && oneLiner.pathState === 'picked', '两段才交得出：' + JSON.stringify(oneLiner))

rememberMotivationTurn('a1', { turnId: 't6', text: '理由太短要拒', step: 0, sessionId: 's5' })
const shortSkip = submitPlan(db, 'a1', {
  sessionId: 's5', motive: '验证理由太短会被拦下', source: 'user',
  items: [{ id: 'k1', text: '写一句很短的理由', done: true, talk: true }],
  pathSkip: '收口版。',
  enforcePath: true,
})
assert(!shortSkip.ok && String(shortSkip.reason).startsWith('skip-'), '理由太短被拒：' + JSON.stringify(shortSkip))
assert(Array.isArray(shortSkip.candidates) && shortSkip.candidates.length > 0, '拒收时给出候选：' + JSON.stringify(shortSkip.candidates))

rememberMotivationTurn('a1', { turnId: 't7', text: '理由带上具体对象', step: 0, sessionId: 's6' })
const goodSkip = submitPlan(db, 'a1', {
  sessionId: 's6', motive: '理由带上具体对象', source: 'user',
  items: [{ id: 'g1', text: '写一句很短的理', done: true, talk: true }],
  pathSkip: '这轮只把「写一句很短」这件事说完，没有新的一跳',
  enforcePath: true,
})
assert(goodSkip.ok && goodSkip.pathState === 'skip', '带上具体对象的理由能过：' + JSON.stringify(goodSkip))

// ---- S3（2026-11-27）：收口给「已经落好的链」挂父 ----
rememberMotivationTurn('a1', { turnId: 't10', text: '收口给链挂父', step: 0, sessionId: 's9' })
const w10 = submitPlan(db, 'a1', {
  sessionId: 's9', motive: '验证收口时给链挂父', source: 'user',
  items: [{ id: 'h1', text: '写版落一条链', done: false }],
  path: [{ text: '收口挂父的近端', pick: 'child' }, { text: '收口挂父这一跳', pick: 'new' }],
  enforcePath: true,
})
assert(w10.ok && !!w10.lineId, '写版落链（还没父）：' + JSON.stringify(w10))
const chainNode = db.prepare("SELECT id FROM intent WHERE text='收口挂父这一跳'").get()
const beforeHang = chainNode ? db.prepare("SELECT COUNT(*) AS n FROM intent_edge WHERE child_id=?").get(chainNode.id).n : -1
assert(!!chainNode && beforeHang === 0, '写版落完链顶没有父')
const c10 = submitPlan(db, 'a1', {
  sessionId: 's9', motive: '同前', source: 'user',
  items: [{ id: 'h1', text: '写版落一条链', done: true, talk: true }],
  line: top.id,
  note: '收口',
  close: true,
  enforcePath: true,
})
assert(c10.ok, '收口成功：' + JSON.stringify(c10))
const pe = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").get(chainNode.id)
assert(!!pe && pe.parent_id === top.id, '收口把链顶挂到指定线下面：' + JSON.stringify(pe))

// ---- S4（2026-11-27）：none 不算表态；收口不许纯理由 ----
rememberMotivationTurn('a1', { turnId: 't8', text: 'none 不算表态', step: 0, sessionId: 's7' })
const noneLine = submitPlan(db, 'a1', {
  sessionId: 's7', motive: '验证 none 不算表态', source: 'user',
  items: [{ id: 'n1', text: '用 none 假装表态', done: true, talk: true }],
  line: 'none',
  note: '收口',
  close: true,
  enforcePath: true,
})
assert(!noneLine.ok && String(noneLine.reason).startsWith('say-something-required'), 'line 写 none 不算表态：' + JSON.stringify(noneLine))

rememberMotivationTurn('a1', { turnId: 't9', text: '收口不许纯理由', step: 0, sessionId: 's8' })
const skipClose = submitPlan(db, 'a1', {
  sessionId: 's8', motive: '验证收口不许纯理由', source: 'user',
  items: [{ id: 'k2', text: '收口只写理由', done: true, talk: true }],
  pathSkip: '这轮只把「收口只写理由」这件事说清楚',
  note: '收口',
  close: true,
  enforcePath: true,
})
assert(!skipClose.ok && String(skipClose.reason).startsWith('mount-skip-conflict'), '收口只写理由被拒：' + JSON.stringify(skipClose))

// ---- S7（2026-11-27）：读口三态（纯读，不写、不涨 hits） ----
db.prepare(`INSERT INTO plan(id,agent_id,turn_id,seq,motive,source,items_json,deferred_json,note,diff_json,submitted_at,step,closed,source_text,conversation_id,line_id,path_json,path_skip)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
  'pln_s7', 'a1', 't_s7', 1, '验证读口三态', 'user', '[]', '[]', '', '{}', new Date().toISOString(), 0, 1, '', 'conv-s7', chainNode.id, null, '')
const rFollow = readIntentLine(db, 'a1', { conversationId: 'conv-s7' })
assert(rFollow.mode === 'root' || rFollow.mode === 'follow', '读口：有链就走 follow/root：' + JSON.stringify(rFollow))
assert(readIntentLine(db, 'a1', { conversationId: '' }).mode === 'none', '读口：没会话就是 none')

// ---- S2 幂等第 3 条（2026-11-27）：同一轮重交同一路径，hits 不涨 ----
rememberMotivationTurn('a1', { turnId: 't11', text: '同轮重交不涨', step: 0, sessionId: 's10' })
const idem1 = submitPlan(db, 'a1', {
  sessionId: 's10', motive: '验证同轮重交不涨', source: 'user',
  items: [{ id: 'q9', text: '同一轮交两次', done: false }],
  path: [{ text: '同轮重交这一跳', pick: 'child' }, { text: '同轮重交的上一层', pick: 'new' }],
  enforcePath: true,
})
const idemNode = db.prepare("SELECT id, hits FROM intent WHERE text='同轮重交这一跳'").get()
const idem2 = submitPlan(db, 'a1', {
  sessionId: 's10', motive: '同前', source: 'user',
  items: [{ id: 'q9', text: '同一轮交两次', done: false }],
  path: [{ text: '同轮重交这一跳', pick: 'child' }, { text: '同轮重交的上一层', pick: 'new' }],
  note: '同一轮再交一次',
  enforcePath: true,
})
const hitsAfter = idemNode ? db.prepare('SELECT hits FROM intent WHERE id=?').get(idemNode.id).hits : -1
assert(idem1.ok && idem2.ok && idemNode && hitsAfter === idemNode.hits, '同轮重交不涨 hits：' + (idemNode ? idemNode.hits : '?') + ' → ' + hitsAfter)

// ---- S4b（2026-11-27）：收口给了旧线、可本轮没落过链 → chain-required ----
rememberMotivationTurn('a1', { turnId: 't12', text: '收口没链要拒', step: 0, sessionId: 's11' })
const noChain = submitPlan(db, 'a1', {
  sessionId: 's11', motive: '验证收口没链要拒', source: 'user',
  items: [{ id: 'z1', text: '收口时手上没有链', done: true, talk: true }],
  line: top.id,
  note: '收口',
  close: true,
  enforcePath: true,
})
assert(!noChain.ok && String(noChain.reason).startsWith('chain-required'), '收口没落过链被拒：' + JSON.stringify(noChain))

// ---- 写版只记、收口自动挂（2026-11-27）：carry 的承接不能一出门就丢 ----
rememberMotivationTurn('a1', { turnId: 't13', text: '写版只记收口挂', step: 0, sessionId: 's13' })
const w13 = submitPlan(db, 'a1', {
  sessionId: 's13',
  motive: '写版只记，收口再挂旧线', source: 'user',
  items: [{ id: 'w13', text: '写版只记一跳', done: false }],
  path: [{ text: '这一跳接回旧线', pick: 'carry', carryId: top.id }],
  carryMode: 'on',
})
assert(w13.ok, '写版给 carry 能落：' + JSON.stringify({ ok: w13.ok, reason: w13.reason }))
const wrow13 = db.prepare(`SELECT chain_json FROM plan ORDER BY submitted_at DESC, rowid DESC LIMIT 1`).get()
assert(JSON.parse(wrow13.chain_json || '{}').pendingParentId === top.id, '写版把「本来要挂谁」存下来了')
const c13 = submitPlan(db, 'a1', {
  sessionId: 's13',
  motive: '同前', source: 'user',
  items: [{ id: 'w13', text: '写版只记一跳', done: true, talk: true }],
  note: '收口',
  close: true,
})
assert(c13.ok && c13.hangKind === 'hooked', '收口真挂上了：' + JSON.stringify({ ok: c13.ok, hangKind: c13.hangKind, reason: c13.reason }))
const e13 = db.prepare(`SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'`).get(c13.lineId)
assert(!!e13 && e13.parent_id === top.id, '挂到写版记下的那条旧线')

// ---- 收口回读草稿要把 why 带上（climb=on 否则会误判 why-required）----
rememberMotivationTurn('awhy', { turnId: 'tw1', text: '验自答别丢', step: 0, sessionId: 'sw' })
const wWhy = submitPlan(db, 'awhy', {
  sessionId: 'sw',
  motive: '验自答从草稿收回来', source: 'user',
  items: [{ id: 'wy1', text: '交一版带自答的路径', done: false }],
  landMode: 'close',
  climbMode: 'off',
  buckets: ['int_b1', null, 'int_b3'],
  path: [
    { text: '把这一层先写实', pick: 'child', why: '做成了就能接着问' },
    { text: '中间那层也要在', pick: 'child', why: '这一层让下一层站得住' },
    { text: '顶上这层还不是终', pick: 'new', why: '再往上才碰到存在' },
  ],
})
assert(wWhy.ok && !wWhy.lineId, 'close 模式写版只存草稿：' + JSON.stringify({ ok: wWhy.ok, lineId: wWhy.lineId, reason: wWhy.reason }))
const cWhy = submitPlan(db, 'awhy', {
  sessionId: 'sw',
  motive: '同前', source: 'user',
  items: [{ id: 'wy1', text: '交一版带自答的路径', done: true, talk: true }],
  note: '收口',
  close: true,
  landMode: 'close',
  climbMode: 'on',
})
assert(cWhy.ok && !!cWhy.lineId, '收口从草稿收回自答：' + JSON.stringify({ ok: cWhy.ok, lineId: cWhy.lineId, reason: cWhy.reason }))
const keptBucket = db.prepare("SELECT bucket_id FROM intent WHERE agent_id='awhy' AND text='把这一层先写实'").get()
assert(keptBucket && keptBucket.bucket_id === 'int_b1', '收口没再带桶号，草稿里的桶还在：' + JSON.stringify(keptBucket))

console.log('通过 ' + pass + ' / ' + (pass + fail))
process.exit(fail ? 1 : 0)



