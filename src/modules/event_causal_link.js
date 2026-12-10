/**
 * 因果库·写（2026-12-07）：件间（level 0）判边，全部模型判，规则不参与任何关系判断。
 * 设计：docs/功能/1-记忆-读与联想/设计-因果库-存写读忘-2026-12-07.md（§3 存、§4 写、§7 忘）。
 *
 * 一件新事 B 的流水：范围（图自己长出来，不判）→ triage（模型挑线）→ 接缝判（模型，一对一次）
 *   → 核验（代码：证据去空白后逐字在碎片里）→ 反事实（模型，只对因果族）→ 写一行。
 * 节点 id 空间：只写 `ev2_*`（件）。旧 `hev_*` 一条不写不迁。
 *
 * 红线：
 *   - 不改 events_v2 / event_edges 表结构；边只追加，作废只用 valid_to 封口；
 *   - 模型没给出可用输出 ≠ none：不写 rejected、不写 done 账，只记 fail；
 *   - 本地模型只走 local_llm → local_gateway 那条队列，标签 causal: 前缀（夜间整理块）。
 */
import crypto from 'node:crypto'
import { feelDeltaOf } from './event_digest.js'

/**
 * 判词版本。r1 = 初稿；r2 = 金标 60 对上跑真 14B 后第一轮改（evidence 只抄一句、enable 收紧、加例子）；
 * r3 = 第二轮（因果族加 uses 核验、related 也要证据、resolve 收紧、反事实默认关、证据下限 8 字）；
 * r4 = 第三轮（related / 因果族要 shared 共同对象且两边原话里都有、none 改写成「换话题」、置信度不再拦 related）；
 * r5 = 第四轮（核验改成「最长逐字连续段」、置信度 0 当没给不拦、shared 允许 2 字；判词正文不变）；
 * r6 = 件内判词重写（r5 试点里 14B 把每一问一答都当转折：28 件 85 条，改成只认「推翻 / 纠正 / 放弃 / 卡住 / 收口」、给反例、最多 2 对）；件间判词与 r5 相同。
 */
export const RUBRIC = 'r8'
export const CAUSAL = ['cause', 'enable', 'prevent', 'revise', 'resolve', 'contradict']
export const KINDS = [...CAUSAL, 'same_as', 'subevent', 'related', 'none']
const KIND_ALIAS = { same: 'same_as', sub: 'subevent' }

/** 档位 → pull（计划-大因果体-pull标定）。contradict 取负；其余固定。 */
export const TIER_PULL = { 3: 0.9, 2: 0.7, 1: 0.5 }
export const FIXED_PULL = { related: 0.2, same_as: 1, subevent: 0.6, none: 0 }
/** 证据 / uses 去空白后至少几个字（中文口语常有 8~9 字的短句；只在这一对的碎片里逐字比，碰巧撞上的概率可以忽略）。 */
export const EVIDENCE_MIN = 8
export const CONFIRM_CONF = 0.7
export const CAPS = { causalIn: 4, strong: 6, related: 3, subevent: 2 }
export const FAIL_MAX = 3
/** 范围起手值（P1 用金标标定，不是定论）。 */
export const SCOPE = {
  halfLifeDays: 7, dirUp: 0.7, stopRatio: 0.25, relatedHop: 0.6, maxLines: 40, flatDrop: 0.05, maxHops: 6, maxPicks: 4,
}

const toList = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : [] } catch { return [] } }
const extraOf = (r) => { try { return JSON.parse((r && r.extra) || '{}') || {} } catch { return {} } }
const strip = (s) => String(s || '').replace(/[\s\u3000]+/g, '')
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n)
const sha = (parts) => crypto.createHash('sha1').update(parts.join('\u0001')).digest('hex').slice(0, 16)

export function normKind(k) {
  const x = String(k || '').trim().toLowerCase()
  return KIND_ALIAS[x] || x
}

export function pullOf(kind, tier) {
  const k = normKind(kind)
  if (CAUSAL.includes(k)) {
    const p = TIER_PULL[Number(tier)] != null ? TIER_PULL[Number(tier)] : TIER_PULL[1]
    return k === 'contradict' ? -p : p
  }
  return FIXED_PULL[k] != null ? FIXED_PULL[k] : 0
}

export function parseJson(raw) {
  const s = typeof raw === 'string' ? raw : (raw && typeof raw === 'object' ? String(raw.text ?? '') : '')
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null)
  try { const v = obj(JSON.parse(s)); if (v) return v } catch { /* 往下抠 */ }
  const i = s.indexOf('{'), j = s.lastIndexOf('}')
  if (i >= 0 && j > i) { try { return obj(JSON.parse(s.slice(i, j + 1))) } catch { /* 放弃 */ } }
  return null
}

/* ---------------- 方向 ---------------- */

/**
 * A 比 B 早。arrow = 谁是上游（A_to_B：A 是因 / 被改写 / 被收口 / 小件）。
 * 返回 { from, to, direction }；none 返回 null。
 */
export function orient(kind, arrow, aId, bId) {
  const k = normKind(kind)
  if (k === 'none') return null
  const ar = String(arrow || '').trim()
  if (['same_as', 'related', 'contradict'].includes(k)) return { from: aId, to: bId, direction: 'both' }
  if (ar === 'A_to_B') return { from: aId, to: bId, direction: 'forward' }
  if (ar === 'B_to_A') return { from: bId, to: aId, direction: 'forward' }
  return { from: aId, to: bId, direction: 'uncertain' }
}

/* ---------------- 碎片 / 接缝 / 证据 ---------------- */

export function loadEvent(db, aid, id) {
  return db.prepare('SELECT id, session_id, day, start_at, end_at, title, summary, quotes, cues, status, extra FROM events_v2 WHERE agent_id=? AND id=?').get(aid, id) || null
}

/** 一件的碎片，按先后；剔掉机器消息。 */
export function fragmentsOf(db, aid, eventId) {
  try {
    return db.prepare(`SELECT f.id, f.role, f.seq, f.turn_id, f.text, f.created_at
      FROM event_members m JOIN fragments f ON f.id = m.fragment_id
      WHERE m.event_id=? AND f.agent_id=? AND COALESCE(f.form,'text')<>'machine'
      ORDER BY f.created_at, f.seq`).all(eventId, aid)
  } catch { return [] }
}

const roleName = (r) => (r === 'user' ? '主人' : '我')

/** A 收尾 / B 开头各取约 chars 字；长段落 A 保尾、B 保头。 */
export function seamOf(fragsA, fragsB, { chars = 1500, per = 700 } = {}) {
  const tail = []
  let n = 0
  for (let i = fragsA.length - 1; i >= 0 && n < chars; i--) {
    const t = String(fragsA[i].text || '').replace(/\s+/g, ' ').trim()
    if (!t) continue
    const room = Math.min(per, chars - n)
    const piece = t.length > room ? '…' + t.slice(t.length - room) : t
    tail.unshift(`${roleName(fragsA[i].role)}：${piece}`)
    n += piece.length
  }
  const head = []
  n = 0
  for (let i = 0; i < fragsB.length && n < chars; i++) {
    const t = String(fragsB[i].text || '').replace(/\s+/g, ' ').trim()
    if (!t) continue
    const room = Math.min(per, chars - n)
    const piece = t.length > room ? t.slice(0, room) + '…' : t
    head.push(`${roleName(fragsB[i].role)}：${piece}`)
    n += piece.length
  }
  return { tail: tail.join('\n'), head: head.join('\n') }
}

/**
 * 核验证据（代码，不是判断）：去掉空白后，在 A 或 B 的碎片里逐字找到；去空白后 ≥minLen 字。
 * 返回 { ok, side, frag }。side 优先取模型自称的那边，找不到再看另一边。
 */
export function verifyEvidence(evidence, fragsA, fragsB, { minLen = EVIDENCE_MIN, side = '', extraA = '', extraB = '' } = {}) {
  // 2026-12-08（主人：「放松一些，让边连得更多」）：原话之外也认「标题 + 摘要」——模型常抄的是摘要里的说法。
  // 命中标题/摘要时 frag 记空（不是原话碎片），写进 reason.verify='title'。
  const extraFrag = (t, tag) => (t ? [{ id: 'extra:' + tag, text: t }] : [])
  // 2026-12-09（W4.5/J1）：原话放前、标题摘要放后——让 frag='' 真正表示「只有标题/摘要才有」，
  // 不再被摘要先撞、把出处记空。
  const fA = [...fragsA, ...extraFrag(extraA, 'A')]
  const fB = [...fragsB, ...extraFrag(extraB, 'B')]
  const order = String(side).toUpperCase() === 'B' ? [['B', fB], ['A', fA]] : [['A', fA], ['B', fB]]
  const hit = (h) => h && { ...h, frag: String(h.frag).startsWith('extra:') ? '' : h.frag }
  const find = (ev) => {
    for (const [s, list] of order) for (const f of list) if (strip(f.text).includes(ev)) return { ok: true, side: s, frag: f.id, evidence: ev }
    return null
  }
  const whole = strip(evidence)
  if (whole.length >= minLen) { const h = hit(find(whole)); if (h) return { ...h, evidence: String(evidence).trim() } }
  // 14B 实测（2026-12-07，金标 60 对）：整句核验通过率只有 27%——它常把「主人：/我：」前缀、「…」省略号、
  // 跨碎片的几行连着抄。拆成段，只要有一段（≥minLen 字）能在碎片里逐字找到，就算真的引过原话；
  // 存下来的是这一段，不是模型那一整坨。仍然是逐字匹配，不模糊。
  const segs = String(evidence || '').split(/[\r\n]+|…|\.{3}|(?:^|[\s"“「])(?:主人|我)[：:]/).map(strip).filter((s) => s.length >= minLen).sort((a, b) => b.length - a.length)
  for (const sg of segs) { const h = hit(find(sg)); if (h) return h }
  // 最后一道：14B 常常抄着抄着就开始改写 / 续写（金标 60 对实测，uses 里「前 31/75 字相同」这类）。
  // 取证据和某个碎片之间**最长的逐字连续段**，要求 ≥minLen 字且 ≥ 证据长度的 30%——连续逐字，不模糊；存下来的就是这一段。
  const e = strip(evidence)
  if (e.length >= minLen) {
    let best = null
    for (const [s, list] of order) {
      for (const f of list) {
        const run = longestRun(e, strip(f.text))
        if (run.length >= minLen && run.length >= e.length * 0.3 && (!best || run.length > best.text.length)) best = { text: run, side: s, frag: f.id }
      }
    }
    if (best) return { ok: true, side: best.side, frag: best.frag, evidence: best.text.slice(0, 80) }
  }
  return { ok: false, side: '', frag: '', evidence: '' }
}

/**
 * 严格侧核验（2026-12-09 W4.6/D）：证据必须能在**指定的那一侧**逐字找到，不许回头查另一边。
 *
 * 为什么要有它：verifyEvidence 的 `side` 只是**搜索顺序**（先查 B，查不到照样回头查 A）。
 * E10 当时拿 `side='B'` 当「严格证据侧」测，测的其实是顺序噪声（-3）——方法至今没被真正判过。
 * 因果族的语义是「B 用了 A 的东西」，uses 已经只在 A 的碎片里找；证据这边也只在 B 侧找，
 * 两边都不许跨侧兜底，才是真强制。
 *
 * @param {string} evidence 模型抄的证据原话
 * @param {Array<{id:string,text:string}>} frags 只传被强制的那一侧（因果族传 B 的碎片）
 * @param {{minLen?:number}} [opts]
 * @returns {{ok:boolean, side:string, frag:string, evidence:string}} ok 时 side 恒为 'B'
 */
export function verifyStrictSide(evidence, frags, opts = {}) {
  // 把另一侧传空：verifyEvidence 里 A 的候选列表为空，就只剩这一侧可查，不会跨侧兜底。
  const v = verifyEvidence(evidence, [], frags || [], { ...opts, side: 'B' })
  return { ...v, side: v.ok ? 'B' : '' }
}

/** a 和 b 之间最长的公共连续子串（DP，只留一行）。 */
export function longestRun(a, b) {
  if (!a || !b) return ''
  let best = 0, end = 0
  let prev = new Array(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0)
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) { cur[j] = prev[j - 1] + 1; if (cur[j] > best) { best = cur[j]; end = i } }
    }
    prev = cur
  }
  return a.slice(end - best, end)
}

/** 太泛的词当「共同对象」没信息量（每件事都有）。只挡模型自己点的 shared，不参与别的判断。 */
const SHARED_GENERIC = new Set(['情绪', '日记', '心情', '记录', '声音', '重启', '今晚', '说话', '模型', '代码', '文档', '问题', '系统', '功能', '设计', '数据', '结果', '项目', '东西', '事情', '方案', '规则', '提示词', '脚本', '测试', '门禁', '记忆', '工作', '想法', '时候', '这个', '那个', '一下', '主人',
  '这些', '那些', '一个', '计划', '标签', '内容', '情况', '部分', '方面', '地方', '意思', '感觉', '今天', '现在', '继续', '怎么', '什么', '我们', '你们', '没有', '可以', '已经', '还是', '然后', '因为', '所以', '如果', '但是', '之前', '刚才', '下一步', '上一步', '对话', '讨论', '修改', '改动', '调整', '优化', '处理', '实现'])

/**
 * 核验「共同对象」（related 与因果族都要）：模型点出的那个词 / 短语，在 A 和 B 的原话里**都**逐字出现（去空白），
 * 且不是太泛的词。related 的刹车在这里：14B 会把「换了话题」也答成 related（金标 none 15 对里 10 对），
 * 但它说不出两边真有的共同对象。返回 { ok, text }。
 */
export function verifyShared(shared, fragsA, fragsB, extraA = '', extraB = '') {
  const s = strip(shared)
  const len = Array.from(s).length
  if (!s || len > 24) return { ok: false, text: '' }
  if (len < 2) return { ok: false, text: '' } // 中文概念名大多是 2 字（判边 / 重载 / 动机），所以 2 字可以，靠泛词表和「两边原话都有」把关
  if (SHARED_GENERIC.has(s)) return { ok: false, text: '' }
  // 2026-12-08（审查 P2-11）：碎片之间用分隔符拼接，避免「上一片尾 + 下一片头」撞出假的共同对象
  const textOf = (frags, extra) => (frags || []).map((f) => strip(f.text)).join('\u0001') + '\u0001' + strip(extra || '')
  return textOf(fragsA, extraA).includes(s) && textOf(fragsB, extraB).includes(s) ? { ok: true, text: s } : { ok: false, text: '' }
}

/* ---------------- 「模型指位置、代码取原话」（W4.6/P1，2026-12-09） ---------------- */

/**
 * 锚点 → 它所在的那一整句（逐字子串，取自原文）。
 * 先按句切；锚点跨句时把去空白后的下标映回原文，取窗口，再向两侧扩到最近的句读或 max。
 * 返回 { text, frag } 或 null（这一侧原文里没有这个锚点）。
 */
export function sentenceAround(frags, anchor, { max = 200 } = {}) {
  const a = strip(anchor)
  if (!a) return null
  for (const f of frags || []) {
    const raw = String(f.text || '')
    const s = strip(raw)
    if (!s.includes(a)) continue
    const sents = raw.split(/(?<=[。！？!?；;\n])/).map((x) => x.trim()).filter(Boolean)
    for (const p of sents) if (strip(p).includes(a) && p.length <= max) return { text: p, frag: f.id }
    const map = []
    for (let i = 0; i < raw.length; i++) if (!/[\s\u3000]/.test(raw[i])) map.push(i)
    const i0 = s.indexOf(a)
    let start = map[i0]
    let end = map[Math.min(map.length - 1, i0 + a.length - 1)] + 1
    while (start > 0 && end - start < max && !/[。！？!?；;\n]/.test(raw[start - 1])) start--
    while (end < raw.length && end - start < max && !/[。！？!?；;\n]/.test(raw[end - 1])) end++
    const text = String(raw.slice(start, end)).trim()
    return text.length >= 8 ? { text: text.slice(0, max), frag: f.id } : null
  }
  return null
}

/** 按锚点在一侧取原话：先取指定侧，取不到再试另一侧。返回 { ok, side, frag, evidence }。 */
export function locateAnchor(anchor, side, fragsA, fragsB, opts = {}) {
  const first = String(side).toUpperCase() === 'A' ? [['A', fragsA], ['B', fragsB]] : [['B', fragsB], ['A', fragsA]]
  for (const [s, list] of first) {
    const hit = sentenceAround(list, anchor, opts)
    if (hit) return { ok: true, side: s, frag: hit.frag, evidence: hit.text }
  }
  return { ok: false, side: '', frag: '', evidence: '' }
}

/**
 * 让模型从「两边原话都真有的候选」里挑共同对象：代码先算，模型只选编号。
 * 去空白后同一段字符在 A、B 都出现；长度 2~12；去泛词；只留最长的（不长串里的子串重复给）；最多 max 个。
 */
export function sharedCandidates(fragsA, fragsB, { max = 6, minLen = 2, maxLen = 12 } = {}) {
  const txt = (frags) => (frags || []).map((f) => strip(f.text)).join('\u0001')
  const A = txt(fragsA), B = txt(fragsB)
  const grams = (s) => {
    const set = new Set()
    for (let len = minLen; len <= maxLen; len++) {
      for (let i = 0; i + len <= s.length; i++) {
        const g = s.slice(i, i + len)
        if (g.includes('\u0001') || SHARED_GENERIC.has(g)) continue
        if (!/[A-Za-z0-9\u4e00-\u9fff]/.test(g)) continue
        set.add(g)
      }
    }
    return set
  }
  const ga = grams(A)
  const common = []
  for (const g of ga) if (B.includes(g)) common.push(g)
  if (!common.length) return []
  const byLen = common.sort((x, y) => y.length - x.length)
  const kept = []
  for (const g of byLen) {
    if (kept.some((k) => k.includes(g))) continue
    kept.push(g)
    if (kept.length >= max * 4) break
  }
  const score = (g) => (/[A-Za-z0-9]/.test(g) ? 2 : 0) + (Array.from(g).length >= 3 ? 1 : 0)
  kept.sort((x, y) => score(y) - score(x) || y.length - x.length)
  return kept.slice(0, max).map((text) => ({ text }))
}

/* ---------------- 范围（图自己长出来） ---------------- */

export function aliveScore(ev, tMs, halfLifeDays = SCOPE.halfLifeDays) {
  const st = String(ev.status || '')
  const s = (st === '挂着' || st === '没过去') ? 1 : (st === '收起' || st === '过去了') ? 0.2 : 0.5
  const end = Date.parse(ev.end_at)
  const days = Number.isFinite(end) ? Math.max(0, (tMs - end) / 86400000) : 30
  const near = Math.pow(2, -days / Math.max(0.1, halfLifeDays))
  return (s + near) / 2
}

/**
 * 截在「落差最大的一刀」：分数从大到小排，找相邻差最大的位置，保留它前面的。
 * 落差都很小（<flatDrop）说明大家差不多，全留（上限由安全帽管）。
 */
export function cliffCut(items, { flatDrop = SCOPE.flatDrop } = {}) {
  const arr = [...items].sort((a, b) => b.score - a.score)
  if (arr.length <= 1) return arr
  let best = -1, at = 0
  for (let i = 0; i + 1 < arr.length; i++) {
    const d = arr[i].score - arr[i + 1].score
    if (d > best) { best = d; at = i }
  }
  return best < flatDrop ? arr : arr.slice(0, at + 1)
}

const specific = (c) => !!c && (/[A-Za-z0-9]/.test(c) || Array.from(c).length >= 3)
export const cuesOf = (r) => {
  const e = extraOf(r)
  const out = []
  for (const c of [...toList(r.cues), ...(Array.isArray(e.anchors) ? e.anchors : [])]) {
    const t = String(c || '').trim()
    if (t && specific(t) && !out.includes(t)) out.push(t)
  }
  return out
}
export const dfWeight = (n) => (n <= 1 ? 1 : n === 2 ? 0.8 : n <= 4 ? 0.5 : n <= 8 ? 0.25 : 0)

/** 活着的强边 / related 边（level 0）。 */
export function liveEdges(db, aid, { kinds = null } = {}) {
  const rows = db.prepare(`SELECT id, from_id, to_id, kind, direction, pull, confidence, status, reason, evidence, resolution
    FROM event_edges WHERE agent_id=? AND level=0 AND valid_to IS NULL AND status IN ('confirmed','weak')`).all(aid)
  return kinds ? rows.filter((r) => kinds.includes(r.kind)) : rows
}

/**
 * 扩散（纯函数）：从入口沿边走，到达分 = 入口分 × Π(每跳系数 × 方向系数)；路径积 < stopRatio 就停。
 * 每跳系数：强边取 |pull|，related / subevent 取 relatedHop，same_as 取 1。
 * 方向系数：顺着 from→to 走 1.0，逆着走 dirUp（0.7）。返回 Map(id → 到达分)。
 */
export function diffuse(entries, edges, params = {}) {
  const P = { ...SCOPE, ...params }
  const adj = new Map()
  const link = (a, b, coef, dirf) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push({ to: b, coef, dirf }) }
  for (const e of edges) {
    const coef = e.kind === 'related' || e.kind === 'subevent' ? P.relatedHop : e.kind === 'same_as' ? 1 : Math.max(0.05, Math.abs(Number(e.pull) || 0))
    link(e.from_id, e.to_id, coef, 1)
    // 2026-12-08（审查 P2-5）：direction='both' 的边两个方向对称，不打 dirUp；只有 forward 才逆着打折
    link(e.to_id, e.from_id, coef, e.direction === 'both' ? 1 : P.dirUp)
  }
  const reach = new Map()
  for (const [id, start] of entries) {
    const best = new Map([[id, 1]])
    const queue = [[id, 1, 0]]
    while (queue.length) {
      const [cur, prod, hop] = queue.shift()
      if (!reach.has(cur) || reach.get(cur) < start * prod) reach.set(cur, start * prod)
      if (hop >= P.maxHops) continue
      for (const nx of adj.get(cur) || []) {
        const np = prod * nx.coef * nx.dirf
        if (np < P.stopRatio) continue
        if ((best.get(nx.to) || 0) >= np) continue
        best.set(nx.to, np)
        queue.push([nx.to, np, hop + 1])
      }
    }
  }
  return reach
}

function ufMake() {
  const p = new Map()
  const find = (x) => { if (!p.has(x)) p.set(x, x); let r = x; while (p.get(r) !== r) r = p.get(r); while (p.get(x) !== r) { const n = p.get(x); p.set(x, r); x = n } return r }
  return { find, union: (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) p.set(ra, rb) } }
}

/**
 * B 的范围：入口 + 沿边按 |pull| 和方向衰减扩散 + 按线分组。
 * 返回 { lines:[{id, members:[事件行…按时间], head, shown:[head, 前一, 前二], reach}], events: Map(id→行), n, capped, entries }。
 * lines[].shown 里的件才有编号（triage 只能挑这些）。
 */
export function buildScope(db, aid, B, { tMs = null, params = {} } = {}) {
  const P = { ...SCOPE, ...params }
  const t = tMs != null ? tMs : Date.parse(B.start_at)
  const earlier = db.prepare(`SELECT id, session_id, day, start_at, end_at, title, summary, cues, status, extra
    FROM events_v2 WHERE agent_id=? AND start_at < ? AND id<>? AND COALESCE(status,'')<>'closed' ORDER BY start_at`).all(aid, B.start_at, B.id)
  const byId = new Map(earlier.map((r) => [r.id, r]))
  if (!earlier.length) return { lines: [], events: new Map(), n: 0, capped: false, entries: [] }

  const edges = liveEdges(db, aid)
  const entry = new Map() // id → { score, src:Set }
  const addEntry = (id, score, src) => {
    const cur = entry.get(id)
    if (!cur) entry.set(id, { score, src: new Set([src]) })
    else { cur.score = Math.max(cur.score, score); cur.src.add(src) }
  }

  // ① 同会话紧邻的前一件（r9 扩到前两件的实验在金标上 B1/B2 都降，已回滚到 r8）
  if (B.session_id) {
    for (let i = earlier.length - 1; i >= 0; i--) {
      if (earlier[i].session_id === B.session_id) { addEntry(earlier[i].id, 1, 'session'); break }
    }
  }
  // ② 抓手撞：稀有度加权，截在落差最大的一刀
  const bCues = cuesOf(B)
  if (bCues.length) {
    const df = new Map()
    for (const r of earlier) for (const c of new Set(cuesOf(r))) df.set(c, (df.get(c) || 0) + 1)
    for (const c of bCues) df.set(c, (df.get(c) || 0) + 1)
    const hits = []
    for (const r of earlier) {
      const set = new Set(cuesOf(r))
      let s = 0
      for (const c of bCues) if (set.has(c)) s += dfWeight(df.get(c) || 1)
      if (s > 0) hits.push({ id: r.id, score: s })
    }
    if (hits.length) {
      const mx = Math.max(...hits.map((h) => h.score))
      for (const h of cliffCut(hits.map((h) => ({ id: h.id, score: h.score / mx })))) addEntry(h.id, h.score, 'cue')
    }
  }
  // ③ 活的线头：没有强出边的件，按 alive 分截在落差最大的一刀
  const hasOut = new Set()
  for (const e of edges) if (CAUSAL.includes(e.kind) && e.status === 'confirmed' && e.direction !== 'uncertain') hasOut.add(e.from_id)
  const heads = earlier.filter((r) => !hasOut.has(r.id)).map((r) => ({ id: r.id, score: aliveScore(r, t, P.halfLifeDays) }))
  for (const h of cliffCut(heads)) addEntry(h.id, h.score, 'head')

  const reach = diffuse(new Map([...entry].map(([id, en]) => [id, en.score])), edges, P)
  // 只留比 B 早的件
  for (const id of [...reach.keys()]) if (!byId.has(id)) reach.delete(id)

  // ③ 按线分组（强边 + same_as 连通分量；related 不并线）
  const uf = ufMake()
  for (const r of earlier) uf.find(r.id)
  for (const e of edges) if ((CAUSAL.includes(e.kind) || e.kind === 'same_as') && e.status === 'confirmed' && byId.has(e.from_id) && byId.has(e.to_id)) uf.union(e.from_id, e.to_id)
  const groups = new Map()
  for (const r of earlier) {
    const k = uf.find(r.id)
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(r)
  }
  let lines = []
  for (const [k, members] of groups) {
    const hit = members.filter((m) => reach.has(m.id))
    if (!hit.length) continue
    const sorted = [...members].sort((a, b) => a.start_at.localeCompare(b.start_at))
    const head = sorted[sorted.length - 1]
    // 展示：线头 + 前两步；到达过但不在这三件里的，补进来（最多 +2），免得分叉点看不见
    const shown = [head, ...sorted.slice(-3, -1).reverse()]
    for (const m of [...hit].sort((a, b) => reach.get(b.id) - reach.get(a.id))) {
      if (shown.length >= 5) break
      if (!shown.some((s) => s.id === m.id)) shown.push(m)
    }
    lines.push({ id: k, members: sorted, head, shown, reach: Math.max(...hit.map((m) => reach.get(m.id))) })
  }
  lines.sort((a, b) => b.reach - a.reach || b.head.start_at.localeCompare(a.head.start_at))
  const capped = lines.length > P.maxLines
  if (capped) lines = lines.slice(0, P.maxLines)
  const events = new Map()
  for (const l of lines) for (const m of l.shown) events.set(m.id, m)
  return { lines, events, n: events.size, capped, entries: [...entry].map(([id, e]) => ({ id, score: e.score, src: [...e.src] })) }
}

/* ---------------- 提示词 / 解析 ---------------- */

export const TRIAGE_SYS = `你是事件归线员。下面是一件新事 B，和已有的几条线（每条线列出最近几件，每件带编号）。
判断：B 接在哪一件之后（或补了哪件的原因）？只挑真可能有关系的，最多 4 个，挑不出就空。
rel 只写粗关系：causal（B 用了它的产出 / 它是 B 的因）、related（同一话题）、same（同一件事被切成两份）、sub（一件是另一件的一部分）。
大多数新事只是主人新提的一个问题，没有来路——挑不出就答 {"picks":[],"new_line":true}。
只输出 JSON：{"picks":[{"n":编号,"rel":"causal|related|same|sub"}],"new_line":true|false}`

export const SEAM_SYS = `你是事件关系判断员。给你 A（较早）和 B（较晚）两件事：各自的标题、起因、结果，和交界处的原话（A 的收尾、B 的开头）。
判断 B 和 A 之间最主要的一种关系：
cause —— B 开头的话里，能指出它用了 A 的哪个具体东西（一个数、一个规则、一个文件、一个结论）：引用它、执行它、验收它、追问它。A 没发生 B 不会这样
enable —— 很少用。A 明确替 B 铺好了路、B 才能做；只是同一话题的下一步，用 related
prevent —— A 让 B 没发生
revise —— B 补充或改写了 A 的结论（加深，不是判 A 错）
resolve —— A 末尾留着一个没做完的话头（一个问题、一句「等你说」、一个「明天报」），B 回答或兑现了它；A 只是汇报做完了，不算
contradict —— 对同一问题两边说法相反，都没撤
same —— 同一件事被切成两份
subevent —— 一件是另一件的一部分
related —— B 仍在谈 A 正在谈的同一个具体对象（同一个文件、功能、设计问题）的另一面，但没用 A 的具体产出；shared 要写出这个共同对象
none —— B 在换话题、开新题：哪怕两件事在同一场对话里、同一个大项目下，只要 B 谈的对象和 A 不是同一个，就是 none
注意：
1. 相邻的两件几乎总是「主人看了我上一句再说话」，光靠这一点不算 cause，那是 related。cause 的 why 里要写出「B 用了 A 的什么具体东西」，写不出来就不是 cause。
2. 先后发生不等于因果；拿不准就往 related / none 写。
3. arrow 说的是谁是上游：A_to_B = A 是因 / A 被 B 改写 / A 被 B 收口 / A 是小件；B_to_A 反之；说不清写 unknown。
4. tier：3 = 话里明说，或有硬证据（B 直接引用 A 定下的东西）；2 = A 铺好路、B 顺着做，没明说；1 = 勉强够得上。
5. evidence：只抄**一句**原话，一字不差，8~40 个字；不要带「主人：」「我：」前缀，不要省略号，不要连抄几行。cause / enable / revise / resolve / prevent：抄 B 开头里引用、追问、执行、回答 A 的那句；related：抄 B 开头里点出共同话题的那句。抄不出就答 none。
6. uses：cause / enable / revise / resolve / prevent 必填——抄 A 里被 B 用到的那一句原话（一字不差，8~40 个字，同样不带前缀）。A 里找不到 B 用的东西，就不是因果，改答 related。
7. shared：cause / enable / revise / resolve / prevent / related 都要填——A 和 B 的原话里**都**真的出现过的那个具体词或短语（3~12 字，如文件名、功能名、概念名）；不要写「模型」「代码」「问题」这种泛词。写不出来就答 none。
例（只示意，别照抄）：
- A 末尾「我把阈值定成 0.3，已经改好」；B 开头「阈值怎么又变回 0.5 了？」→ cause，tier 3，evidence=「阈值怎么又变回 0.5 了？」，uses=「我把阈值定成 0.3，已经改好」。
- A 末尾「文档写完了」；B 开头「那我们再看看另一个问题」→ related。
- A 末尾问「继续做 X，还是先歇会儿？」；B 开头「先做 X」→ resolve（B 回答了 A 留的问题）。
- A 讲磁盘空间；B 问模型排队 → none（换题）。
- A 在改抽屉格的词；B 问「抽屉格怎么还有空的」→ cause（用了 A 刚改的东西）；B 说「抽屉格的词再多一点」→ related，shared=抽屉格。
只输出 JSON：{"relation":"","arrow":"A_to_B|B_to_A|unknown","tier":1,"evidence":"","uses":"","shared":"","side":"A|B","confidence":0.8,"why":"一句话","also":[]}`

export const CF_SYS = `给你 A 和 B 两件事，和一个说法：「A 是 B 的原因（B 的内容用了 A 的产出）」。
想一想：如果 A 没发生、没留下那个结果，B 还会这样发生吗？
只输出 JSON：{"still":true|false,"why":"一句话"}。still=true 表示 B 照样会这样，A 不是原因。`

/** 2026-12-09（W4.6/P1）：「模型指位置、代码取原话」版判词。关系判据同 SEAM_SYS，只是不再要它逐字抄整句。 */
export const SEAM_SYS_POINT = `你是事件关系判断员。给你 A（较早）和 B（较晚）两件事：各自的标题、起因、结果、摘要，交界处的原话（A 的收尾、B 的开头），以及代码算好的「共同对象候选」。
判断 B 和 A 之间最主要的一种关系：
cause —— B 用了 A 的哪个具体东西（一个数、一个规则、一个文件、一个结论）：引用、执行、验收、追问。A 没发生 B 不会这样
enable —— 很少用。A 明确替 B 铺好路、B 才能做；只是同一话题的下一步，用 related
prevent —— A 让 B 没发生
revise —— B 补充或改写了 A 的结论（加深，不是判 A 错）
resolve —— A 末尾留着没做完的话头，B 回答或兑现了它；A 只是汇报做完了，不算
contradict —— 对同一问题两边说法相反，都没撤
same —— 同一件事被切成两份
subevent —— 一件是另一件的一部分
related —— B 仍在谈 A 正在谈的同一个具体对象（同一个文件、功能、设计问题）的另一面，但没用 A 的具体产出
none —— B 在换话题、开新题
注意：
1. 「主人看了我上一句再说话」不算 cause，那是 related；cause 必须说出用了什么具体东西。
2. 先后发生不等于因果；拿不准往 related / none 写。
3. arrow：A_to_B = A 是因 / A 被 B 改写 / A 被 B 收口 / A 是小件；B_to_A 反之；说不清写 unknown。
4. tier：3 = 话里明说或有硬证据；2 = A 铺路 B 顺着做；1 = 勉强够得上。
5. anchor：**只给一个 6~20 字的锚点短语**（不是整句、不带「主人：」前缀）——证据所在的那一小段，代码会拿它回原文定位并取出整句。抄不出锚点就答 none。
6. side：anchor 在哪一侧（A 或 B）。
7. uses：**只给一个 3~12 字的短语**，说清 B 用了 A 的什么（文件名、数字、规则名、结论名）；不要整句。找不到就答 none。
8. shared_n：从「共同对象候选」里选编号（从 1 开始），选不出写 0。
例：A 末尾「我把阈值定成 0.3」；B 开头「阈值怎么又变回 0.5 了？」→ cause，tier 3，anchor=「阈值怎么又变回 0.5」，side=B，uses=「阈值定成 0.3」。
只输出 JSON：{"relation":"","arrow":"A_to_B|B_to_A|unknown","tier":1,"anchor":"","side":"A|B","uses":"","shared_n":0,"confidence":0.8,"why":"一句话","also":[]}`

/** 2026-12-09（W4.6/P3）：第一问只看「有没有关系」，不判是哪一族。 */
export const SEAM_STAGE1_SYS = `你是事件关系判断员。只判一件事：B 是不是在接 A。
给你 A、B 两件事的标题/摘要，和交界处原话，以及「共同对象候选」。
related —— B 还在谈 A 谈的同一个具体对象（同一文件/功能/问题），但没有用 A 的具体产出
causal —— B 用了 A 的某个具体东西（数、规则、文件、结论）
same —— 同一件事被切成两份
subevent —— 一件是另一件的一部分
none —— B 在换话题
只输出 JSON：{"relation":"causal|related|same|subevent|none","anchor":"","side":"A|B","shared_n":0,"why":"一句话"}`

const briefOf = (label, r) => {
  const e = extraOf(r)
  return `${label}「${r.title}」\n起因：${clip(e.cause, 80)}｜结果：${clip(e.result, 80)}\n摘要：${clip(r.summary, 120)}`
}

/** 给 triage 的文本。返回 { text, nums: Map(编号→事件行) }。 */
export function triageText(B, scope, { firstChars = 150 } = {}) {
  const nums = new Map()
  let n = 0
  const lines = scope.lines.map((l, i) => {
    const parts = l.shown.map((m) => {
      n++
      nums.set(n, m)
      const e = extraOf(m)
      // 2026-12-09（W4.5/E）：边界强度只当 triage 排序参考——这件结束到 B 开始隔了多久，给模型一个「近不近」的提示（不参与判关系）。
      const gap = m.end_at && B.start_at ? Math.round((Date.parse(B.start_at) - Date.parse(m.end_at)) / 60000) : NaN
      const gapTxt = Number.isFinite(gap) ? `｜隔 ${Math.max(0, gap)} 分钟` : ''
      return `#${n}「${m.title}」${String(m.day || '').slice(5)} ${m.status || ''}｜结果：${clip(e.result, 50)}${gapTxt}`
    })
    return `线${i + 1}：${parts.join(' ← ')}`
  })
  const first = B.firstUser ? `\n开头主人话：${clip(B.firstUser, firstChars)}` : ''
  return { text: `${briefOf('B', B)}${first}\n\n已有的线：\n${lines.join('\n')}`, nums }
}

/** 解析 triage。null = 模型没给出可用输出（失败，不是「没挑出」）。 */
export function parseTriage(raw, maxN, maxPicks = SCOPE.maxPicks) {
  const j = parseJson(raw)
  if (!j || (!Array.isArray(j.picks) && j.new_line === undefined)) return null
  const rawPicks = Array.isArray(j.picks) ? j.picks : []
  const picks = []
  const seen = new Set()
  for (const p of rawPicks) {
    const n = Number(p && p.n)
    if (!Number.isInteger(n) || n < 1 || n > maxN || seen.has(n)) continue
    seen.add(n)
    picks.push({ n, rel: String((p && p.rel) || '').toLowerCase() })
    if (picks.length >= maxPicks) break
  }
  // 2026-12-08（竖审 P1-9）：模型真挑了几条、但编号全越界/非法 → 当失败（null），
  // 不能当「没挑出」记 done——那几对就永远不判了。
  if (rawPicks.length > 0 && picks.length === 0) return null
  return { picks, newLine: !!j.new_line }
}

export function seamText(A, B, seam, extraFacts = '', candidates = []) {
  const extra = String(extraFacts || '').trim()
  const cand = Array.isArray(candidates) && candidates.length
    ? '\n\n共同对象候选（选编号，1 开始；没有就 0）：\n' + candidates.map((c, i) => `${i + 1}) ${c.text}`).join('\n')
    : ''
  return `${briefOf('A', A)}\nA 的收尾：\n${seam.tail || '（无）'}\n\n${briefOf('B', B)}\nB 的开头：\n${seam.head || '（无）'}${extra ? '\n\n（补充信息，只作参考）\n' + extra : ''}${cand}`
}

/** 2026-12-09（W4.6/P1b）：A 的候选句——让模型只选编号，代码取原句。偏重 A 的尾部（B 最可能用到的）。 */
export function sentenceCandidates(fragsA, { limit = 6, minLen = 8, maxLen = 120 } = {}) {
  const out = []
  const seen = new Set()
  for (const f of fragsA || []) {
    const raw = String(f.text || '')
    for (const p of raw.split(/(?<=[。！？!?；;\n])/)) {
      const t = p.trim()
      if (t.length < minLen || t.length > maxLen) continue
      const k = strip(t)
      if (seen.has(k)) continue
      seen.add(k)
      out.push({ text: t, frag: f.id })
    }
  }
  // A 的尾部优先（B 在它后面接话，用到的多是末尾那几句）
  return out.slice(-limit)
}

/** 解析「选了哪一句」：{"n":编号}，0 = 没有。 */
export function parsePick(raw, maxN) {
  const j = parseJson(raw)
  if (!j) return null
  const n = Number(j.n)
  if (!Number.isInteger(n) || n < 0 || n > maxN) return null
  return { n }
}

export const USE_PICK_SYS = `给你 A 这个事件末尾的几句原话（带编号），和 B 的事。B 是不是用了其中一句里的东西？
只选 B 真正用到（引用、执行、验收、追问）的那一句的编号；找不到就输出 0。
只输出 JSON：{"n":编号}`

/** 判边 v2「自一致性投票」：跑 times 次，族取多数；两次不同 → 保守判 related。只对因果候选补跑。 */
export async function votePair(run, { times = 3 } = {}) {
  const first = await run()
  if (!first || first.failed) return first
  if (!first.judged || !CAUSAL.includes(first.judged.relation)) return { ...first, votes: 1 }
  const all = [first]
  for (let i = 1; i < times; i++) { try { all.push(await run()) } catch { /* 少一票不影响 */ } }
  const famOf = (r) => (r && r.judged && CAUSAL.includes(r.judged.relation) ? 'causal' : 'related')
  const counts = new Map()
  for (const r of all) { const f = famOf(r); counts.set(f, (counts.get(f) || 0) + 1) }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
  if (top && top[1] >= 2 && top[0] === 'causal') {
    const hit = all.find((r) => r && r.judged && CAUSAL.includes(r.judged.relation))
    return { ...hit, votes: all.length }
  }
  const rel = all.find((r) => r && r.judged && r.judged.relation === 'related') || all[0]
  if (!rel || !rel.row) return { ...rel, votes: all.length }
  let keep = {}
  try { keep = JSON.parse(rel.row.reason || '{}') || {} } catch { /* 留空 */ }
  const row = { ...rel.row, kind: 'related', pull: 0.2, status: rel.verify && rel.verify.ok ? 'weak' : 'candidate', reason: JSON.stringify({ ...keep, verify: rel.verify && rel.verify.ok ? 'ok' : 'miss', vote: `${counts.get('causal') || 0}/${all.length}` }) }
  return { ...rel, row, votes: all.length, votedRelated: true }
}

/** 2026-12-09（W4.6/v2）：整段抽（Suggest 段）。给 A 的收尾 + B 的全文，让它只列「B 用了 A 的哪几样」，锚点由代码回原文取整句。 */
export const SUGGEST_SYS = `你是事件关系判断员。给你 A（较早）和 B（较晚）两件事：A 的标题/摘要和收尾原话，B 的标题/摘要和**全文**原话。
先看 B 在做什么，再看它有没有用到 A 里的具体东西（一个数、一个规则、一个文件、一个结论）。
输出 0~3 条候选关系（拿不准就少写，写不出来就空）：
- cause：B 用了 A 的具体东西；enable：A 铺好路 B 才做；revise：B 补充/改写了 A 的结论；resolve：B 回答了 A 留下的问题；related：同一对象但没用 A 的产出。
每条给两个**短锚点**（各 6~20 字，不是整句、不带「主人：」前缀）：uses_anchor 在 A 原文里，b_anchor 在 B 原文里。
只输出 JSON：{"links":[{"kind":"cause|enable|revise|resolve|related","uses_anchor":"","b_anchor":""}],"none":false}`

/** 解析整段抽的结果。null = 不可用。 */
export function parseSuggest(raw) {
  const j = parseJson(raw)
  if (!j || !Array.isArray(j.links)) return null
  const links = []
  for (const l of j.links) {
    const kind = normKind(l && l.kind)
    if (!KINDS.includes(kind) || kind === 'none') continue
    const ua = String((l && (l.uses_anchor || l.uses)) || '').trim()
    const ba = String((l && (l.b_anchor || l.evidence || l.anchor)) || '').trim()
    if (!ua && !ba) continue
    links.push({ kind, usesAnchor: ua, bAnchor: ba })
    if (links.length >= 3) break
  }
  return { links, none: !!j.none || links.length === 0 }
}

/** 跑整段抽：锚点回原文取整句，核不上的链接直接丢；一条都不剩 = none。 */
export async function suggestLink({ A, B, fragsA, fragsB, complete, calls = 0 }) {
  const text = [
    briefOf('A', A),
    `A 的收尾：\n${seamOf(fragsA, fragsB).tail || '（无）'}`,
    '',
    briefOf('B', B),
    `B 的全文：\n${String((fragsB || []).map((f) => f.text).join('\n')).slice(0, 2000) || '（无）'}`,
  ].join('\n')
  const raw = await call(complete, { system: SUGGEST_SYS, text, maxTokens: 500, label: 'causal:suggest' })
  calls++
  const s = parseSuggest(raw)
  if (!s) return { failed: 'suggest', calls }
  const picked = []
  for (const l of s.links) {
    const u = l.usesAnchor ? sentenceAround(fragsA, l.usesAnchor) : null
    const b = l.bAnchor ? sentenceAround(fragsB, l.bAnchor) : null
    if (!u || !b) continue
    picked.push({ kind: l.kind, uses: u.text, usesFrag: u.frag, evidence: b.text, why: '' })
  }
  if (!picked.length) return { judged: { relation: 'none', why: '整段抽没给出可核上的链接' }, calls }
  const p = picked[0]
  const arrow = p.kind === 'related' || p.kind === 'contradict' ? 'unknown' : 'A_to_B'
  return {
    judged: {
      relation: p.kind, arrow, tier: 2, confidence: 0.6,
      evidence: p.evidence, uses: p.uses, shared: '', sharedN: 0,
      side: 'B', why: p.why, also: [],
    },
    calls,
  }
}
export function parseSeam(raw) {
  const j = parseJson(raw)
  if (!j) return null
  const relation = normKind(j.relation)
  if (!KINDS.includes(relation)) return null
  if (relation === 'none') return { relation: 'none', why: String(j.why || '').trim() }
  let conf = Number(j.confidence)
  if (!Number.isFinite(conf)) conf = 0
  conf = Math.max(0, Math.min(1, conf))
  let tier = Number(j.tier)
  if (![1, 2, 3].includes(tier)) tier = 1
  const arrow = ['A_to_B', 'B_to_A', 'unknown'].includes(String(j.arrow)) ? String(j.arrow) : 'unknown'
  const sharedN = Number(j.shared_n)
  return {
    relation, arrow, tier, confidence: conf,
    evidence: String(j.anchor || j.evidence || '').trim(),
    uses: String(j.uses || '').trim(),
    shared: String(j.shared || '').trim(),
    sharedN: Number.isInteger(sharedN) && sharedN >= 0 ? sharedN : 0,
    side: String(j.side || '').toUpperCase() === 'B' ? 'B' : 'A',
    why: String(j.why || '').trim(),
    also: (Array.isArray(j.also) ? j.also : []).map(normKind).filter((k) => KINDS.includes(k) && k !== 'none' && k !== relation).slice(0, 2),
  }
}

/** 解析第一问（P3）：只给粗关系 + 锚点 + 候选编号。null = 不可用。 */
export function parseStage1(raw) {
  const j = parseJson(raw)
  if (!j) return null
  const rel = String(j.relation || '').toLowerCase()
  const relation = rel === 'causal' ? 'causal' : normKind(rel)
  if (!['causal', 'related', 'same_as', 'subevent', 'none'].includes(relation)) return null
  const sharedN = Number(j.shared_n)
  return {
    relation,
    evidence: String(j.anchor || j.evidence || '').trim(),
    side: String(j.side || '').toUpperCase() === 'B' ? 'B' : 'A',
    sharedN: Number.isInteger(sharedN) && sharedN >= 0 ? sharedN : 0,
    why: String(j.why || '').trim(),
  }
}

export function parseCf(raw) {
  const j = parseJson(raw)
  if (!j || typeof j.still !== 'boolean') return null
  return { still: j.still, why: String(j.why || '').trim() }
}

/* ---------------- 账（flags）：done / fail ---------------- */

const fkey = (kind, rubric, id) => `event.causal.link.${rubric}.${kind}.${id}`
const flagGet = (db, k) => { const r = db.prepare('SELECT value FROM flags WHERE key=?').get(k); return r ? r.value : null }
const flagSet = (db, k, v) => db.prepare('INSERT INTO flags(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v))

/** D4：resolve 降族开关（event.causal.resolve.mode === 'related'）。默认关。 */
export function resolveAsRelatedFlag(db) {
  try {
    const r = db.prepare("SELECT value FROM flags WHERE key='event.causal.resolve.mode'").get()
    return String((r && r.value) || '') === 'related'
  } catch { return false }
}

/** 加固开关：因果族也必须两边都有共同对象（event.causal.sharedgate=on）。默认关。 */
export function sharedGateFlag(db) {
  try {
    const r = db.prepare("SELECT value FROM flags WHERE key='event.causal.sharedgate'").get()
    return String((r && r.value) || '') === 'on'
  } catch { return false }
}

/** 反事实接线开关（event.causal.cf=on）：默认关，开了每对因果候选多一次调用。 */
export function cfFlag(db) {
  try {
    const r = db.prepare("SELECT value FROM flags WHERE key='event.causal.cf'").get()
    return String((r && r.value) || '') === 'on'
  } catch { return false }
}

export const isDone = (db, id, rubric = RUBRIC) => flagGet(db, fkey('done', rubric, id)) != null
/** 清掉「影子期记下的 done」（payload.shadow=true），翻正式前跑一次——影子判的不能算判过。 */
export function clearShadowDone(db, rubric = RUBRIC) {
  let n = 0
  // 旧版：影子也记过 done（payload.shadow=true）
  for (const r of db.prepare("SELECT key, value FROM flags WHERE key LIKE ?").all(`event.causal.link.${rubric}.done.%`)) {
    try { if (JSON.parse(r.value).shadow === true) { db.prepare('DELETE FROM flags WHERE key=?').run(r.key); n++ } } catch { /* 坏值不动 */ }
  }
  // 新版：影子单独记 shadowdone（不影响正式 done）
  n += db.prepare("DELETE FROM flags WHERE key LIKE ?").run(`event.causal.link.${rubric}.shadowdone.%`).changes
  return n
}

/** 影子待判的天：有件、且该天还有件没影子判过。 */
export function shadowDays(db, aid, { today = new Date().toISOString().slice(0, 10), limit = 1 } = {}) {
  const rows = db.prepare(`SELECT e.day day, COUNT(*) n,
      SUM(CASE WHEN EXISTS (SELECT 1 FROM flags f WHERE f.key='event.causal.link.' || ? || '.shadowdone.' || e.id) THEN 1 ELSE 0 END) done
    FROM events_v2 e WHERE e.agent_id=? AND e.day<? GROUP BY e.day ORDER BY e.day`).all(RUBRIC, aid, today)
  return rows.filter((r) => Number(r.done) < Number(r.n)).slice(0, limit).map((r) => r.day)
}
export const markDone = (db, id, payload = {}, rubric = RUBRIC) => flagSet(db, fkey('done', rubric, id), JSON.stringify({ ...payload, at: new Date().toISOString() }))
export const failCount = (db, id, rubric = RUBRIC) => Number(flagGet(db, fkey('fail', rubric, id))) || 0
export const bumpFail = (db, id, rubric = RUBRIC) => { const n = failCount(db, id, rubric) + 1; flagSet(db, fkey('fail', rubric, id), n); return n }

/** 2026-12-08（竖审 P1-4）：件的「内容指纹」——重切沿用 id 但内容（end_at/summary）可能变了，
 *  done 账里存一份，判前比对；变了就重判（否则内容变了永不重判）。 */
export const eventSig = (B) => sha([String((B && B.end_at) || ''), String((B && B.title) || ''), String((B && B.summary) || '').slice(0, 200), String((B && B.cues) || '')])
const donePayload = (db, id, rubric = RUBRIC) => {
  const v = flagGet(db, fkey('done', rubric, id))
  if (v == null) return null
  try { return JSON.parse(v) } catch { return {} }
}

/* ---------------- 写一行 ---------------- */

/** 一对件（无序）在 level 0 上的行。onlyLive=true 只看没封口的。 */
export function pairRows(db, aid, x, y, { onlyLive = false } = {}) {
  return db.prepare(`SELECT id, from_id, to_id, kind, status, judge, reason, valid_to FROM event_edges
    WHERE agent_id=? AND level=0 AND ((from_id=? AND to_id=?) OR (from_id=? AND to_id=?))${onlyLive ? ' AND valid_to IS NULL' : ''}`).all(aid, x, y, y, x)
}

/** 某件在 level 0 上活着的强边 / related / subevent 数（两端都要数）。 */
export function degrees(db, aid, id) {
  const rows = db.prepare(`SELECT from_id, to_id, kind FROM event_edges
    WHERE agent_id=? AND level=0 AND valid_to IS NULL AND status IN ('confirmed','weak') AND (from_id=? OR to_id=?)`).all(aid, id, id)
  const d = { causalIn: 0, strong: 0, related: 0, subevent: 0 }
  for (const r of rows) {
    if (CAUSAL.includes(r.kind)) { d.strong++; if (r.to_id === id) d.causalIn++ } else if (r.kind === 'related') d.related++
    else if (r.kind === 'subevent') d.subevent++
  }
  return d
}

/**
 * 模型自己明说「没把握」（0 < 置信 < 0.5）才算 unsure。14B 的置信度要么 0.8~1，要么干脆不填（解析成 0）——
 * 金标 60 对实测：0 不代表没把握（它答对的因果里也有 0），所以 0 当「没给」，不拦。
 */
const unsure = (c) => Number(c) > 0 && Number(c) < 0.5

const jsonReason = (o) => JSON.stringify({ why: '', side: '', frag: '', cf: null, also: [], rubric: RUBRIC, tier: 0, sealed: null, ...o })

/**
 * 把一次判决变成要写的行（纯函数）。
 * verify：核验结果；cf：undefined（不适用）/ null（反事实没给出可用输出）/ {still}。
 */
export function buildRow({ A, B, judged, verify, uses, shared, cf, judge, nowIso, aid, looseRelated = false, support = '', resolveAsRelated = false, requireSharedCausal = false }) {
  // 2026-12-08（竖审 P2）：valid_from = 较晚那件（B）的 end_at——B 一定晚于 A（judgeEvent 挡了 A>=B），
  // 用 max(A.end_at,B.end_at) 在两件时间重叠时会偏。
  const base = { agent_id: aid, level: 0, judge, created_at: nowIso, updated_at: nowIso, valid_from: String(B.end_at), valid_to: null, resolution: null }
  const mk = (kind, status, extra) => {
    const o = orient(kind, extra.arrow, A.id, B.id) || { from: A.id, to: B.id, direction: 'both' }
    return {
      ...base, from_id: o.from, to_id: o.to, kind, direction: o.direction, status,
      id: 'ee_' + sha([aid, 0, o.from, o.to, judge]),
      pull: extra.pull != null ? extra.pull : pullOf(kind, extra.tier),
      confidence: extra.confidence != null ? extra.confidence : 0,
      evidence: extra.evidence || '',
      reason: jsonReason(extra.reason || {}),
    }
  }
  if (judged.relation === 'none') return mk('none', 'rejected', { pull: 0, reason: { why: judged.why } })
  // 2026-12-10（D4）：resolve 降族——它不是被定义清楚的因果，实测确认边里 57% 是它、结构上只有 15% 像真收口
  let kind = judged.relation
  let resolveDown = false
  if (kind === 'resolve' && resolveAsRelated) { kind = 'related'; resolveDown = true }
  // 存核验过的那一段原话，不存模型抄得乱七八糟的整坨
  const common = { tier: judged.tier, confidence: judged.confidence, evidence: (verify && verify.ok && verify.evidence) || judged.evidence, arrow: judged.arrow }
  const rs = { why: judged.why, side: verify && verify.side, frag: verify && verify.frag, also: judged.also, tier: judged.tier }
  const causal = CAUSAL.includes(kind)
  if (!verify || !verify.ok) {
    // 证据核不上：因果族留作 candidate（审计用、不读）；其余按没关系写 rejected，宁可少连
    if (causal) return mk(kind, 'candidate', { ...common, reason: { ...rs, why: judged.why, verify: 'miss', support: 'none' } })
    // 2026-12-09（W4.6/P2）：looseRelated 时，related 证据核不上只降呈现（weak + 标 support:none），不再一条都读不到
    if (looseRelated && kind === 'related') return mk('related', 'weak', { ...common, pull: 0.1, reason: { ...rs, why: judged.why, verify: 'miss', support: 'none', note: 'evidence-miss->weak' } })
    return mk('none', 'rejected', { pull: 0, confidence: judged.confidence, reason: { why: judged.why, demotedFrom: kind, verify: 'miss' } })
  }
  if (causal) {
    // uses：因果族还要指出「B 用了 A 的哪个具体东西」，且那句原话真在 A 里（金标 60 对实测：只靠 B 的一句话，
    // 14B 会把「主人看了我上一句再说话」都当成因）。uses 传 undefined = 不要求（老调用方）。
    if (uses !== undefined && !(uses && uses.ok)) {
      // 说不出 B 用了 A 的什么具体东西 → 按它自己的判词，不是因果，改成 related；但 related 也要有共同对象，没有就只留 candidate
      if (shared && shared.ok) return mk('related', 'weak', { ...common, arrow: 'unknown', reason: { ...rs, verify: 'ok', uses: 'miss', shared: shared.text, also: [kind, ...(judged.also || [])].slice(0, 3), note: 'uses-miss->related' } })
      return mk(kind, 'candidate', { ...common, reason: { ...rs, verify: 'ok', uses: 'miss' } })
    }
    const usesFrag = uses && uses.frag ? { uses_frag: uses.frag, uses_text: uses.evidence } : {}
    // 2026-12-10（加固）：因果族也要共同对象——只靠「顺着做」的 enable 最容易把相邻的事硬连
    // 取值：true=全部因果族；'enable'=只卡 enable（代价最小）
    if (requireSharedCausal && (requireSharedCausal === true || (requireSharedCausal === 'enable' && kind === 'enable')) && !(shared && shared.ok)) {
      return mk(kind, 'candidate', { ...common, reason: { ...rs, ...usesFrag, verify: 'ok', shared: 'miss', note: 'shared-gate->candidate' } })
    }
    // 2026-12-08（竖审 P1-2）：direction='uncertain' 的因果边现在读口一条都不认（只认 forward / related），
    // 写了读不到还占因果入度——按设计原话「读时只当有关」降成 related weak；共同对象站不住就只留 candidate。
    if (String(judged.arrow) === 'unknown') {
      if (shared && shared.ok) return mk('related', 'weak', { ...common, arrow: 'unknown', reason: { ...rs, verify: 'ok', shared: shared.text, note: 'uncertain->related', also: [kind] } })
      return mk(kind, 'candidate', { ...common, reason: { ...rs, verify: 'ok', note: 'uncertain' } })
    }
    // 2026-12-10（I8）：cf=null 表示「没跑反事实」，不是「反事实说会照样发生」——不再降级，只记一笔
    if (cf === null) return mk(kind, unsure(judged.confidence) ? 'candidate' : 'confirmed', { ...common, reason: { ...rs, ...usesFrag, cf: 'unavailable', verify: 'ok', note: 'cf-unavailable-keep' } })
    if (cf && cf.still) {
      // 2026-12-09（主人指正）：反事实不当硬砍——14B 答「还会」也不一定对；保留 kind，只降置信/tier，理由记 cf。
      return mk(kind, unsure(judged.confidence) ? 'candidate' : 'confirmed', { ...common, tier: Math.max(1, (judged.tier || 1) - 1), confidence: Math.max(0.1, (Number(judged.confidence) || 0.5) * 0.7), reason: { ...rs, ...usesFrag, cf: 'still', verify: 'ok', note: 'cf-still->keep-kind' } })
    }
    return mk(kind, unsure(judged.confidence) ? 'candidate' : 'confirmed', { ...common, reason: { ...rs, ...usesFrag, cf: cf ? 'gone' : null, verify: 'ok' } })
  }
  if (kind === 'related') {
    // related 的刹车 = 共同对象（两边原话里都真有）。置信度不拦：14B 对 related 常填 0（照抄了 schema 示例里的 0.0），没有信息量
    if (shared !== undefined && !(shared && shared.ok)) {
      // 2026-12-09（W4.6/P2）：looseRelated 时共同对象核不上不再整条 rejected，降 weak 记 shared:miss
      if (looseRelated) return mk('related', 'weak', { ...common, pull: 0.1, reason: { ...rs, why: judged.why, verify: 'ok', shared: 'miss', support: support || 'none', note: 'shared-miss->weak' } })
      return mk('none', 'rejected', { pull: 0, confidence: judged.confidence, reason: { why: judged.why, demotedFrom: 'related', shared: 'miss' } })
    }
    return mk('related', 'weak', { ...common, reason: { ...rs, verify: 'ok', support: support || 'verbatim', shared: shared && shared.text ? shared.text : '', ...(resolveDown ? { note: 'resolve->related' } : {}) } })
  }
  // same_as / subevent：结构关系，没明说没把握就 confirmed
  return mk(kind, unsure(judged.confidence) ? 'candidate' : 'confirmed', { ...common, reason: { ...rs, verify: 'ok' } })
}

/** 封口一行：valid_to + reason.sealed。 */
export function sealRow(db, id, why, nowIso) {
  const r = db.prepare('SELECT reason FROM event_edges WHERE id=?').get(id)
  let o = {}
  try { o = JSON.parse((r && r.reason) || '{}') || {} } catch { o = {} }
  o.sealed = why
  db.prepare('UPDATE event_edges SET valid_to=?, updated_at=?, reason=? WHERE id=? AND valid_to IS NULL').run(nowIso, nowIso, JSON.stringify(o), id)
}

/**
 * 写一行：同一无序对只留一行活边；换了判词版本就把旧的封口再写；超过度上限降成 candidate。
 * 返回 { wrote, skipped?, capped?, row? }。
 */
export function writeRow(db, aid, row, { nowIso }) {
  const live = pairRows(db, aid, row.from_id, row.to_id, { onlyLive: true })
  for (const l of live) {
    if (String(l.judge || '').endsWith('@' + RUBRIC) && String(row.judge).endsWith('@' + RUBRIC)) return { wrote: false, skipped: 'dup' }
  }
  let r = row
  let capped = false
  if (row.status === 'confirmed' || row.status === 'weak') {
    const ends = [row.from_id, row.to_id]
    const causal = CAUSAL.includes(row.kind)
    for (const id of ends) {
      const d = degrees(db, aid, id)
      const over = causal
        ? (d.strong + 1 > CAPS.strong || (id === row.to_id && d.causalIn + 1 > CAPS.causalIn))
        : row.kind === 'related' ? d.related + 1 > CAPS.related
          : row.kind === 'subevent' ? d.subevent + 1 > CAPS.subevent : false
      if (over) { capped = true; break }
    }
    if (capped) r = { ...row, status: 'candidate', reason: row.reason.replace(/"sealed":null/, '"sealed":null,"capped":true') }
  }
  // 2026-12-08（竖审 P1-5）：换版本重判时，新行不是 confirmed/weak（candidate/rejected）就先封旧行的话，
  // 原来读得到的 confirmed 会丢。只有新行真能读时才封旧行。
  // 2026-12-08（审查 P0）：判的是**实际要写的行 r**（可能刚被度上限降成 candidate），不是降级前的 row；
  // 否则 capped 时会先封旧行、再写一条读不到的 candidate，这一对可读边归零且 done 账让它永不重判。
  const keepOldReadable = !(r.status === 'confirmed' || r.status === 'weak')
  if (!keepOldReadable) for (const l of live) sealRow(db, l.id, 'rejudged', nowIso)
  try {
    db.prepare(`INSERT INTO event_edges(id,agent_id,from_id,to_id,kind,direction,pull,level,confidence,evidence,reason,status,resolution,judge,valid_from,valid_to,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(r.id, r.agent_id, r.from_id, r.to_id, r.kind, r.direction, r.pull, r.level, r.confidence, r.evidence, r.reason, r.status, r.resolution, r.judge, r.valid_from, r.valid_to, r.created_at, r.updated_at)
  } catch (e) {
    return { wrote: false, skipped: 'conflict', error: String(e && e.message).slice(0, 80) }
  }
  return { wrote: true, capped, row: r }
}

/* ---------------- 一件新事的流水 ---------------- */

/** 走本地唯一通道的 complete（夜间整理块，最低优先级）。测试里传假的。 */
export function localCompleteFor(db) {
  return async ({ system, text, maxTokens = 300, timeoutMs = 120000, label = 'causal:link' }) => {
    const { localComplete, LOCAL_PRIORITY } = await import('./local_llm.js')
    // 2026-12-08（竖审 P2-5）：优先级别在调用点写死数字，走 queue_policy 定的取值。
    const pri = LOCAL_PRIORITY && Number.isFinite(LOCAL_PRIORITY.night) ? LOCAL_PRIORITY.night : LOCAL_PRIORITY.normal
    const out = await localComplete(db, { system, text, maxTokens, timeoutMs, temperature: 0.1, priority: pri, block: 'night', label })
    return typeof out === 'string' ? out : String((out && out.text) || '')
  }
}

/** complete 可能返回字符串，也可能返回 { text, ms, model }（D102：别把对象 String() 成 [object Object]）。抛错 = 空串。 */
async function call(complete, args) {
  try {
    const r = await complete(args)
    return typeof r === 'string' ? r : String((r && r.text) ?? '')
  } catch { return '' }
}

export const judgeTag = (model = 'qwen2.5-14b') => `local:${model}@${RUBRIC}`

/**
 * 一对件的接缝判（模型一次）+ 核验（证据 + uses，代码）+（可选）反事实 → 要写的行。生产和 P1 影子脚本共用这一份。
 * cf 默认关：金标 60 对实测反事实把 69% 的真因果也判成「照样会发生」，召回砍太多，鉴别力却很弱；
 * 因果族改由 uses（A 里被 B 用到的原话也要逐字核得上）把关。
 * 返回 { row, judged, verify, uses, cf, calls } 或 { failed:'seam', calls }。
 */
export async function judgePairLink({ A, B, fragsA, fragsB, complete, judge = judgeTag(), nowIso = new Date().toISOString(), aid, cf: useCf = false, extraFacts = '', strictSide = false, pointThenTake = false, looseRelated = false, twoStage = false, usesPick = false, listwise = false, revise = false, vote = 0, compact = false, resolveAsRelated = false, requireSharedCausal = false }) {
  // D3：事卡进判词时，接缝只留短版（卡里已有目标/过程），省 token 把中间过程带进来
  const seam = seamOf(fragsA, fragsB, compact ? { chars: 600, per: 300 } : undefined)
  // 2026-12-09（W4.6/P1）：共同对象不再是让模型凭空写，而是代码先算「两边原话都真有的候选」，模型只选编号
  const cands = (pointThenTake || twoStage || listwise) ? sharedCandidates(fragsA, fragsB) : []
  let calls = 0
  let judged = null
  let fromStage1 = false
  if (twoStage) {
    // 2026-12-09（W4.6/P3）：第一问只问「有没有关系」；说有关系再问是哪一族（多花一次调用，只花在那 18% 上）
    const raw1 = await call(complete, { system: SEAM_STAGE1_SYS, text: seamText(A, B, seam, '', cands), maxTokens: 200, label: 'causal:stage1' })
    calls++
    const s1 = parseStage1(raw1)
    if (!s1) return { failed: 'seam', calls }
    if (s1.relation !== 'causal') {
      judged = s1.relation === 'none'
        ? { relation: 'none', why: s1.why }
        : { relation: s1.relation, arrow: 'unknown', tier: 1, confidence: 0.5, evidence: s1.evidence, uses: '', shared: '', sharedN: s1.sharedN, side: s1.side, why: s1.why, also: [] }
      fromStage1 = true
    }
  }
  if (!judged && listwise) {
    // 2026-12-09（v2/Suggest）：整段抽——A 的收尾 + B 的全文，只让它列用了 A 的哪几样
    const sg = await suggestLink({ A, B, fragsA, fragsB, complete })
    calls += sg.calls || 0
    if (sg.failed) return { failed: sg.failed, calls }
    judged = sg.judged
    if (judged.relation !== 'none' && !judged.shared && cands.length) judged.sharedN = judged.sharedN || 1
  }
  if (!judged) {
    const rawS = await call(complete, { system: pointThenTake ? SEAM_SYS_POINT : SEAM_SYS, text: seamText(A, B, seam, extraFacts, cands), maxTokens: 400, label: 'causal:seam' })
    calls++
    judged = parseSeam(rawS)
    if (!judged) return { failed: 'seam', calls }
  }
  // 2026-12-09（v2/自一致性）：判成因果的才补跑；族取多数，平票取保守（related）
  if (!listwise && vote >= 2 && CAUSAL.includes(judged.relation)) {
    const runs = [{ rel: judged.relation, j: judged }]
    for (let i = 1; i < vote; i++) {
      const r2 = await call(complete, { system: pointThenTake ? SEAM_SYS_POINT : SEAM_SYS, text: seamText(A, B, seam, extraFacts, cands), maxTokens: 400, label: 'causal:seam' })
      calls++
      const j2 = parseSeam(r2)
      if (j2) runs.push({ rel: j2.relation, j: j2 })
    }
    const count = {}
    for (const r of runs) count[r.rel] = (count[r.rel] || 0) + 1
    const ranked = Object.entries(count).sort((a, b) => b[1] - a[1])
    const top = ranked[0]
    const tie = ranked.length > 1 && ranked[1][1] === top[1]
    if (tie || top[1] * 2 <= runs.length) {
      judged = { ...judged, relation: 'related', why: `${judged.why || ''}（投票不一致，取保守）` }
    } else {
      judged = runs.find((r) => r.rel === top[0]).j
    }
  }
  // 编号 → 文本（候选一定是两边都真有的具体词，泛词根本没进来）
  if (judged.relation !== 'none' && !judged.shared && judged.sharedN > 0 && cands[judged.sharedN - 1]) judged.shared = cands[judged.sharedN - 1].text
  // 2026-12-08：核验放宽——标题 + 摘要也算「有这句话」，不只在原话碎片里找
  const extraA = [A.title, A.summary].filter(Boolean).join('\n').slice(0, 1200)
  const extraB = [B.title, B.summary].filter(Boolean).join('\n').slice(0, 1200)
  let verify = null
  let uses
  let shared
  let cf
  let support = ''
  if (judged.relation !== 'none') {
    const isCausal = CAUSAL.includes(judged.relation)
    // 2026-12-09（W4.6/D）：strictSide 现在是**真强制**——因果族证据只在 B 的碎片里找，不回头查 A；
    // 以前传 side:'B' 只是换搜索顺序（E10 那次等于没测）。
    if (pointThenTake || fromStage1) {
      // P1/P3：模型给锚点、代码取整句（入库的 evidence 一定逐字）。第一问的锚点也是短锚点，同样走这里。
      const loc = locateAnchor(judged.evidence, judged.side, fragsA, fragsB)
      verify = loc.ok ? { ok: true, side: loc.side, frag: loc.frag, evidence: loc.evidence } : { ok: false, side: '', frag: '', evidence: '' }
      if (loc.ok) judged.evidence = loc.evidence
    } else {
      verify = strictSide && isCausal
        ? verifyStrictSide(judged.evidence, fragsB)
        : verifyEvidence(judged.evidence, fragsA, fragsB, { side: judged.side, extraA: isCausal ? '' : extraA, extraB: isCausal ? '' : extraB })
    }
    if (judged.relation === 'related' || isCausal) shared = verifyShared(judged.shared, fragsA, fragsB, isCausal ? '' : extraA, isCausal ? '' : extraB)
    if (isCausal) {
      // 2026-12-09（W4.6 实测）：因果的 uses 仍要求「整句逐字命中 A」——这是精度的主闸。
      // 放松成「指一个短语、代码扩句」实测让假因果从 3 条涨到 9 条、真命中不变（E11），所以不做。
      uses = verifyEvidence(judged.uses, fragsA, [], { extraA: '' })
      if ((usesPick || revise) && verify.ok && !uses.ok) {
        // 抄不出整句没关系：把 A 末尾的候选句摆出来，只让它选编号（和 shared 同一个做法），代码取原句。
        const sents = sentenceCandidates(fragsA)
        if (sents.length) {
          const rawP = await call(complete, {
            system: USE_PICK_SYS,
            text: `A 的候选句：\n${sents.map((s, i) => `${i + 1}) ${s.text}`).join('\n')}\n\nB（较晚）：「${clip(B.title, 40)}」${clip(B.summary, 60) ? '｜' + clip(B.summary, 60) : ''}\nB 的开头：\n${seam.head || '（无）'}`,
            maxTokens: 60,
            label: 'causal:uses-pick',
          })
          calls++
          const pick = parsePick(rawP, sents.length)
          if (pick && pick.n > 0) {
            const s = sents[pick.n - 1]
            // 精度护栏（2026-12-09 实测加的）：选中的那句必须和 B 的原话有真共同的具体词，
            // 否则模型只是「随便挑一句」——那会把假因果放进来（E14 prec 12/18 就是这么掉的）。
            const ov = sharedCandidates([{ id: s.frag, text: s.text }], fragsB)
            if (ov.length) {
              uses = { ok: true, side: 'A', frag: s.frag, evidence: s.text }
              judged.uses = s.text
            }
          }
        }
      }
      // P2：支撑级别——证据与 uses 是否都在原话里核上
      support = (verify.ok && uses.ok) ? 'verbatim' : ((verify.ok || uses.ok) ? 'partial' : 'none')
      if (useCf && verify.ok && uses.ok) {
        // 2026-12-09（主人指正）：以前只给标题摘要，模型没有可判的上下文；这里给接缝原文（A 收尾 + B 开头）。
        const rawC = await call(complete, { system: CF_SYS, text: `A：${clip(A.title, 40)}｜${clip(A.summary, 100)}\nA 的收尾：\n${seam.tail || '（无）'}\n\nB：${clip(B.title, 40)}｜${clip(B.summary, 100)}\nB 的开头：\n${seam.head || '（无）'}`, maxTokens: 120, label: 'causal:cf' })
        calls++
        cf = parseCf(rawC)
      }
    } else {
      support = verify.ok ? (shared && shared.ok ? 'verbatim' : 'none') : 'none'
    }
  }
  const row = buildRow({ A, B, judged, verify, uses, shared, cf, judge, nowIso, aid, looseRelated, support, resolveAsRelated, requireSharedCausal })
  return { row, judged, verify, uses, shared, cf, calls, support }
}

/**
 * 判一件新事 B。**模型没给出可用输出 → 记 fail，不写 rejected、不写 done。**
 * 返回 { id, skipped?, failed?, calls, scope, picks, wrote:[{kind,status,from,to}], newLine }。
 */
export async function judgeEvent(db, aid, B, { complete, judge = judgeTag(), params = {}, nowIso = new Date().toISOString(), canContinue = null, cf = false, shadow = false, revise = false, vote = 0 } = {}) {
  if (typeof complete !== 'function') throw new Error('judgeEvent 需要注入 complete')
  const out = { id: B.id, calls: 0, scope: 0, capped: false, picks: 0, wrote: [], newLine: false }
  // 2026-12-08（竖审 P1-4）：done 账里存了内容指纹；指纹变了（重切更新过内容）就重判，否则跳过。
  // 影子模式不看正式 done：同一件可以被影子重判一次（影子账另记，不动正式账）
  const done = shadow ? null : donePayload(db, B.id)
  if (done) {
    if (done.sig === eventSig(B)) return { ...out, skipped: 'done' }
    try { db.prepare('DELETE FROM flags WHERE key=?').run(fkey('done', RUBRIC, B.id)) } catch { /* 清不掉就继续判 */ }
  }
  if (failCount(db, B.id) >= FAIL_MAX) return { ...out, skipped: 'failed-out' }
  const fail = (step) => ({ ...out, failed: step, attempts: bumpFail(db, B.id) })

  const scope = buildScope(db, aid, B, { params })
  out.scope = scope.n
  out.capped = scope.capped
  const fragsB0 = fragmentsOf(db, aid, B.id)
  // 2026-12-08（竖审 P2-6）：范围非空、但这件一条碎片都没有（真库有 4 件）——写不出证据，
  // 记 fail（不记 done），等数据补齐或人工看，别写成「判过了」。
  if (scope.n && !fragsB0.length) return fail('no-fragments')
  if (!scope.n) { markDone(db, B.id, { picks: 0, wrote: 0, root: true, sig: eventSig(B) }); return { ...out, newLine: true } }

  const fragsB = fragsB0
  const fu = fragsB.find((f) => f.role === 'user')
  const tx = triageText({ ...B, firstUser: fu && fu.text }, scope)
  const rawT = await call(complete, { system: TRIAGE_SYS, text: tx.text, maxTokens: 300, label: 'causal:triage' })
  out.calls++
  const tri = parseTriage(rawT, tx.nums.size)
  if (!tri) return fail('triage')
  out.picks = tri.picks.length

  // 要过接缝判的对：同会话紧邻的前一件**一定判**（不经 triage）+ triage 挑的。
  // 为什么：金标 60 对上真 14B 的 triage 对因果族召回只有 15/25——它只看标题和结果，看不出「B 用了 A 刚做的东西」；
  // 而同会话相邻对恰恰是因果最密的地方（金标 48 对里一半）。这只决定谁被模型判，不决定关系。
  const targets = []
  const seenT = new Set()
  const pushT = (A) => { if (A && !seenT.has(A.id)) { seenT.add(A.id); targets.push(A) } }
  const pred = scope.entries.find((e) => e.src.includes('session'))
  if (pred) pushT(scope.events.get(pred.id) || loadEvent(db, aid, pred.id))
  for (const p of tri.picks) pushT(tx.nums.get(p.n))
  out.pairs = targets.length

  for (const A of targets) {
    if (canContinue && !canContinue()) return { ...out, stopped: true }
    if (String(A.start_at) >= String(B.start_at)) continue
    const existing = pairRows(db, aid, A.id, B.id)
    if (existing.some((r) => String(r.judge || '').endsWith('@' + RUBRIC))) continue
    const fragsA = fragmentsOf(db, aid, A.id)
    const pj = await judgePairLink({ A, B, fragsA, fragsB, complete, judge, nowIso, aid, cf: cf || cfFlag(db), revise, vote, resolveAsRelated: resolveAsRelatedFlag(db), requireSharedCausal: sharedGateFlag(db) })
    out.calls += pj.calls
    if (pj.failed) return fail(pj.failed)
    // I6（2026-12-10）：情绪后置核验——只写理由字段，不改 status（判词不吃情绪）
    try {
      const fd = feelDeltaOf(db, aid, A.id, B.id)
      if (fd && pj.row) {
        const o = JSON.parse(pj.row.reason || '{}')
        o.feelDelta = fd.delta
        pj.row.reason = JSON.stringify(o)
      }
    } catch { /* 记不上不影响写边 */ }
    if (shadow) {
      // 2026-12-09（v2/shadow）：只记账不写边——不开 done，下一轮还会重判（影子期就是要连续看）
      if (!out.shadow) { out.shadow = []; }
      out.shadow.push({ from: A.id, kind: pj.row.kind, status: pj.row.status, support: pj.support || '', calls: pj.calls })
      continue
    }
    const res = writeRow(db, aid, pj.row, { nowIso })
    if (res.wrote) out.wrote.push({ kind: res.row.kind, status: res.row.status, from: res.row.from_id, to: res.row.to_id, capped: res.capped })
  }
  // 「新起一条线」= 没连上任何读得到的边（confirmed / weak）
  out.newLine = !out.wrote.some((w) => w.status === 'confirmed' || w.status === 'weak')
  if (shadow) {
    // 影子：只记影子账（不写边、不动正式 done）。shadowdone 防同一件反复影子判。
    flagSet(db, `event.causal.shadow.${RUBRIC}.${B.id}`, JSON.stringify({ at: nowIso, revise, vote, pairs: out.shadow || [] }))
    flagSet(db, `event.causal.link.${RUBRIC}.shadowdone.${B.id}`, JSON.stringify({ at: nowIso }))
    return { ...out, shadowed: (out.shadow || []).length }
  }
  markDone(db, B.id, { picks: out.picks, pairs: out.pairs, wrote: out.wrote.length, sig: eventSig(B) })
  return out
}

/** 判一天：按 start_at 先后逐件；封口的件（status='closed'）不判。 */
export async function judgeDay(db, aid, day, opt = {}) {
  const rows = db.prepare("SELECT id, session_id, day, start_at, end_at, title, summary, quotes, cues, status, extra FROM events_v2 WHERE agent_id=? AND day=? AND COALESCE(status,'')<>'closed' ORDER BY start_at").all(aid, day)
  const sum = { day, events: rows.length, judged: 0, skipped: 0, failed: 0, stopped: false, calls: 0, wrote: 0, shadowed: 0, byKind: {}, byStatus: {} }
  for (const B of rows) {
    if (opt.canContinue && !opt.canContinue()) { sum.stopped = true; break }
    const r = await judgeEvent(db, aid, B, opt)
    try { refreshTickLock(db, opt.lockToken) } catch { /* 续不上就等它过期 */ }
    sum.calls += r.calls || 0
    if (r.shadowed) sum.shadowed = (sum.shadowed || 0) + r.shadowed
    if (r.skipped) { sum.skipped++; continue }
    if (r.failed) { sum.failed++; continue }
    if (r.stopped) { sum.stopped = true; break }
    sum.judged++
    for (const w of r.wrote) { sum.wrote++; sum.byKind[w.kind] = (sum.byKind[w.kind] || 0) + 1; sum.byStatus[w.status] = (sum.byStatus[w.status] || 0) + 1 }
  }
  return sum
}

/**
 * 该判哪几天：切事 v2 已收（doneAt 在）、日期早于本地今天、还有没判完的件；**按时间从早到晚**（范围要用先写出来的边）。
 */
export function daysToJudge(db, aid, { today, limit = 3, intra = false } = {}) {
  const days = db.prepare('SELECT DISTINCT day FROM events_v2 WHERE agent_id=? ORDER BY day').all(aid).map((r) => r.day)
  const out = []
  for (const d of days) {
    if (today && d >= today) continue
    // 2026-12-08（竖审 P0-2）：回填的 21 天没盖 `doneAt`（回填脚本直接 writeEventsV2），
    // 以前一律跳过 → 903 件（69%）永不判。旧天（早于今天）只要真有件就放行；今天/以后仍只认 doneAt。
    if (!flagGet(db, 'events.cut.v2.' + d + '.doneAt')) {
      const n = db.prepare('SELECT COUNT(*) n FROM events_v2 WHERE agent_id=? AND day=?').get(aid, d).n
      if (!n) continue
    }
    const ids = db.prepare("SELECT id FROM events_v2 WHERE agent_id=? AND day=? AND COALESCE(status,'')<>'closed'").all(aid, d).map((r) => r.id)
    const linkPending = ids.some((id) => !isDone(db, id) && failCount(db, id) < FAIL_MAX)
    // 件内打开时：之前判完的天也要补跑件内（只算够格、没判过、没失败用尽的件）
    const intraPending = !linkPending && intra && ids.some((id) => !isIntraDone(db, id) && intraFails(db, id) < FAIL_MAX && intraEligible(fragmentsOf(db, aid, id)))
    if (linkPending || intraPending) out.push(d)
    if (out.length >= limit) break
  }
  return out
}

/**
 * 悬空扫除：
 *   level 0：任一端不在 events_v2；
 *   level −1：任一端碎片没了，或两个碎片不再同属一件（被重切）。
 * 端点没了封 sealed='dangling'；端点还在但件已 closed 封 sealed='closed-endpoint'。返回封了几条。
 */
export function sweepDangling(db, aid, { nowIso = new Date().toISOString() } = {}) {
  // 2026-12-08（竖审 P1-3）：端点「还在但已经封口（status='closed'）」的边也要收掉——重切后旧件被标 closed，
  // 边还指着它，读口会带到幽灵件。原因分开记，不要和「端点根本不在」混成 dangling。
  const gone = db.prepare(`SELECT e.id FROM event_edges e WHERE e.agent_id=? AND e.level=0 AND e.valid_to IS NULL
    AND (NOT EXISTS (SELECT 1 FROM events_v2 v WHERE v.id=e.from_id AND v.agent_id=e.agent_id)
      OR NOT EXISTS (SELECT 1 FROM events_v2 v WHERE v.id=e.to_id AND v.agent_id=e.agent_id))`).all(aid)
  const closed = db.prepare(`SELECT e.id FROM event_edges e WHERE e.agent_id=? AND e.level=0 AND e.valid_to IS NULL
    AND (EXISTS (SELECT 1 FROM events_v2 v WHERE v.id=e.from_id AND v.agent_id=e.agent_id AND COALESCE(v.status,'')='closed')
      OR EXISTS (SELECT 1 FROM events_v2 v WHERE v.id=e.to_id AND v.agent_id=e.agent_id AND COALESCE(v.status,'')='closed'))`).all(aid)
  const rows1 = db.prepare(`SELECT e.id FROM event_edges e WHERE e.agent_id=? AND e.level=-1 AND e.valid_to IS NULL
    AND (NOT EXISTS (SELECT 1 FROM fragments f WHERE f.id=e.from_id)
      OR NOT EXISTS (SELECT 1 FROM fragments f WHERE f.id=e.to_id)
      OR NOT EXISTS (SELECT 1 FROM event_members a JOIN event_members b ON a.event_id=b.event_id
                     WHERE a.fragment_id=e.from_id AND b.fragment_id=e.to_id))`).all(aid)
  const goneIds = new Set(gone.map((r) => r.id))
  const closedOnly = closed.filter((r) => !goneIds.has(r.id))
  for (const r of [...gone, ...rows1]) sealRow(db, r.id, 'dangling', nowIso)
  for (const r of closedOnly) sealRow(db, r.id, 'closed-endpoint', nowIso)
  return gone.length + closedOnly.length + rows1.length
}

/* ---------------- 件内（level −1）：只找「事内转折」 ---------------- */

export const INTRA_SYS = `你是事件内部转折判断员。下面是一件事里按先后排的原话，每句带序号 [n]（主人 = 用户，我 = 助手）。
只找「转折」：事情的方向变了——前面做的 / 说的被推翻、被纠正、被放弃，或者做不下去卡住了，或者卡了很久终于收口。
这些**不是**转折（一律不写）：
- 主人问、我答；主人指示、我照做；我汇报做完了、主人说好——这是正常往下做，每件事里到处都是。
- 我给出更多细节、补充解释。
是转折的例子：
- 我提出方案 A，主人说「不对，应该是 B」，我改成 B（from=我提方案那句，to=主人纠正那句，revise）。
- 我说「我先认个错，上一条那个结论是猜的，查完不对」（from=我之前下结论那句，to=认错那句，revise）。
- 试了几次都跑不通，最后找到原因解决了（from=卡住那句，to=解决那句，resolve）。
大多数事一个转折都没有：这种就答 {"turns":[]}。拿不准也答 {"turns":[]}。最多 2 对。
每对：from = 上游那句（被推翻 / 被纠正 / 卡住的那句），to = 下游那句（纠正 / 改道 / 解决的那句）。from 可以比 to 晚（补记原因）。
kind 只用：revise（to 改写了 from）/ resolve（to 把卡住的 from 解决了）/ contradict（两句对同一件事说法相反）/ prevent（to 让 from 想做的事没做成）/ cause（from 出了问题，直接导致 to 改道）。
tier：3 = 话里明说「不对 / 错了 / 改成 / 卡住 / 放弃」，2 = 没明说但方向明显变了，1 = 勉强。
evidence：from 或 to 那句里一字不差的一小段（8~40 个字）。
只输出 JSON：{"turns":[{"from":序号,"to":序号,"kind":"","tier":1,"evidence":"","why":"一句话"}]}`

export const INTRA = { window: 60, overlap: 10, maxPairs: 2, minFrags: 6, minUser: 3, evMin: 8, lineChars: 60 }

/** 要不要跑：碎片 ≥6 且主人的话 ≥3 条。 */
export function intraEligible(frags) {
  return frags.length >= INTRA.minFrags && frags.filter((f) => f.role === 'user').length >= INTRA.minUser
}

/** 分窗：≤window 一窗；否则每窗 window 条、窗间重叠 overlap 条。返回 [{lo, hi}]（0 起，含两端）。 */
export function intraWindows(n, { window = INTRA.window, overlap = INTRA.overlap } = {}) {
  if (n <= window) return [{ lo: 0, hi: n - 1 }]
  const out = []
  const step = window - overlap
  for (let lo = 0; lo < n; lo += step) {
    const hi = Math.min(n - 1, lo + window - 1)
    out.push({ lo, hi })
    if (hi >= n - 1) break
  }
  return out
}

export function intraText(frags, { lo, hi }) {
  const lines = []
  for (let i = lo; i <= hi; i++) lines.push(`[${i + 1}] ${roleName(frags[i].role)}：${clip(frags[i].text, INTRA.lineChars)}`)
  return lines.join('\n')
}

/** 解析件内判。null = 不可用（失败）；{turns:[]} = 明确答了没有转折。越界 / 非法条目静默丢掉。 */
export function parseIntra(raw, { lo, hi }) {
  const j = parseJson(raw)
  if (!j || !Array.isArray(j.turns)) return null
  const turns = []
  for (const t of j.turns) {
    const from = Number(t && t.from), to = Number(t && t.to)
    const kind = normKind(t && t.kind)
    if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) continue
    if (from < lo + 1 || from > hi + 1 || to < lo + 1 || to > hi + 1) continue
    if (!CAUSAL.includes(kind)) continue
    let tier = Number(t.tier); if (![1, 2, 3].includes(tier)) tier = 1
    let conf = Number(t.confidence); conf = Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0
    turns.push({ from: from - 1, to: to - 1, kind, tier, confidence: conf, evidence: String((t && t.evidence) || '').trim(), why: String((t && t.why) || '').trim() })
  }
  return { turns }
}

const ikey = (kind, id) => fkey(kind, RUBRIC, id)
export const isIntraDone = (db, id) => flagGet(db, ikey('idone', id)) != null
export const intraFails = (db, id) => Number(flagGet(db, ikey('ifail', id))) || 0

/**
 * 判一件的内部转折。节点 = 同一件里的碎片（fragments.id）。
 * 失败（模型没给出可用输出）→ 记 fail，不记 done；明确 turns:[] → 记 done，0 行。
 */
export async function judgeIntra(db, aid, B, { complete, judge = judgeTag(), nowIso = new Date().toISOString() } = {}) {
  if (typeof complete !== 'function') throw new Error('judgeIntra 需要注入 complete')
  const out = { id: B.id, calls: 0, windows: 0, wrote: [] }
  // 2026-12-08（审查 P1-2）：件内 done 也存内容指纹——重切沿用 id、内容变了要重判，
  // 否则 idone 旗让这件再也不生成件内边。
  const ip = (() => { try { return JSON.parse(flagGet(db, ikey('idone', B.id)) || 'null') } catch { return null } })()
  if (ip) {
    if (ip.sig === eventSig(B)) return { ...out, skipped: 'done' }
    try { db.prepare('DELETE FROM flags WHERE key=?').run(ikey('idone', B.id)) } catch { /* 清不掉就继续判 */ }
  }
  if (intraFails(db, B.id) >= FAIL_MAX) return { ...out, skipped: 'failed-out' }
  const frags = fragmentsOf(db, aid, B.id)
  if (!intraEligible(frags)) return { ...out, skipped: 'small' }
  const wins = intraWindows(frags.length)
  out.windows = wins.length
  const used = new Set()
  let slots = INTRA.maxPairs
  for (const w of wins) {
    const raw = await call(complete, { system: INTRA_SYS, text: intraText(frags, w), maxTokens: 400, label: 'causal:intra' })
    out.calls++
    const p = parseIntra(raw, w)
    if (!p) {
      const n = intraFails(db, B.id) + 1
      flagSet(db, ikey('ifail', B.id), n)
      return { ...out, failed: 'intra', attempts: n }
    }
    for (const t of p.turns) {
      if (slots <= 0) break
      const fa = frags[t.from], fb = frags[t.to]
      const pairKey = [fa.id, fb.id].sort().join('|')
      if (used.has(pairKey)) continue
      const ev = strip(t.evidence)
      const frag = ev.length >= INTRA.evMin ? (strip(fa.text).includes(ev) ? fa.id : strip(fb.text).includes(ev) ? fb.id : '') : ''
      const status = frag && !unsure(t.confidence) ? 'confirmed' : 'candidate'
      // 2026-12-08（复查）：和 writeRow 同一条——新行不是 confirmed 就先封旧行的话，
      // 原来读得到的边会丢，换上来一条读口不认的 candidate。只有新行真能读时才封旧版本。
      if (status === 'confirmed') {
        const oldRows = db.prepare(`SELECT id, judge FROM event_edges WHERE agent_id=? AND level=-1 AND valid_to IS NULL
          AND ((from_id=? AND to_id=?) OR (from_id=? AND to_id=?))`).all(aid, fa.id, fb.id, fb.id, fa.id)
        for (const o of oldRows) if (!String(o.judge || '').endsWith('@' + RUBRIC)) sealRow(db, o.id, 'rejudged', nowIso)
      }
      // 2026-12-08（竖审 P1-6）：件内查重也按判词版本——以前换 rubric 后账重开、逐件重调模型，
      // 但查重不看版本，新边一条都写不进去（白跑一遍）。
      const dup = db.prepare(`SELECT id FROM event_edges WHERE agent_id=? AND level=-1 AND valid_to IS NULL
        AND ((from_id=? AND to_id=?) OR (from_id=? AND to_id=?)) AND judge LIKE ?`).get(aid, fa.id, fb.id, fb.id, fa.id, '%@' + RUBRIC)
      if (dup) continue
      used.add(pairKey)
      const row = {
        id: 'ee_' + sha([aid, -1, fa.id, fb.id, judge]), agent_id: aid, from_id: fa.id, to_id: fb.id, kind: t.kind, direction: 'forward',
        pull: pullOf(t.kind, t.tier), level: -1, confidence: t.confidence, evidence: t.evidence, status, resolution: null, judge,
        reason: jsonReason({ why: t.why, frag, tier: t.tier, event: B.id, verify: frag ? 'ok' : 'miss' }),
        valid_from: B.end_at, valid_to: null, created_at: nowIso, updated_at: nowIso,
      }
      try {
        db.prepare(`INSERT INTO event_edges(id,agent_id,from_id,to_id,kind,direction,pull,level,confidence,evidence,reason,status,resolution,judge,valid_from,valid_to,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(row.id, row.agent_id, row.from_id, row.to_id, row.kind, row.direction, row.pull, row.level, row.confidence, row.evidence, row.reason, row.status, row.resolution, row.judge, row.valid_from, row.valid_to, row.created_at, row.updated_at)
        out.wrote.push({ kind: row.kind, status, from: row.from_id, to: row.to_id })
        slots--
      } catch { /* 撞唯一索引 = 已有，不算失败 */ }
    }
  }
  flagSet(db, ikey('idone', B.id), JSON.stringify({ wrote: out.wrote.length, windows: out.windows, at: nowIso, sig: eventSig(B) }))
  return out
}

/** 判一天的件内转折：只跑够格的件；让路 / 失败照 judgeEvent 的规矩。 */
export async function judgeIntraDay(db, aid, day, opt = {}) {
  // cues 要选出来：eventSig 含 cues，漏了的话重切只改抓手时指纹永远是空，件内 done 不会重开。
  const rows = db.prepare("SELECT id, session_id, day, start_at, end_at, title, summary, cues, status, extra FROM events_v2 WHERE agent_id=? AND day=? AND COALESCE(status,'')<>'closed' ORDER BY start_at").all(aid, day)
  const sum = { day, events: rows.length, judged: 0, skipped: 0, failed: 0, stopped: false, calls: 0, wrote: 0 }
  for (const B of rows) {
    if (opt.canContinue && !opt.canContinue()) { sum.stopped = true; break }
    const r = await judgeIntra(db, aid, B, opt)
    try { refreshTickLock(db, opt.lockToken) } catch { /* 续不上就等它过期 */ }
    sum.calls += r.calls || 0
    if (r.skipped) { sum.skipped++; continue }
    if (r.failed) { sum.failed++; continue }
    sum.judged++
    sum.wrote += r.wrote.length
  }
  return sum
}

/** 一件里活着的件内边（读用）：confirmed，两端都在这件里。 */
export function intraEdgesOf(db, aid, eventId) {
  return db.prepare(`SELECT e.id, e.from_id, e.to_id, e.kind, e.pull, e.confidence, e.evidence, e.reason FROM event_edges e
    WHERE e.agent_id=? AND e.level=-1 AND e.valid_to IS NULL AND e.status='confirmed'
      AND e.from_id IN (SELECT fragment_id FROM event_members WHERE event_id=?)
      AND e.to_id IN (SELECT fragment_id FROM event_members WHERE event_id=?)
    ORDER BY ABS(e.pull) * e.confidence DESC`).all(aid, eventId, eventId)
}

/* ---------------- tick 互斥（W4：夜间管线与后台 worker 共用一份锁） ---------------- */

const LOCK_KEY = 'event.causal.link.busy'

/**
 * 拿「判边 tick」的锁：worker（每 30 分钟）和夜间管线（每一步）都会判边，
 * 两个入口同一天同时跑会重复调模型（done 账要等判完才写）。用 flags 里一把带过期的锁互斥。
 * 返回 true = 拿到；false = 别人正在跑（或锁没释放、等过期）。
 */
export function acquireTickLock(db, { by = 'tick', ttlMs = 30 * 60e3 } = {}) {
  try {
    // 2026-12-10（W5 尾巴）：读-判-写不是原子操作，两个进程可能同时拿到锁。
    // 改成一条 UPSERT：只有「没有锁」或「锁已过期」时 WHERE 才成立，changes===1 才算拿到。
    const token = Math.random().toString(36).slice(2, 10)
    const now = Date.now()
    const r = db.prepare(`INSERT INTO flags(key,value) VALUES(?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
      WHERE CAST(json_extract(flags.value,'$.at') AS INTEGER) IS NULL
         OR CAST(json_extract(flags.value,'$.at') AS INTEGER) <= ?`)
      .run(LOCK_KEY, JSON.stringify({ by: String(by), at: now, token }), now - ttlMs)
    return r.changes === 1 ? token : null
  } catch { return null }
}

export function releaseTickLock(db, token) {
  if (!token) return
  try {
    const cur = flagGet(db, LOCK_KEY)
    if (!cur) return
    const o = JSON.parse(cur) || {}
    if (o.token !== token) return
    db.prepare('DELETE FROM flags WHERE key=?').run(LOCK_KEY)
  } catch { /* 放不掉下次等过期 */ }
}

/** 续期：判边可能跑很久（一天几十件），每件判完把锁的 at 往前推，别让 30 分钟过期后另一个入口挤进来。
 *  只续自己那把（token 对得上）；token 缺省 = 不续（避免给别人的锁续命）。 */
export function refreshTickLock(db, token) {
  if (!token) return
  try {
    const cur = flagGet(db, LOCK_KEY)
    if (!cur) return
    const o = JSON.parse(cur) || {}
    if (o.token !== token) return
    flagSet(db, LOCK_KEY, JSON.stringify({ by: String(o.by || 'tick'), at: Date.now(), token }))
  } catch { /* 续不上就等它过期 */ }
}

export const tickLockKey = LOCK_KEY

