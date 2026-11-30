/**
 * 向量筛（intent_vec）的单元测试。
 * 只测纯函数和一张内存表：不碰真库、不调模型。
 */
import { DatabaseSync } from 'node:sqlite'
import {
  cosine, packVec, unpackVec, saveVec, loadVecs, vecIsFresh, nearestK, textHash, ensureVecTable,
  editDistance, isVariant, sameParentCandidates,
} from '../src/modules/intent_vec.js'

let pass = 0
let fail = 0
function assert(ok, msg) {
  if (ok) { pass++; return }
  fail++
  console.error('FAIL: ' + msg)
}

// 1) 打包/解包来回一致
const v = [0.1, -0.2, 0.3, 0.4]
const back = unpackVec(packVec(v))
assert(back && back.length === 4 && Math.abs(back[0] - 0.1) < 1e-6, '打包解包要还原（Float32 精度内）')

// 2) 坏数据不炸
assert(unpackVec(Buffer.from('x')) === null, '坏字节要返回 null 而不是抛')

// 3) 余弦：同向 1、正交 0、维度不等 null
assert(Math.abs(cosine([1, 0], [1, 0]) - 1) < 1e-9, '同向余弦为 1')
assert(Math.abs(cosine([1, 0], [0, 1])) < 1e-9, '正交余弦为 0')
assert(cosine([1, 0], [1, 0, 0]) === null, '维度不一致要返回 null')

// 4) 存取：能存能取，文本变了就不新鲜
const db = new DatabaseSync(':memory:')
ensureVecTable(db)
assert(saveVec(db, 'a1', 'i1', [1, 0, 0], '让它能跑下去'), '存向量要成功')
assert(vecIsFresh(db, 'a1', 'i1', '让它能跑下去'), '文本没变要算新鲜')
assert(!vecIsFresh(db, 'a1', 'i1', '换了个说法'), '文本变了就不是新鲜向量（要重算）')
assert(!saveVec(db, 'a1', 'i2', [], '空向量'), '空向量不许入库')

const loaded = loadVecs(db, 'a1', ['i1', 'missing'])
assert(loaded.size === 1 && loaded.has('i1'), '只取存在的那些，缺的跳过')

// 5) 最近 K：排序、阈值、排除、条数
const items = [
  { id: 'x1', vec: Float32Array.from([1, 0]), text: '甲' },
  { id: 'x2', vec: Float32Array.from([0.9, 0.1]), text: '乙' },
  { id: 'x3', vec: Float32Array.from([0, 1]), text: '丙' },
]
const top = nearestK(Float32Array.from([1, 0]), items, { k: 2, minScore: 0.7 })
assert(top.length === 2 && top[0].id === 'x1', '最像的排第一，条数按 k')
assert(top.every((t) => t.score >= 0.7), '低于阈值的不要（正交那个被筛掉）')

const noSelf = nearestK(Float32Array.from([1, 0]), items, { k: 5, minScore: 0, exclude: ['x1'] })
assert(!noSelf.some((t) => t.id === 'x1'), 'exclude 里的不许出现（自己别跟自己合）')

// 6) 指纹：同样文字同指纹，不同文字不同指纹
assert(textHash('一样') === textHash('一样') && textHash('一样') !== textHash('不一样'), '指纹要认字面变化')

// 7) 编辑距离与「变体」判定（只差一两个字但意思不同的，不许合）
assert(editDistance('会算的脑子', '会找的脑子') === 1, '一个字之差要算 1')
assert(editDistance('让合并接上向量筛', '把向量筛接进合并') > 2, '换说法要大于 2')
assert(isVariant('谱能长出会算的脑子', '谱能长出会找的脑子'), '只差一个字要判成变体')
assert(!isVariant('让合并接上向量筛', '把向量筛接进合并'), '换说法的不是变体')
assert(!isVariant('同一句', '同一句'), '完全相同不算变体')

// 8) 同父逐层候选：只看同一个父，且按层深从上往下排
const nodes = [
  { id: 'p1', text: '父一', parentId: null, depth: 0 },
  { id: 'p2', text: '父二', parentId: null, depth: 0 },
  { id: 'a1', text: '让合并接上向量筛', parentId: 'p1', depth: 1 },
  { id: 'a2', text: '把向量筛接进合并', parentId: 'p1', depth: 1 },
  { id: 'a3', text: '谱能长出会算的脑子', parentId: 'p1', depth: 1 },
  { id: 'a4', text: '谱能长出会找的脑子', parentId: 'p1', depth: 1 },
  { id: 'b1', text: '让合并接上向量筛', parentId: 'p2', depth: 3 },
  { id: 'b2', text: '把向量筛接进合并', parentId: 'p2', depth: 3 },
]
const vm = new Map([
  ['a1', Float32Array.from([1, 0, 0])],
  ['a2', Float32Array.from([0.98, 0.02, 0])],
  ['a3', Float32Array.from([0, 1, 0])],
  ['a4', Float32Array.from([0, 0.99, 0.01])],
  ['b1', Float32Array.from([1, 0, 0])],
  ['b2', Float32Array.from([0.9, 0.1, 0])],
])
const groups = sameParentCandidates(nodes, vm, { minScore: 0.72, k: 3 })
assert(groups.length === 2 && groups[0].depth === 1 && groups[1].depth === 3, '要按层深从上往下排')
const p1pairs = groups[0].buckets.find((b) => b.parentId === 'p1').pairs
assert(p1pairs.some((p) => p.variant === false), 'p1 下有真同义的对子')
assert(p1pairs.some((p) => p.variant === true), 'p1 下「会算/会找」要标成变体')
assert(!groups.some((g) => g.buckets.some((b) => b.pairs.some((p) => p.a.id === 'a1' && p.b.id === 'b2'))), '跨父的不许出现在候选里')

// 9) 结构证据：同结构（同样都是叶子 / 挂同一批下游）要比下游不同的排前面
const nodes2 = [
  { id: 'p', text: '父', parentId: null, depth: 0, children: ['a1', 'a2', 'a3'] },
  { id: 'a1', text: '把判官做成三路都能判', parentId: 'p', depth: 1, children: ['c1'] },
  { id: 'a2', text: '把判官做成三路都会判', parentId: 'p', depth: 1, children: ['c1'] },
  { id: 'a3', text: '谱能长出会算的脑子', parentId: 'p', depth: 1, children: ['c2'] },
  { id: 'c1', text: '子一', parentId: 'a1', depth: 2, children: [] },
  { id: 'c2', text: '子二', parentId: 'a3', depth: 2, children: [] },
]
const vm2 = new Map([
  ['a1', Float32Array.from([1, 0])],
  ['a2', Float32Array.from([0.99, 0.01])],
  ['a3', Float32Array.from([0.995, 0.005])],
])
const g2 = sameParentCandidates(nodes2, vm2, { minScore: 0.72, k: 5 })
const all = g2[0].buckets[0].pairs
const firstPair = all[0]
assert(firstPair.a.id === 'a1' && firstPair.b.id === 'a2', '同下游的那对要排第一（哪怕分数略低）')
assert(firstPair.struct === 1 && firstPair.evidence === '同结构', '同下游要标成同结构')
const cross = all.find((x) => (x.a.id === 'a1' && x.b.id === 'a3') || (x.a.id === 'a3' && x.b.id === 'a1'))
assert(cross && cross.struct === 0 && cross.evidence === '下游不同', '下游不同要标出来，不当同一件事')
assert(typeof firstPair.rank === 'number' && firstPair.rank <= 1, 'rank 要是 0..1 的数')

console.log('\n通过 ' + pass + ' / ' + (pass + fail))
if (fail) process.exitCode = 1
