/**
 * 同义合并的向量筛（2026-11-29）。
 *
 * 为什么加：字面相似度抓不到「换了词但说的是同一件事」。
 * 实测：「让合并接上向量筛」⇄「改用向量做第一道筛」字面 0.290、向量 0.764；
 * 它俩字面永远进不了候选，向量一眼就认出来。
 *
 * 设计：
 *   - 每句话存一条向量（独立表 intent_vec，不碰 intent 表）
 *   - 交版时只算新句子，跟库里已有向量比一遍（O(n)，几千个也毫秒级）
 *   - 「找最近 K 个」抽成 nearestK，将来换 ANN 只改这一个
 *   - 这里只挑候选，合不合由上层决定
 */
import { createHash } from 'node:crypto'

export const VEC_TABLE = 'intent_vec'
const DIM_LIMIT = 4096

/** 建表（幂等）。 */
export function ensureVecTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${VEC_TABLE} (
    agent_id TEXT NOT NULL,
    intent_id TEXT NOT NULL,
    text_hash TEXT NOT NULL,
    dim INTEGER NOT NULL,
    vec BLOB NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (agent_id, intent_id)
  )`)
}

/** 句子指纹：文本变了就重算向量。 */
export function textHash(text) {
  return createHash('sha1').update(String(text || ''), 'utf8').digest('hex').slice(0, 16)
}

/** 打包成 Float32 字节（省一半内存，精度够用）。 */
export function packVec(arr) {
  const a = arr instanceof Float32Array ? arr : Float32Array.from(arr || [])
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength)
}

/** 解包。坏数据返回 null，别让一行坏账把整次筛挂掉。 */
export function unpackVec(buf) {
  try {
    if (!buf || !buf.length) return null
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    return new Float32Array(ab)
  } catch { return null }
}

/** 余弦相似度。维度不一致或空向量返回 null（不当 0 用，免得造出假候选）。 */
export function cosine(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return null
  let s = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    s += x * y
    na += x * x
    nb += y * y
  }
  if (!na || !nb) return null
  return s / (Math.sqrt(na) * Math.sqrt(nb))
}

/** 存一条向量（同一节点覆盖）。 */
export function saveVec(db, agentId, intentId, vec, text, at) {
  if (!vec || !vec.length || vec.length > DIM_LIMIT) return false
  ensureVecTable(db)
  db.prepare(`INSERT OR REPLACE INTO ${VEC_TABLE}(agent_id,intent_id,text_hash,dim,vec,at) VALUES(?,?,?,?,?,?)`)
    .run(String(agentId), String(intentId), textHash(text), vec.length, packVec(vec), String(at || new Date().toISOString()))
  return true
}

/** 这条节点的向量还对不对得上现在的文本。 */
export function vecIsFresh(db, agentId, intentId, text) {
  try {
    const row = db.prepare(`SELECT text_hash FROM ${VEC_TABLE} WHERE agent_id=? AND intent_id=?`).get(String(agentId), String(intentId))
    return !!(row && row.text_hash === textHash(text))
  } catch { return false }
}

/** 取库里的向量（由调用方给 id 列表，只取这些）。
 *  2026-11-29：改成一次 IN 查一批——原来是逐条 st.get()，10 万节点就是 10 万次 SQL。
 *  这次没换索引类型，只把查询次数从 O(n) 降到 O(n/400)，是上 ANN 之前最便宜的一步。
 */
export function loadVecs(db, agentId, ids) {
  const out = new Map()
  if (!Array.isArray(ids) || !ids.length) return out
  try {
    ensureVecTable(db)
    const CHUNK = 400
    for (let i = 0; i < ids.length; i += CHUNK) {
      const part = ids.slice(i, i + CHUNK).map(String)
      const ph = part.map(() => '?').join(',')
      const rows = db.prepare(`SELECT intent_id, vec FROM ${VEC_TABLE} WHERE agent_id=? AND intent_id IN (${ph})`)
        .all(String(agentId), ...part)
      for (const row of rows) {
        const v = unpackVec(row.vec)
        if (v) out.set(String(row.intent_id), v)
      }
    }
  } catch { /* 表没建就当没有 */ }
  return out
}

/**
 * 找最像的 K 个（纯函数，好测）。
 * items: [{ id, vec, text? }]；返回 [{ id, score, text? }] 按分数降序，低于 minScore 的不要。
 */
export function nearestK(queryVec, items, { k = 5, minScore = 0.72, exclude = [] } = {}) {
  const skip = new Set((exclude || []).map(String))
  const scored = []
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || skip.has(String(it.id))) continue
    const s = cosine(queryVec, it.vec)
    if (s == null || s < minScore) continue
    scored.push({ id: String(it.id), score: Number(s.toFixed(4)), text: it.text })
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  return scored.slice(0, Math.max(1, Math.floor(k)))
}

/** 最短编辑距离（按字算，不是按字节）。 */
export function editDistance(a, b) {
  const A = Array.from(String(a || ''))
  const B = Array.from(String(b || ''))
  if (!A.length) return B.length
  if (!B.length) return A.length
  let prev = Array.from({ length: B.length + 1 }, (_, j) => j)
  for (let i = 1; i <= A.length; i++) {
    const cur = [i]
    for (let j = 1; j <= B.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[B.length]
}

/**
 * 是不是「变体」——只差一两个字、改动落在实词上，意思其实不同。
 *
 * 为什么单列一条：库里「谱能长出会算的脑子」⇄「谱能长出会找的脑子」向量分 0.954，
 * 可它们是两种不同的能力，合了整条分支就塌了。分数高只证明主题近，不证明同一件事。
 */
export function isVariant(a, b, { maxDiff = 2 } = {}) {
  const x = String(a || '').trim()
  const y = String(b || '').trim()
  if (!x || !y || x === y) return false
  return editDistance(x, y) <= maxDiff
}

/**
 * 按「从上往下、同一个父」挑候选（纯函数，好测）。
 *
 * 2026-11-29 第三版：光看相似度判不出「能不能合」——实测
 *   「谱能长出会算的脑子」⇄「会找的脑子」0.954（两件事，不能合）
 *   「三路都能判」⇄「三路都会判」0.9895（同一件事，该合）
 * 分数高低跟「是否同一个意思」没稳定关系。所以再加一条**结构证据**：
 * 这两句下面的子节点像不像——同一件事的两个说法，通常挂着同一批下游；
 * 不同分支的兄弟各有各的下游。
 * 排序 = 0.7 相似度 + 0.3 结构重合；变体只做提示，不再直接判死（错字会被误伤）。
 *
 * nodes: [{ id, text, parentId, depth, children?: string[] }]
 * 返回 [{ depth, buckets: [{ parentId, pairs: [{ a, b, score, struct, rank, variant, evidence }] }] }]
 */
export function sameParentCandidates(nodes, vecMap, { minScore = 0.72, k = 3, maxDiff = 2 } = {}) {
  const byParent = new Map()
  const kidsOf = new Map()
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (!n) continue
    if (Array.isArray(n.children)) kidsOf.set(String(n.id), new Set(n.children.map(String)))
    if (n.parentId == null || n.parentId === '') continue
    const key = String(n.parentId)
    if (!byParent.has(key)) byParent.set(key, [])
    byParent.get(key).push(n)
  }
  const structOf = (a, b) => {
    const A = kidsOf.get(String(a)) || new Set()
    const B = kidsOf.get(String(b)) || new Set()
    if (!A.size && !B.size) return 1 // 两个都是叶子：结构上等价
    let inter = 0
    for (const x of A) if (B.has(x)) inter++
    return inter / (A.size + B.size - inter)
  }
  const groups = new Map()
  for (const [parentId, kids] of byParent) {
    if (kids.length < 2) continue
    const pairs = []
    for (let i = 0; i < kids.length; i++) {
      for (let j = i + 1; j < kids.length; j++) {
        const s = cosine(vecMap.get(String(kids[i].id)), vecMap.get(String(kids[j].id)))
        if (s == null || s < minScore) continue
        const st = structOf(kids[i].id, kids[j].id)
        const variant = isVariant(kids[i].text, kids[j].text, { maxDiff })
        pairs.push({
          a: { id: String(kids[i].id), text: String(kids[i].text) },
          b: { id: String(kids[j].id), text: String(kids[j].text) },
          score: Number(s.toFixed(4)),
          struct: Number(st.toFixed(3)),
          rank: Number((0.7 * s + 0.3 * st).toFixed(4)),
          variant,
          // 给人看的证据，不是判决：合不合仍要人（或模型）看一眼
          evidence: st === 1 ? '同结构' : (st > 0 ? '部分同下游' : '下游不同'),
        })
      }
    }
    if (!pairs.length) continue
    pairs.sort((x, y) => y.rank - x.rank || y.score - x.score)
    const depth = Math.min(...kids.map((x) => Number(x.depth) || 0))
    const key = String(depth)
    if (!groups.has(key)) groups.set(key, { depth, buckets: [] })
    groups.get(key).buckets.push({ parentId, pairs: pairs.slice(0, Math.max(1, k)) })
  }
  return [...groups.values()].sort((x, y) => x.depth - y.depth)
}
