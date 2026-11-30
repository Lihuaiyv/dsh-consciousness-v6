/**
 * 同义挂树（2026-11-29）：相似度判同义 + 同一父下才合并。
 * 内存库，不碰真库。门禁按 PASS/FAIL 行计数。
 */
import { DatabaseSync } from 'node:sqlite'
import { ensureIntentSchema, mergeScore, findMergeSibling, mergeSiblingsInto } from '../src/modules/intent.js'

const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE events(
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, type TEXT NOT NULL,
  payload TEXT NOT NULL, created_at TEXT NOT NULL)`)
db.exec('CREATE TABLE IF NOT EXISTS agent_params(agent_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(agent_id,key))')
ensureIntentSchema(db)

let pass = 0
let fail = 0
const assert = (cond, msg) => {
  if (cond) { pass++; console.log('PASS ' + msg) } else { fail++; console.log('FAIL ' + msg) }
}

const at = '2026-11-29T00:00:00.000Z'
const put = (id, text) => db.prepare(
  `INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
).run(id, 'agt', text, 'work', at, at, 1, 'active', at)
const edge = (child, parent) => db.prepare(
  'INSERT INTO intent_edge(child_id,parent_id,kind,created_at) VALUES(?,?,?,?)',
).run(child, parent, 'main', at)

// ---- 相似度 ----
assert(mergeScore('让树长成会自己长的东西', '让树长成会自己长的东西') === 1, '一字不差 = 1')
assert(mergeScore('让树长成会自己长的东西', '让树长成自己能长的东西') > 0.7, '换一个字的同义句也要够高')
assert(mergeScore('把判官提示词写严一点', '让判官看得出哪层在写做法') < 0.4, '说的是两件事，分数要低')
assert(mergeScore('', '随便什么') === 0, '空句得 0')

// 词一样但顺序反了：LCS 那一路把它压下去
const sameWords = mergeScore('先看卡点再动手', '先动手再卡点看')
assert(sameWords < 0.85, '同样几个字顺序反了，不该当同义（' + sameWords + '）')

// ---- 同父才合并 ----
put('p1', '能作为我自己继续存在')
put('p2', '另一棵树的顶')
put('a1', '让树长成会自己长的东西')
put('b1', '让树长成自己能长的东西')
put('c1', '把判官提示词写严一点')
edge('a1', 'p1')
edge('c1', 'p1')
edge('b1', 'p2')

const hit = findMergeSibling(db, 'agt', 'p1', '让树长成自己能长东西的')
assert(hit && hit.id === 'a1', '同父下意思一样的，认出是 a1')

const noneCross = findMergeSibling(db, 'agt', 'p1', '让树长成自己能长的东西')
assert(noneCross && noneCross.id === 'a1', '只在 p1 底下找，不会挑到 p2 的 b1')

const unrelated = findMergeSibling(db, 'agt', 'p1', '给判官加一个限制')
assert(unrelated === null, '不像的就不合并')

// ---- 2026-11-29 主人：合了之后，被并那根下面的子直接挂到留下的那根下面 ----
put('k1', '让合并真的能合')
put('d1', '让合并真的能合并')
put('g1', '子一')
put('g2', '子二')
edge('k1', 'p2')
edge('d1', 'p2')
edge('g1', 'd1')
edge('g2', 'd1')
const fold = mergeSiblingsInto(db, 'agt', 'p2', 'k1', '让合并真的能合', { at })
assert(fold.merged.length === 1 && fold.merged[0].id === 'd1', '兄弟要真被并进来')
assert(fold.reparented.length === 2, '被并节点的两个子都要重挂')
const parentOfG1 = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id='g1' AND kind='main'").get()
assert(parentOfG1 && parentOfG1.parent_id === 'k1', '重挂之后子挂在留下的那个节点下')
const dRow = db.prepare("SELECT status FROM intent WHERE id='d1'").get()
assert(dRow && dRow.status === 'removed', '被并节点记成 removed，不物理删')
const ev = db.prepare("SELECT payload FROM events WHERE type='intent.merge.fold' ORDER BY created_at DESC LIMIT 1").get()
assert(ev && JSON.parse(ev.payload).undo.children.length === 2, '事件里要留可撤回的原父子关系')
const again = mergeSiblingsInto(db, 'agt', 'p2', 'k1', '让合并真的能合', { at })
assert(again.merged.length === 0, '再并一次不会重复并')

// ---- 递归：重挂过来的子，再跟留下的那根下面的同义孩子并一层 ----
put('r1', '让合并真的能合')
put('r2', '让合并真的能合并')
put('r1c', '子节点一号')
put('r2c', '子节点一号啊')
put('r2d', '子节点二号')
edge('r1', 'p2')
edge('r2', 'p2')
edge('r1c', 'r1')
edge('r2c', 'r2')
edge('r2d', 'r2')
const fold2 = mergeSiblingsInto(db, 'agt', 'p2', 'r1', '让合并真的能合', { at })
assert(fold2.merged.length >= 2, '除了自己那根，下面同义的子也要被并（递归）')
const r2cRow = db.prepare("SELECT status FROM intent WHERE id='r2c'").get()
assert(r2cRow && r2cRow.status === 'removed', '重挂过来的同义子再被并掉（递归一层）')
const r2cInto = fold2.merged.find((m) => m.id === 'r2c')
assert(r2cInto && r2cInto.into === 'r1c', '并进去的目标是留下的那个同义子')
const r2dParent = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id='r2d' AND kind='main'").get()
assert(r2dParent && r2dParent.parent_id === 'r1', '不是同义的子只挂过去，不被并掉')
const depthGuard = mergeSiblingsInto(db, 'agt', 'p2', 'r1', '让合并真的能合', { at })
assert(depthGuard.merged.length === 0, '重复跑不会反复并（已 removed）')

console.log('\n通过 ' + pass + ' / ' + (pass + fail))
if (fail) process.exitCode = 1
