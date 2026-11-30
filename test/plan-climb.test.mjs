/**
 * 阶段门（2026-11-29）门禁用例：内存库，不碰真库。
 * 规矩：先写两个（两版各有三层）才解锁；解锁前不许标终；标终那段的文字必须就是锚点那句。
 * 覆盖：verifyPath 的结构与门 / submitPlan 的 on 与 off / climbUnlocked 计账 /
 *       readIntentLine「锁着就不吐」 / 顶只亮一次。
 */
import { DatabaseSync } from 'node:sqlite'
import { ensureMotivationSchema, rememberMotivationTurn, submitPlan } from '../src/modules/motivation.js'
import {
  ensureIntentSchema, verifyPath, climbUnlocked, climbRevealOnce, readIntentLine, ANCHOR_TEXT,
} from '../src/modules/intent.js'

const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE events(
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, type TEXT NOT NULL,
  payload TEXT NOT NULL, created_at TEXT NOT NULL)`)
db.exec('CREATE TABLE flags(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
db.prepare('INSERT INTO flags(key,value) VALUES(?,?)').run('intent.locked.since', '2026-11-29T00:00:00.000Z')
ensureMotivationSchema(db)
ensureIntentSchema(db)

let pass = 0
let fail = 0
const assert = (cond, msg) => {
  if (cond) { pass++; console.log('PASS ' + msg) } else { fail++; console.log('FAIL ' + msg) }
}
const seg = (text, pick, why) => ({ text, pick, why: why === undefined ? '做不到它这一层就不算数' : why })
const rows = () => db.prepare('SELECT COUNT(*) AS n FROM intent').get().n

// ---- verifyPath：结构 ----
assert(verifyPath([seg('第一层在这里', 'root'), seg('中间那一层', 'child'), seg('顶上一层', 'new')]).reason === 'root-not-top', 'root 放中间拒收')
assert(verifyPath([seg('第一层在这里', 'child'), seg('中间那一层', 'child'), seg('推到终极这一层', 'root')]).ok, '顶层写 root 合法')
assert(verifyPath([seg('第一层在这里', 'child'), seg('远层文字不一样', 'same'), seg('更远的顶', 'new')]).reason === 'same-text-mismatch:2', 'same 不同文拒收')
assert(verifyPath([seg('第一层在这里', 'child'), seg('第一个终点在这', 'root'), seg('第二个终点在这', 'root')]).reason === 'root-only-one', '一版两个终拒收')
assert(verifyPath([seg('，，。。', 'new')]).reason === 'seg-no-substance:1', '只有标点没有内容拒收')

// ---- verifyPath：阶段门 ----
assert(verifyPath([seg('只写一层就走', 'root')], { climb: 'on' }).reason === 'path-too-shallow', 'on：只写一层拒收')
assert(verifyPath([seg('第一层在这里', 'child'), seg('第二层也写实', 'child'), seg('第三层还写实', 'new')], { climb: 'on', unlocked: false }).ok, 'on：三层、顶段 new，未解锁也照收')
assert(verifyPath([{ text: '第一层在这里', pick: 'child' }, seg('第二层也写实', 'child'), seg('第三层还写实', 'new')], { climb: 'on', unlocked: false }).reason === 'why-required:1', 'on：有一层没写自答 → why-required')
assert(verifyPath([seg('第一层在这里', 'child', '不够长'), seg('第二层也写实', 'child'), seg('第三层还写实', 'new')], { climb: 'on', unlocked: false }).reason === 'why-too-short:1', 'on：自答太短 → why-too-short')
assert(verifyPath([seg('第一层在这里', 'child', '第一层在这里就是这样'), seg('第二层也写实', 'child'), seg('第三层还写实', 'new')], { climb: 'on', unlocked: false }).reason === 'why-echo:1', 'on：自答复读那层原文 → why-echo')
assert(verifyPath([seg('第一层在这里', 'child'), seg('第二层也写实', 'child'), seg(ANCHOR_TEXT, 'root')], { climb: 'on', unlocked: false }).reason === 'unlock-missing', 'on：未解锁就标终 → unlock-missing')
assert(verifyPath([seg('第一层在这里', 'child'), seg('第二层也写实', 'child'), seg(ANCHOR_TEXT, 'root')], { climb: 'on', unlocked: true }).ok, 'on：解锁后标终可以')
assert(verifyPath([seg('第一层在这里', 'child'), seg('第二层也写实', 'child'), seg('让动机树长起来', 'root')], { climb: 'on', unlocked: true }).reason === 'root-must-be-anchor', 'on：标终但那句不是锚点 → root-must-be-anchor')
assert(verifyPath([seg('第一层在这里', 'child'), seg('第二层也写实', 'child'), seg('第三层还写实', 'new')], { climb: 'off' }).ok, 'off：旧行为不变')

// ---- submitPlan：未解锁先写两个 ----
rememberMotivationTurn('a1', { turnId: 'g1', text: '先写两版三层', step: 0, sessionId: 's1' })
const v1 = submitPlan(db, 'a1', {
  sessionId: 's1', motive: '先把两版三层写出来', source: 'user',
  items: [{ id: 'x1', text: '写第一版三层', done: false }],
  path: [seg('先把这一版写出来', 'child'), seg('写到它为了什么', 'child'), seg('让它能自己长', 'new')],
  climbMode: 'on', landMode: 'off',
})
assert(v1.ok, '第 1 版（三层、顶段 new）收下：' + (v1.reason || ''))
const g1 = climbUnlocked(db, 'a1')
assert(!g1.unlocked && g1.got === 1, '一版还没解锁')

const v2 = submitPlan(db, 'a1', {
  sessionId: 's1', motive: '同前', source: 'user',
  items: [{ id: 'x1', text: '写第一版三层', done: true }],
  path: [seg('写第二版三层', 'child'), seg('写到它为了什么', 'child'), seg('让它能自己长起来', 'new')],
  climbMode: 'on', landMode: 'off', note: '第二版',
})
const g2 = climbUnlocked(db, 'a1')
assert(v2.ok && g2.unlocked, '第 2 版之后解锁：' + JSON.stringify(g2))

const v3 = submitPlan(db, 'a1', {
  sessionId: 's1', motive: '解锁之后把这一版接到顶', source: 'user',
  items: [{ id: 'x1', text: '写第一版三层', done: true }],
  path: [seg('解锁后接上顶', 'child'), seg('一路写到它为了什么', 'child'), seg(ANCHOR_TEXT, 'root')],
  climbMode: 'on', landMode: 'off', note: '接顶',
})
assert(v3.ok, '解锁后能标终：' + (v3.reason || ''))

// 另一个「我」还没写两个，标终要被拒
rememberMotivationTurn('a2', { turnId: 'g2', text: '另一个我还没写满', step: 0, sessionId: 's2' })
const before = rows()
const bad = submitPlan(db, 'a2', {
  sessionId: 's2', motive: '另一个我还没写满两个', source: 'user',
  items: [{ id: 'y1', text: '先写一层看看', done: false }],
  path: [seg('另一个我先写一层', 'child'), seg('再写一层给它', 'child'), seg(ANCHOR_TEXT, 'root')],
  climbMode: 'on', landMode: 'off',
})
assert(!bad.ok && bad.reason === 'unlock-missing', '另一个我没写满就标终 → 拒（unlock-missing）')
assert(rows() === before, '拒收时一个节点都没多')

// ---- 读口：锁着就不吐那一句 ----
const rd = readIntentLine(db, 'a2', { conversationId: 'conv-a2' })
assert(rd.mode === 'locked', '未解锁：读口报 locked')
assert(!String(rd.text || '').includes(ANCHOR_TEXT), '未解锁：那一句一个字都不吐')

// ---- 顶只亮一次 ----
const r1 = climbRevealOnce(db, 'a1')
const r2 = climbRevealOnce(db, 'a1')
assert(r1.showed === true, '第一次亮：给看')
assert(r2.showed === false, '第二次亮：不再重复')
const r3 = climbRevealOnce(db, 'a2')
assert(r3.showed === false, '没解锁的不亮')

// ---- 树关着：off 不写节点 ----
const off = submitPlan(db, 'a1', {
  sessionId: 's1', motive: '树关着的时候也要交一版', source: 'user',
  items: [{ id: 'z1', text: '树关着也要写三层', done: false }],
  path: [seg('树关着也要写三层', 'child'), seg('往上再问一层为了什么', 'child'), seg('让它能自己长起来', 'new')],
  climbMode: 'on', landMode: 'off', note: '树的闸关着',
})
assert(off.ok && rows() === before, 'off：收下但一个节点都不写')

// ---- 终极绝不会有父（2026-11-29）----
// 旧绕法：顶段写终极原话、标 child。它不能真落成 child——那样终极会变成中间层。
// 顶段只要文字是终极那句，就必须按 root 落：无主父、链从它下面挂。
const vAnchor = submitPlan(db, 'a1', {
  sessionId: 's1', motive: '解锁之后把这一版接到终极那句', source: 'user',
  items: [{ id: 'x1', text: '写第一版三层', done: true }, { id: 'z1', text: '树关着也要写三层', done: true }],
  path: [seg('从近处接上终极那一句', 'child'), seg('先给它写打底的一层', 'child'), seg(ANCHOR_TEXT, 'child')],
  climbMode: 'on', landMode: 'write', note: '老绕法：顶段标 child',
})
assert(vAnchor.ok, '顶段写终极原话标 child 也能落：' + (vAnchor.reason || ''))
const anchorRow = db.prepare("SELECT id, anchor FROM intent WHERE text=? AND status='active'").get(ANCHOR_TEXT)
assert(!!anchorRow, '终极那句落进树了')
assert(!!anchorRow && String(anchorRow.anchor) === 'root', '落进来就是 root，不是 self')
const anchorUp = anchorRow
  ? db.prepare("SELECT COUNT(*) AS n FROM intent_edge WHERE child_id=? AND kind='main'").get(anchorRow.id).n
  : -1
assert(anchorUp === 0, '终极没有主父：绝不在别人下面')
const anchorDown = anchorRow
  ? db.prepare("SELECT COUNT(*) AS n FROM intent_edge WHERE parent_id=? AND kind='main'").get(anchorRow.id).n
  : -1
assert(anchorDown === 1, '链从终极下面挂出来，不是反过来')

console.log('\n通过 ' + pass + ' / ' + (pass + fail))
if (fail) process.exitCode = 1
