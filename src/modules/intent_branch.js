/**
 * 路径粗定位 + 支内逐层分叉（2026-11-29）
 *
 * 为什么这么干：现在每次交版是把全库节点读出来、全库向量搬进内存再比（十万级 900ms）。
 * 实测十万节点：全量余弦只要 102ms，搬向量要 704ms——瓶颈在搬不在算。
 * 所以改成：先用整条路径的向量粗定位进哪一支（分支代表只有几十到几百个），
 * 进了支再逐层在孩子里挑，每层留 beam 条候选，最后选综合分最高那条。
 *
 * 边界：这里只找路径，不写库。落不落、合并与否由上层决定。
 */

const DEFAULTS = { branchTop: 3, beam: 3, maxDepth: 6, minBranch: 0.5 }

/** 一行节点的向量（内部用，缺的跳过）。 */
function vecOf(db, aid, ids) {
  const out = new Map()
  if (!Array.isArray(ids) || !ids.length) return out
  try {
    const ph = ids.map(() => '?').join(',')
    const rows = db.prepare(`SELECT intent_id, vec FROM intent_vec WHERE agent_id=? AND intent_id IN (${ph})`).all(String(aid), ...ids.map(String))
    for (const r of rows) {
      const v = unpack(r.vec)
      if (v) out.set(String(r.intent_id), v)
    }
  } catch { /* 表不在就当没有 */ }
  return out
}

function unpack(buf) {
  try {
    if (!buf || !buf.length) return null
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    return new Float32Array(ab)
  } catch { return null }
}

function cos(a, b) {
  if (!a || !b || a.length !== b.length) return null
  let s = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { const x = a[i], y = b[i]; s += x * y; na += x * x; nb += y * y }
  if (!na || !nb) return null
  return s / (Math.sqrt(na) * Math.sqrt(nb))
}

/** 根节点（anchor=root 或没有 main 父）。 */
function rootOf(db, aid) {
  try {
    const r = db.prepare("SELECT id FROM intent WHERE agent_id=? AND status!='removed' AND anchor='root' LIMIT 1").get(String(aid))
    if (r) return String(r.id)
    const r2 = db.prepare(`SELECT n.id FROM intent n LEFT JOIN intent_edge e ON e.child_id=n.id AND e.kind='main'
      WHERE n.agent_id=? AND n.status!='removed' AND e.parent_id IS NULL LIMIT 1`).get(String(aid))
    return r2 ? String(r2.id) : null
  } catch { return null }
}

/** 某个节点的孩子 id。 */
function kidsOf(db, aid, id) {
  try {
    return db.prepare("SELECT child_id FROM intent_edge WHERE parent_id=? AND kind='main'").all(String(id))
      .map((r) => String(r.child_id))
  } catch { return [] }
}

/**
 * 主入口。
 * @param pathVec 整条路径的平均向量（调用方算好）
 * @returns { branches, path, cosN, ms, note }
 *   branches: 粗定位挑中的分支（根的孩子）前 branchTop 个
 *   path: 支内分叉后选中的那条路径节点 id
 */
export function pickBranch(db, aid, { pathVec, branchTop = DEFAULTS.branchTop, beam = DEFAULTS.beam, maxDepth = DEFAULTS.maxDepth, minBranch = DEFAULTS.minBranch, at = null } = {}) {
  const t0 = Date.now()
  const out = { ok: false, branches: [], path: [], cosN: 0, ms: 0, note: '' }
  if (!pathVec || !pathVec.length) { out.note = 'no-path-vec'; return out }
  const root = rootOf(db, aid)
  if (!root) { out.note = 'no-root'; return out }
  const first = kidsOf(db, aid, root)
  if (!first.length) { out.note = 'root-has-no-child'; return out }

  // 1) 粗定位：只在根的孩子里比
  const fm = vecOf(db, aid, first)
  const scored = []
  for (const [id, v] of fm) {
    const s = cos(pathVec, v)
    if (s == null) continue
    out.cosN++
    scored.push({ id, score: s })
  }
  scored.sort((a, b) => b.score - a.score)
  out.branches = scored.slice(0, Math.max(1, branchTop))
  if (!out.branches.length || out.branches[0].score < minBranch) { out.note = 'no-branch-close-enough'; out.ms = Date.now() - t0; return out }

  // 2) 支内逐层分叉（beam）
  let cur = out.branches.map((b) => ({ id: b.id, score: b.score, path: [b.id] }))
  for (let depth = 0; depth < maxDepth; depth++) {
    const next = []
    for (const n of cur) {
      const kids = kidsOf(db, aid, n.id)
      if (!kids.length) { next.push({ ...n, end: true }); continue }
      const km = vecOf(db, aid, kids)
      const picks = []
      for (const [kid, v] of km) {
        const s = cos(pathVec, v)
        if (s == null) continue
        out.cosN++
        picks.push({ id: kid, score: s })
      }
      picks.sort((a, b) => b.score - a.score)
      for (const p of picks.slice(0, beam)) next.push({ id: p.id, score: n.score + p.score, path: [...n.path, p.id] })
    }
    if (!next.length) break
    cur = next.sort((a, b) => b.score - a.score).slice(0, beam)
  }
  out.path = cur[0] ? cur[0].path : []
  out.ok = out.path.length > 0
  out.ms = Date.now() - t0
  return out
}
