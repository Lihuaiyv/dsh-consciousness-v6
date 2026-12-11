/**
 * 软刀（node 版）—— W9 前置，2026-12-11。
 *
 * 移植自 `scratch/softknife.py`（2026-12-05 定稿 / 12-06 切法定稿）：
 *   一天的「总结后动机」切成一堆「同一件事」，每堆再交 14B 起名。
 *   距离只有两种语义：总结语义 ×w（默认 0.75）+ 轮内语义 ×(1-w)；时间/轮距/会话不看。
 *   切法唯一：目标块数 K = max(6, round(句数 ÷ per))；往下走的一段（剩余刀数 × win）
 *   里挑落差最大的一刀。
 *
 * 这里只放纯函数：距离、层次聚类、刀口、起名提示词与回包解析。
 * 不碰 DB、不调模型——夜间步（W9）在夜间管线里接它，出向量走本地唯一通道
 * `gatewayEmbed(..., { block: BLOCK.night, label: 'embed:motive' })`。
 */

export const SF = {
  DECOMMON: 1, // 去掉几个「大家都有的方向」（numpy SVD 取第一主成分，这里用幂迭代）
  IDF: 0.25, // 稀有度压维指数
  DEFAULT_W: 0.75,
  DEFAULT_PER: 8,
}

/** 行向量 L2 归一化；全零向量原样返回（防 0/0）。 */
export function normalize(v) {
  let s = 0
  for (const x of v) s += x * x
  s = Math.sqrt(s)
  if (!s) return v.slice()
  return v.map((x) => x / s)
}

/** Python 的 round()：四舍六入五成双（对齐 py 版切法的 2.5→2）。 */
export function pyRound(x) {
  const f = Math.floor(x)
  const diff = x - f
  if (diff === 0.5) return f % 2 === 0 ? f : f + 1
  return Math.round(x)
}

/**
 * 去掉「大家都有的方向」的那一维（对齐 numpy SVD 取第一主成分）：
 * 在 n×n Gram 矩阵上做幂迭代求最大特征向量 u，再 v = Xᵀu（X 的最大右奇异向量）。
 * 只在 n 维迭代，比在 768 维上直接迭代收敛快、也稳。
 * X：行向量数组（等长）。返回与行等长的方向向量。
 */
export function topComponent(X, iters = 80) {
  const n = X.length
  const d = X[0] ? X[0].length : 0
  if (!n || !d) return []
  const G = Array.from({ length: n }, () => new Float64Array(n))
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      let s = 0
      for (let k = 0; k < d; k++) s += X[i][k] * X[j][k]
      G[i][j] = s
      G[j][i] = s
    }
  }
  let u = new Float64Array(n)
  for (let i = 0; i < n; i++) u[i] = i % 2 === 0 ? 1 : -1
  let nu = Math.sqrt(n) || 1
  for (let i = 0; i < n; i++) u[i] /= nu
  for (let it = 0; it < iters; it++) {
    const y = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      let s = 0
      for (let j = 0; j < n; j++) s += G[i][j] * u[j]
      y[i] = s
    }
    let ss = 0
    for (let i = 0; i < n; i++) ss += y[i] * y[i]
    nu = Math.sqrt(ss) || 1
    for (let i = 0; i < n; i++) u[i] = y[i] / nu
  }
  const v = new Float64Array(d)
  for (let i = 0; i < n; i++) {
    const c = u[i]
    for (let j = 0; j < d; j++) v[j] += c * X[i][j]
  }
  let vn = 0
  for (let j = 0; j < d; j++) vn += v[j] * v[j]
  vn = Math.sqrt(vn) || 1
  for (let j = 0; j < d; j++) v[j] /= vn
  return Array.from(v)
}

/** 目标块数：max(6, round(句数 ÷ per))。空输入返回 0。 */
export function targetBlocks(n, per = SF.DEFAULT_PER) {
  if (!n) return 0
  return Math.max(6, pyRound(n / per))
}

/**
 * 两路语义的加权距离矩阵（与 py 的 distance() 同算法）：
 *   归一 → 去均值 → 去 DECOMMON 个共同方向 → IDF 压维 → w·(1 - 总结余弦)；
 *   若每条都有 inner，再 + (1-w)·(1 - 轮内余弦)。
 * recs: [{ vec:number[], inner?:number[]|null }]；返回 n×n 距离，对角为 0。
 */
export function distance(recs, w = SF.DEFAULT_W) {
  const n = recs.length
  if (!n) return []
  const d = recs[0].vec.length
  const V0 = recs.map((r) => normalize(r.vec))
  const mean = new Float64Array(d)
  for (const row of V0) for (let j = 0; j < d; j++) mean[j] += row[j] / n
  const Vc = V0.map((row) => {
    const o = new Float64Array(d)
    for (let j = 0; j < d; j++) o[j] = row[j] - mean[j]
    return o
  })
  for (let c = 0; c < SF.DECOMMON; c++) {
    const comp = topComponent(Vc.map((r) => Array.from(r)))
    for (let i = 0; i < n; i++) {
      let s = 0
      for (let j = 0; j < d; j++) s += Vc[i][j] * comp[j]
      for (let j = 0; j < d; j++) Vc[i][j] -= s * comp[j]
    }
  }
  let V = Vc.map((row) => normalize(Array.from(row)))
  const present = new Float64Array(d)
  for (const row of V) for (let j = 0; j < d; j++) if (Math.abs(row[j]) > 0.02) present[j] += 1 / n
  V = V.map((row) => {
    const o = row.map((x, j) => x * Math.pow(present[j] + 0.01, -SF.IDF))
    return normalize(o)
  })
  const D = V.map(() => new Float64Array(n))
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue
      let dot = 0
      for (let k = 0; k < d; k++) dot += V[i][k] * V[j][k]
      D[i][j] = w * (1 - dot)
    }
  }
  const allInner = recs.every((r) => Array.isArray(r.inner) && r.inner.length)
  if (allInner && w < 1) {
    const IV = recs.map((r) => normalize(r.inner))
    const dim = IV[0].length
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue
        let dot = 0
        for (let k = 0; k < dim; k++) dot += IV[i][k] * IV[j][k]
        D[i][j] += (1 - w) * (1 - dot)
      }
    }
  }
  return D
}

/** 平均连接层次聚类：把 n 句并到 k 块，返回每块的索引（块内升序、块间按最小下标）。 */
export function hac(D, k) {
  const n = D.length
  const Dm = D.map((r) => Float64Array.from(r))
  for (let i = 0; i < n; i++) Dm[i][i] = Infinity
  const size = new Float64Array(n).fill(1)
  const mem = Array.from({ length: n }, (_, i) => [i])
  const act = Array.from({ length: n }, (_, i) => i)
  while (act.length > k && act.length > 1) {
    let best = Infinity
    let ai = -1
    let bi = -1
    for (let a = 0; a < act.length; a++) {
      for (let b = a + 1; b < act.length; b++) {
        const dd = Dm[act[a]][act[b]]
        if (dd < best) { best = dd; ai = a; bi = b }
      }
    }
    if (ai < 0) break
    const i = act[ai]
    const j = act[bi]
    const si = size[i]
    const sj = size[j]
    for (let m = 0; m < n; m++) {
      const nd = (si * Dm[i][m] + sj * Dm[j][m]) / (si + sj)
      Dm[i][m] = nd
      Dm[m][i] = nd
    }
    Dm[i][i] = Infinity
    for (let m = 0; m < n; m++) {
      Dm[j][m] = Infinity
      Dm[m][j] = Infinity
    }
    size[i] = si + sj
    for (const x of mem[j]) mem[i].push(x)
    act.splice(act.indexOf(j), 1)
  }
  return act.map((a) => mem[a].slice().sort((x, y) => x - y)).sort((a, b) => a[0] - b[0])
}

/**
 * 选刀口（2026-12-06 定稿）：target 只用来定「从哪儿开始往下走」。
 * 往下走的一段 = 剩余刀数 × win（默认 0.5），在这一段里挑落差最大的一刀。
 * 返回块数 K；实际聚类用 hac(D, K)。
 */
export function cutK(D, target, win = 0.5) {
  const n = D.length
  if (n <= 1) return 1
  const Dm = D.map((r) => Float64Array.from(r))
  for (let i = 0; i < n; i++) Dm[i][i] = Infinity
  const size = new Float64Array(n).fill(1)
  const act = Array.from({ length: n }, (_, i) => i)
  const heights = []
  while (act.length > 1) {
    let best = Infinity
    let ai = -1
    let bi = -1
    for (let a = 0; a < act.length; a++) {
      for (let b = a + 1; b < act.length; b++) {
        const dd = Dm[act[a]][act[b]]
        if (dd < best) { best = dd; ai = a; bi = b }
      }
    }
    if (ai < 0) break
    heights.push(best)
    const i = act[ai]
    const j = act[bi]
    const si = size[i]
    const sj = size[j]
    for (let m = 0; m < n; m++) {
      const nd = (si * Dm[i][m] + sj * Dm[j][m]) / (si + sj)
      Dm[i][m] = nd
      Dm[m][i] = nd
    }
    Dm[i][i] = Infinity
    for (let m = 0; m < n; m++) {
      Dm[j][m] = Infinity
      Dm[m][j] = Infinity
    }
    size[i] = si + sj
    act.splice(act.indexOf(j), 1)
  }
  const gmap = new Map()
  for (let t = 1; t < heights.length; t++) gmap.set(t, heights[t] - heights[t - 1])
  const k0 = Math.min(Math.max(2, pyRound(target || 2)), Math.max(2, n - 1))
  const ts = [...gmap.keys()].filter((t) => t >= n - k0).sort((a, b) => a - b)
  if (!ts.length) return k0
  const span = Math.max(1, pyRound(ts.length * win))
  const seg = ts.slice(0, span)
  let pick = seg[0]
  for (const t of seg) if (gmap.get(t) > gmap.get(pick)) pick = t
  return n - pick
}

/** 起名提示词（照抄 py 的 sys_prompt；喂总结动机 + 轮内动机）。 */
export const NAME_SYSTEM = '下面是一天里同一件事的两路说法：一路是总结后的动机（这件事最后为了什么），'
  + '一路是当时那一轮的动机（当时想干什么）。请给这件事的动机起一个总名字'
  + '（不超过 16 字，要具体，要有具体的指向的对象），'
  + '再写一句它整体是为了什么（不超过 40 字）。只回 JSON：{"name":"...","motive":"..."}'

export function namePrompt(texts, inners = []) {
  const body = '总结后动机：\n' + texts.map((t) => '- ' + t).join('\n')
    + '\n\n轮内动机：\n' + inners.filter(Boolean).map((t) => '- ' + t).join('\n')
  return { system: NAME_SYSTEM, text: body }
}

/** 从模型回包里取 name / motive（容忍前后废话）。 */
export function parseName(raw) {
  const s = String(raw || '')
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a < 0 || b <= a) return { name: '', motive: '' }
  try {
    const o = JSON.parse(s.slice(a, b + 1))
    return { name: String(o.name || ''), motive: String(o.motive || '') }
  } catch {
    return { name: '', motive: '' }
  }
}
