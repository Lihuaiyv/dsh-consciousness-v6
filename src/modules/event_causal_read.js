/**
 * 因果库·读（2026-12-07）：一句话 → 种子件 → 沿边走 → 一句线 / 追问回执。
 * 设计：docs/功能/1-记忆-读与联想/设计-因果库-存写读忘-2026-12-07.md §5、§7。
 *
 * 全部是算法，不调模型。红线：
 *   - 所有查询 JOIN events_v2 两端（悬空边自动没了）；
 *   - HIDE 读时过滤（共用 visibility.forgottenTurnIds，不写库，解除即恢复）；
 *   - 只读 confirmed / weak 且没封口的边；
 *   - 没有种子 / 没有边 → 返回空，不编；「没有出边」说成「记到这儿」，不说「结束了」；
 *   - 不做传递闭包，最多 2 跳；因最多 4 个、并列、不融合。
 */
import { CAUSAL, cuesOf, dfWeight, aliveScore, liveEdges, intraEdgesOf } from './event_causal_link.js'
import { forgottenTurnIds } from './visibility.js'

export const READ = { budget: 200, traceBudget: 600, maxCauses: 4, maxHops: 2, relatedMax: 2, hideRatio: 0.5, minAgeMin: 30, idleAlive: 0.3 }

const extraOf = (r) => { try { return JSON.parse((r && r.extra) || '{}') || {} } catch { return {} } }
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n)
const reasonOf = (e) => { try { return JSON.parse((e && e.reason) || '{}') || {} } catch { return {} } }
const q = (s) => `「${s}」`
/** 2026-12-09（W4.5/L2）：件名兜底——占位标题（「一件没命名的事…」/空）用 quotes[0]/summary 前 18 字，不写库。 */
export function nameOf(ev) {
  const t = String((ev && ev.title) || '').trim()
  if (t && !t.startsWith('一件没命名的事')) return t
  let q0 = ''
  try { const qs = JSON.parse((ev && ev.quotes) || '[]'); if (Array.isArray(qs) && qs.length) q0 = String(qs[0] || '').trim() } catch { /* 老库没有 */ }
  const s = q0 || String((ev && ev.summary) || '').trim()
  return s ? s.slice(0, 18) : (t || '（没命名）')
}
/** 句末标点去掉（拼句时统一加「。」，免得出现「。。」）。 */
const tidy = (s) => String(s || '').replace(/[。．.;；，,！!？?\s]+$/, '')
/** 模型写的理由里常带「A / B」（判的时候的代号），读给人听没有意义——带代号的整句不要。 */
const cleanWhy = (s, n = 40) => { const t = tidy(clip(s, n)); return /(^|[^A-Za-z])[AB]([^A-Za-z]|$)/.test(t) ? '' : t }

/* ---------------- HIDE ---------------- */

/** 一件是不是不可见：它的 turn 被忘掉的比例 ≥ hideRatio。没有 turn 的件当可见。 */
export function eventHidden(db, aid, id, forgotten, ratio = READ.hideRatio) {
  if (!forgotten || !forgotten.size) return false
  const turns = db.prepare(`SELECT DISTINCT f.turn_id t FROM event_members m JOIN fragments f ON f.id=m.fragment_id
    WHERE m.event_id=? AND f.agent_id=? AND f.turn_id IS NOT NULL AND f.turn_id<>''`).all(id, aid).map((r) => String(r.t))
  if (!turns.length) return false
  return turns.filter((t) => forgotten.has(t)).length / turns.length >= ratio
}

/** 一条边的证据碎片所在的 turn 是不是被忘了。reason.frag 空（没核验过）当可见。 */
export function edgeHidden(db, edge, forgotten) {
  if (!forgotten || !forgotten.size) return false
  const frag = reasonOf(edge).frag
  if (!frag) return false
  const r = db.prepare('SELECT turn_id t FROM fragments WHERE id=?').get(frag)
  return !!(r && r.t && forgotten.has(String(r.t)))
}

/* ---------------- 种子 ---------------- */

/**
 * 在 events_v2 上用抓手（cues + anchors）撞这句话：整词命中、稀有度加权（df 越大越不值钱）。
 * 刚结束 minAgeMin 分钟内的件不算（那是复述，不是想起）。返回按分数从高到低。
 */
export function seedsV2(db, aid, text, { nowMs = Date.now(), limit = 3, minAgeMin = READ.minAgeMin, forgotten = null } = {}) {
  const t = String(text || '').trim()
  if (!t) return []
  let rows = []
  // 2026-12-08（竖审 W3V2-02）：状态以 event_state 为准（events_v2.status 降级成副本）——
  // 否则两张表各写各的，重切时会出现「一边 closed、一边 null」的分叉。
  try {
    // 2026-12-08（复查）：summary 要选出来——下面的 summary 2-gram 补路一直读 r.summary，
    // 这行漏了它，那条路从加进来起就没生效过（等于只有抓手能撞上）。
    rows = db.prepare(`SELECT e.id, e.title, e.summary, e.day, e.start_at, e.end_at,
      COALESCE(s.status, e.status) AS status, e.cues, e.extra
      FROM events_v2 e LEFT JOIN event_state s ON s.event_id = e.id
      WHERE e.agent_id=? AND (COALESCE(s.status, e.status) IS NULL OR COALESCE(s.status, e.status)<>'closed')`).all(aid)
  } catch {
    try { rows = db.prepare("SELECT id, title, summary, day, start_at, end_at, status, cues, extra FROM events_v2 WHERE agent_id=? AND (status IS NULL OR status<>'closed')").all(aid) } catch { return [] }
  }
  const df = new Map()
  const cueMap = new Map()
  for (const r of rows) {
    const cs = cuesOf(r)
    cueMap.set(r.id, cs)
    for (const c of new Set(cs)) df.set(c, (df.get(c) || 0) + 1)
  }
  const out = []
  for (const r of rows) {
    const age = (nowMs - Date.parse(r.end_at)) / 60000
    if (Number.isFinite(age) && age < minAgeMin) continue
    // 和 event_recall.wordScore 同一道：含字母数字，或不少于 3 个字。两字常用词（继续/模型）不单独算命中。
    const matched = []
    for (const c of cueMap.get(r.id) || []) {
      if (!(/[A-Za-z0-9]/.test(c) || Array.from(c).length >= 3)) continue
      if (!t.includes(c)) continue
      matched.push(c)
    }
    // 先长后短再去重：短词落在已命中的长词里就不再另计（「门禁」包在「门禁脚本」里只算一条）。
    matched.sort((a, b) => b.length - a.length)
    const hits = []
    let score = 0
    for (const c of matched) {
      if (hits.some((h) => h.includes(c))) continue
      const w = dfWeight(df.get(c) || 1)
      if (w <= 0) continue
      score += w
      hits.push(c)
    }
    if (score > 0) out.push({ id: r.id, title: r.title, score, hits, end_at: r.end_at })
  }
  // 2026-12-08（W3-6）：抓手太少（模型只挑 2~6 个专名），用户原话常撞不上。补一路：
  // 用件 summary 的 2-gram 当低价撞点（0.3/颗）。summary 是模型写的概括、不是原话，
  // 不构成「用答案验答案」；标题仍不当证据（通用标题会污染，已实测回退）。
  for (const r of rows) {
    // 2026-12-08（复查）：刚结束的件不算——上面抓手那一路有 age 过滤，summary 这一路原来漏了，
    // 刚切出来的件会被自己的 summary 撞上（那是复述，不是想起）。
    const age = (nowMs - Date.parse(r.end_at)) / 60000
    if (Number.isFinite(age) && age < minAgeMin) continue
    const s2 = String(r.summary || '').replace(/\s+/g, '')
    if (s2.length < 4) continue
    let add = 0
    const seenG = new Set()
    for (let i = 0; i + 2 <= s2.length; i++) {
      const g = s2.slice(i, i + 2)
      if (seenG.has(g)) continue
      seenG.add(g)
      if (t.includes(g)) add += 0.3
    }
    if (add <= 0) continue
    const hit = out.find((x) => x.id === r.id)
    if (hit) hit.score += add
    else out.push({ id: r.id, title: r.title, score: add, hits: [], end_at: r.end_at })
  }
  // 2026-12-08（W3-6 评测）：排序加时间衰减——「想起」应偏向近的件；同一句话在同主题老件里
  // 也撞得上时，不能让 11 月的老件压过昨天刚发生的事。半衰期 60 天，保留 score 做 tiebreak。
  out.sort((a, b) => {
    const da = (nowMs - Date.parse(a.end_at)) / 864e5
    const db_ = (nowMs - Date.parse(b.end_at)) / 864e5
    const sa = a.score * Math.pow(0.5, Math.max(0, da) / 60)
    const sb = b.score * Math.pow(0.5, Math.max(0, db_) / 60)
    return sb - sa || String(b.end_at).localeCompare(String(a.end_at))
  })
  const fg = forgotten || forgottenTurnIds(db, aid)
  return out.filter((s) => !eventHidden(db, aid, s.id, fg)).slice(0, limit)
}

/* ---------------- 走边 ---------------- */

/** 取一批件的行（只取存在的）。 */
function loadEvents(db, aid, ids) {
  const out = new Map()
  const list = [...new Set(ids)]
  for (let i = 0; i < list.length; i += 200) {
    const part = list.slice(i, i + 200)
    const ph = part.map(() => '?').join(',')
    // 状态以 event_state 为准，events_v2.status 只是副本；老库没有状态表就退回本表。
    let rows = []
    try {
      rows = db.prepare(`SELECT e.id, e.session_id, e.day, e.start_at, e.end_at, e.title, e.summary, e.quotes,
        COALESCE(s.status, e.status) AS status, e.extra
        FROM events_v2 e LEFT JOIN event_state s ON s.event_id = e.id
        WHERE e.agent_id=? AND e.id IN (${ph})`).all(aid, ...part)
    } catch {
      rows = db.prepare(`SELECT id, session_id, day, start_at, end_at, title, summary, quotes, status, extra FROM events_v2 WHERE agent_id=? AND id IN (${ph})`).all(aid, ...part)
    }
    for (const r of rows) out.set(r.id, r)
  }
  return out
}

// I6（2026-12-10）：带情绪后置核验的边，给 ≤5% 的微弱加权（没 feelΔ 的边不变）
export const feelBoost = (e) => {
  try {
    const fd = JSON.parse((e && e.reason) || '{}').feelDelta
    if (!Number.isFinite(fd)) return 1
    return 1 + 0.05 * Math.tanh(fd / 0.3)
  } catch { return 1 }
}
const score = (e) => Math.abs(Number(e.pull) || 0) * (Number(e.confidence) || 0) * feelBoost(e)

/**
 * 沿边走：返回结构化的「线」。
 * { seed, causes:[{ev,edge}], down:[{ev,edge}]（强边，最多 2 跳）, related:[{ev,edge}], closedBy:{ev,edge}|null,
 *   conflicts:[{ev,edge}], inside:[{why,kind}], now:{ev,idle}, openEnd:boolean, edgeIds:[…] }
 */
export function traceOf(db, aid, seedId, { nowMs = Date.now(), forgotten = null, edges = null, params = {} } = {}) {
  const P = { ...READ, ...params }
  const fg = forgotten || forgottenTurnIds(db, aid)
  // 2026-12-08（审查 P2-5）：HIDE 批量预算——一次查完边的 frag turn 与候选件的 turn 集合，
  // 不再对每条边/每个候选件各查一次库（真库 1033 边时约 1000 查询/轮）。
  const rawEdges = edges || liveEdges(db, aid)
  const hiddenEdgeIds = new Set()
  const hiddenEventIds = new Set()
  if (fg && fg.size) {
    const fragIds = [...new Set(rawEdges.map((e) => reasonOf(e).frag).filter(Boolean))]
    const turnOf = new Map()
    for (let i = 0; i < fragIds.length; i += 500) {
      const part = fragIds.slice(i, i + 500)
      try { for (const r of db.prepare(`SELECT id, turn_id FROM fragments WHERE id IN (${part.map(() => '?').join(',')})`).all(...part)) if (r.turn_id) turnOf.set(String(r.id), String(r.turn_id)) } catch { /* 老库没有 */ }
    }
    for (const e of rawEdges) { const f = reasonOf(e).frag; if (f && turnOf.has(String(f)) && fg.has(turnOf.get(String(f)))) hiddenEdgeIds.add(e.id) }
  }
  const all = rawEdges.filter((e) => !hiddenEdgeIds.has(e.id))
  // 要取的件：种子的一跳邻居（两个方向）+ 这些邻居的出边另一头（第二跳往后）
  const near = new Set([seedId])
  for (const e of all) if (e.from_id === seedId || e.to_id === seedId) { near.add(e.from_id); near.add(e.to_id) }
  const ids = new Set(near)
  for (const e of all) if (near.has(e.from_id)) ids.add(e.to_id)
  const evs = loadEvents(db, aid, [...ids])
  // 件层的 HIDE：一次批量算每件的「被忘 turn 比例 ≥ hideRatio」
  const hiddenTx = new Map()
  if (fg && fg.size) {
    const idList = [...ids]
    for (let i = 0; i < idList.length; i += 400) {
      const part = idList.slice(i, i + 400)
      try {
        const rows = db.prepare(`SELECT m.event_id e, f.turn_id t, f.text tx FROM event_members m JOIN fragments f ON f.id=m.fragment_id
          WHERE f.agent_id=? AND m.event_id IN (${part.map(() => '?').join(',')}) AND f.turn_id IS NOT NULL AND f.turn_id<>''`).all(aid, ...part)
        const byEv = new Map()
        for (const r of rows) { if (!byEv.has(r.e)) byEv.set(r.e, []); byEv.get(r.e).push(String(r.t)) }
        for (const r of rows) { if (r.tx && fg.has(String(r.t))) { if (!hiddenTx.has(r.e)) hiddenTx.set(r.e, []); hiddenTx.get(r.e).push(String(r.tx)) } }
        for (const [ev, ts] of byEv) if (ts.length && ts.filter((t) => fg.has(t)).length / ts.length >= READ.hideRatio) hiddenEventIds.add(ev)
      } catch { /* 老库没有件表就都不隐藏 */ }
    }
  }
  // W6：引语脱敏——件没整件藏，但引语里若有「来自被忘轮」的原句，不能拿来当标题/话头。
  if (hiddenTx.size) {
    try {
      const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, '')
      for (const [eid, texts] of hiddenTx) {
        const ev = evs.get(eid)
        if (!ev) continue
        let qs = []
        try { qs = JSON.parse(ev.quotes || '[]') } catch { qs = [] }
        if (!Array.isArray(qs) || !qs.length) continue
        const bad = texts.map(norm).filter(Boolean)
        const keep = qs.filter((q) => { const n = norm(q); return !(n && bad.some((b) => n === b || n.includes(b) || b.includes(n))) })
        try { ev.quotes = JSON.stringify(keep) } catch { /* 改不动就当没脱敏 */ }
      }
    } catch { /* 脱敏失败不影响读口本身 */ }
  }
  const seed = evs.get(seedId)
  if (!seed || String(seed.status || '') === 'closed' || hiddenEventIds.has(seedId)) return null
  const strongOut = (id) => all.filter((e) => e.from_id === id && CAUSAL.includes(e.kind) && e.kind !== 'contradict' && e.direction === 'forward' && e.status === 'confirmed')
  const hop1 = strongOut(seedId)
  // 2026-12-08（审查 P2-7）：封口（closed）的件不算可见——重切后旧件不该在窗口期里进「因/后来」
  const visible = (id) => { const ev = evs.get(id); return !!ev && String(ev.status || '') !== 'closed' && !hiddenEventIds.has(id) }

  const causes = all
    .filter((e) => e.to_id === seedId && CAUSAL.includes(e.kind) && e.kind !== 'contradict' && e.direction === 'forward' && e.status === 'confirmed' && visible(e.from_id))
    .sort((a, b) => score(b) - score(a)).slice(0, P.maxCauses).map((e) => ({ ev: evs.get(e.from_id), edge: e }))

  // 往后：每跳取最重的一条强出边，最多 2 跳；不回头（不成环、不做闭包）
  const down = []
  const seen = new Set([seedId])
  let cur = seedId
  for (let hop = 0; hop < P.maxHops; hop++) {
    const outs = strongOut(cur).filter((e) => !seen.has(e.to_id) && visible(e.to_id)).sort((a, b) => score(b) - score(a))
    if (!outs.length) break
    const e = outs[0]
    down.push({ ev: evs.get(e.to_id), edge: e })
    seen.add(e.to_id)
    cur = e.to_id
  }

  const closedEdge = hop1.filter((e) => (e.kind === 'revise' || e.kind === 'resolve') && visible(e.to_id)).sort((a, b) => score(b) - score(a))[0]
  const closedBy = closedEdge ? { ev: evs.get(closedEdge.to_id), edge: closedEdge } : null

  const conflicts = all
    .filter((e) => e.kind === 'contradict' && (e.from_id === seedId || e.to_id === seedId) && (!e.resolution || e.resolution === 'suspended'))
    .map((e) => ({ ev: evs.get(e.from_id === seedId ? e.to_id : e.from_id), edge: e }))
    .filter((c) => c.ev && visible(c.ev.id))

  // 没有强出边：related 里时间在它之后的，兜底（措辞写明没证据是因果）
  let related = []
  if (!down.length) {
    related = all
      .filter((e) => e.kind === 'related' && (e.from_id === seedId || e.to_id === seedId))
      .map((e) => ({ ev: evs.get(e.from_id === seedId ? e.to_id : e.from_id), edge: e }))
      .filter((r) => r.ev && visible(r.ev.id) && String(r.ev.start_at) > String(seed.start_at))
      .sort((a, b) => score(b.edge) - score(a.edge) || String(b.ev.start_at).localeCompare(String(a.ev.start_at)))
      .slice(0, P.relatedMax)
  }

  const inside = intraEdgesOf(db, aid, seedId).filter((e) => !edgeHidden(db, e, fg)).slice(0, 2).map((e) => ({ why: clip(reasonOf(e).why, 40), kind: e.kind }))

  const last = down.length ? down[down.length - 1].ev : seed
  const idle = aliveScore(last, nowMs) < P.idleAlive
  const openEnd = !down.length && !closedBy
  const edgeIds = [...causes.map((c) => c.edge.id), ...down.map((d) => d.edge.id), ...conflicts.map((c) => c.edge.id)]
  return { seed, causes, down, related, closedBy, conflicts, inside, now: { ev: last, idle }, openEnd, edgeIds }
}

const isEmptyTrace = (t) => !t || (!t.causes.length && !t.down.length && !t.related.length && !t.conflicts.length && !t.inside.length)

/* ---------------- 成句 ---------------- */

const AFTER = {
  cause: (y) => `后来引出${q(y)}`,
  enable: (y) => `后来铺出${q(y)}`,
  prevent: (y) => `后来${q(y)}被挡住了`,
  revise: (y) => `后来又看到${q(y)}补了一层`,
  resolve: (y) => `${q(y)}把它收了口`,
}

/**
 * 一句线（≤budget 字）。超了按顺序砍：事内转折 → related → 第二跳 → 多余的因 → 最后硬截。
 * 什么都没有 → 空串（不出）。
 */
export function lineOf(trace, { budget = READ.budget } = {}) {
  if (isEmptyTrace(trace)) return { text: '', chars: 0 }
  const build = ({ inside = true, related = true, hop2 = true, causes = trace.causes.length }) => {
    const parts = []
    const me = q(nameOf(trace.seed))
    const cs = trace.causes.slice(0, causes)
    // 线总是点名它说的是哪件事：独立注入时前面没有别的句子交代「这件事」是谁
    if (cs.length === 1) {
      const why = cleanWhy(reasonOf(cs[0].edge).why, 30)
      parts.push(`${me}是接着${q(nameOf(cs[0].ev))}来的${why ? '——' + why : ''}`)
    } else if (cs.length > 1) parts.push(`${me}的因有${cs.length}个：${cs.map((c) => q(nameOf(c.ev))).join('')}`)
    if (trace.down.length) {
      const d0 = trace.down[0]
      let s = (AFTER[d0.edge.kind] || AFTER.cause)(nameOf(d0.ev))
      if (hop2 && trace.down.length > 1) s += `，再往后是${q(nameOf(trace.down[1].ev))}`
      parts.push(s)
    }
    if (trace.conflicts.length) parts.push(`未统一：${q(nameOf(trace.seed))}与${trace.conflicts.map((c) => q(nameOf(c.ev))).join('、')}`)
    if (related && trace.related.length) parts.push(`之后记到${trace.related.map((r) => q(nameOf(r.ev))).join('')}（没证据说是它引出来的）`)
    if (trace.openEnd) parts.push(trace.now.idle ? '记到这儿，之后搁着了' : '记到这儿，后面没记下直接的后续')
    if (inside && trace.inside.length) { const w = [...new Set(trace.inside.map((i) => cleanWhy(i.why)).filter(Boolean))]; if (w.length) parts.push(`中途：${w.join('；')}`) }
    if (parts.length && !parts[0].includes(me)) parts[0] = `${me}：${parts[0]}`
    const body = parts.map(tidy).filter(Boolean)
    return body.join('。') + (body.length ? '。' : '')
  }
  const tries = [
    {}, { inside: false }, { inside: false, related: false }, { inside: false, related: false, hop2: false },
    { inside: false, related: false, hop2: false, causes: Math.min(2, trace.causes.length) },
    { inside: false, related: false, hop2: false, causes: Math.min(1, trace.causes.length) },
  ]
  let body = ''
  for (const t of tries) { body = build(t); if (body.length + 2 <= budget) break }
  if (!body) return { text: '', chars: 0 }
  let text = `（${body}）`
  if (text.length > budget) text = text.slice(0, Math.max(1, budget - 2)) + '…）'
  return { text, chars: text.length }
}

/** 追问回执（event_trace 工具用）：ask = why | after | settled | open | all。≤traceBudget 字。 */
export function traceText(trace, { ask = 'all', budget = READ.traceBudget } = {}) {
  if (!trace) return '没找到这件事（或它已被忘记）。'
  const L = []
  L.push(`${q(nameOf(trace.seed))}（${String(trace.seed.day || '').slice(5)}${trace.seed.status ? '，' + trace.seed.status : ''}）`)
  const want = (k) => ask === 'all' || ask === k
  if (want('why')) {
    if (trace.causes.length) {
      L.push('因（并列，不融合）：')
      for (const c of trace.causes) L.push(`- ${q(nameOf(c.ev))}｜${c.edge.kind}｜${clip(c.edge.evidence, 40)}`)
    } else L.push('因：没找到直接证据（不等于没有）。')
    if (trace.inside.length) L.push('事内转折：' + trace.inside.map((i) => `${i.kind}｜${i.why}`).join('；'))
  }
  if (want('after')) {
    if (trace.down.length) for (const d of trace.down) L.push(`后来：${(AFTER[d.edge.kind] || AFTER.cause)(nameOf(d.ev))}｜${clip(extraOf(d.ev).result, 40)}`)
    else if (trace.related.length) L.push('之后记到（没证据说是它引出来的）：' + trace.related.map((r) => q(nameOf(r.ev))).join(''))
    else L.push('后来：记到这儿，没记下直接的后续。')
  }
  if (want('settled')) {
    if (trace.closedBy) L.push(`收口：${(AFTER[trace.closedBy.edge.kind] || AFTER.resolve)(nameOf(trace.closedBy.ev))}`)
    else if (trace.conflicts.length) L.push('未统一：' + trace.conflicts.map((c) => q(nameOf(c.ev))).join('、'))
    else L.push('收口：没记到收口，不等于还开着。')
  }
  if (want('open')) {
    const idle = trace.now.idle
    L.push(`现在到哪：${q(nameOf(trace.now.ev))}${idle ? '（已搁着）' : ''}${trace.conflicts.length ? '；有未统一的对立说法' : ''}`)
  }
  let s = L.join('\n')
  if (s.length > budget) s = s.slice(0, budget - 1) + '…'
  return s
}

/* ---------------- 入口 ---------------- */

/**
 * 一句话 → 一句线。依次试前 3 个种子，取第一个有线可出的。
 * 返回 { text, chars, seed, edgeIds } ；没有就 { text:'' }。
 */
export function readLineV2(db, aid, text, { nowMs = Date.now(), budget = READ.budget, forgotten = null } = {}) {
  const fg = forgotten || forgottenTurnIds(db, aid)
  const edges = liveEdges(db, aid)
  if (!edges.length) return { text: '', chars: 0 }
  for (const s of seedsV2(db, aid, text, { nowMs, forgotten: fg })) {
    const tr = traceOf(db, aid, s.id, { nowMs, forgotten: fg, edges })
    if (isEmptyTrace(tr)) continue
    const l = lineOf(tr, { budget })
    if (l.text) return { text: l.text, chars: l.chars, seed: s.id, edgeIds: tr.edgeIds, hits: s.hits }
  }
  return { text: '', chars: 0 }
}

/** 记一条读口账（events 表）；记不上不影响读。 */
export function recordInject(db, aid, r, { channel = 'chat' } = {}) {
  try {
    db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run('evt_' + Math.random().toString(36).slice(2, 12), aid, 'event.causal.inject', JSON.stringify({ seed: r.seed, edges: r.edgeIds || [], chars: r.chars, channel }), new Date().toISOString())
  } catch { /* 只记账 */ }
}

/** event_trace 工具：query（一句话）或 eventId，ask 问法。返回 { ok, text }。 */
/** 2026-12-09（W4.5/B）：方向性深链——why 逆箭头枚举 ≤3 跳的因、after 顺箭头枚举果，路径按分排序取前几条。只读。 */
export function traceDeep(db, aid, seedId, { dir = 'why', hops = 3, nowMs = Date.now(), forgotten = null, edges = null, limit = 3 } = {}) {
  const fg = forgotten || forgottenTurnIds(db, aid)
  const all = (edges || liveEdges(db, aid)).filter((e) => !edgeHidden(db, e, fg))
  const ids = new Set([seedId])
  for (const e of all) { ids.add(e.from_id); ids.add(e.to_id) }
  const evs = loadEvents(db, aid, [...ids])
  const paths = []
  const score = (t) => t.reduce((s, x) => s + Math.abs(Number(x.edge.pull) || 0.3) * (Number(x.ev.confidence) || 0.5), 0)
  const walk = (cur, seen, trail) => {
    if (trail.length >= hops) { paths.push(trail.slice()); return }
    const outs = all
      .filter((e) => (dir === 'why' ? e.to_id === cur : e.from_id === cur) && CAUSAL.includes(e.kind) && e.kind !== 'contradict' && e.direction === 'forward' && e.status === 'confirmed' && !seen.has(dir === 'why' ? e.from_id : e.to_id))
      .sort((a, b) => score([{ ev: evs.get(b.to_id) || evs.get(b.from_id), edge: b }]) - score([{ ev: evs.get(a.to_id) || evs.get(a.from_id), edge: a }]))
      .slice(0, 3)
    if (!outs.length) { if (trail.length) paths.push(trail.slice()); return }
    for (const e of outs) {
      const next = dir === 'why' ? e.from_id : e.to_id
      const ev = evs.get(next)
      if (!ev || String(ev.status || '') === 'closed') continue
      walk(next, new Set([...seen, next]), [...trail, { ev, edge: e }])
    }
  }
  walk(seedId, new Set([seedId]), [])
  return paths.sort((a, b) => score(b) - score(a)).slice(0, limit)
}

export function eventTrace(db, aid, { query = '', eventId = '', ask = 'all', nowMs = Date.now(), forgotten = null } = {}) {
  const fg = forgotten || forgottenTurnIds(db, aid)
  let id = String(eventId || '').trim()
  let hits = []
  if (!id && String(query || '').trim()) {
    const s = seedsV2(db, aid, query, { nowMs, forgotten: fg, minAgeMin: 0 })
    if (s.length) { id = s[0].id; hits = s }
  }
  if (!id) return { ok: false, text: '没撞上任何一件事（换个说法，或给 event_id）。' }
  const tr = traceOf(db, aid, id, { nowMs, forgotten: fg })
  // 2026-12-09（W4.5/B）：why/after 走方向性深链（3 跳 + 路径打分），失败回退浅版
  if ((ask === 'why' || ask === 'after') && tr) {
    try {
      const paths = traceDeep(db, aid, id, { dir: ask === 'why' ? 'why' : 'after', nowMs, forgotten: fg })
      if (paths.length) {
        const lines = paths.map((path, i) => {
          const names = [q(nameOf(tr.seed))].concat(path.map((x) => q(nameOf(x.ev))))
          const kinds = path.map((x) => x.edge.kind).join(' → ')
          return `${i + 1}. ${names.join(' → ')}（${kinds}）`
        })
        const head = ask === 'why' ? '为什么（逆着找因，最多 3 跳）' : '后来（顺着找果，最多 3 跳）'
        return { ok: true, text: `${head}：\n${lines.join('\n')}\n（下面是原来那句线。）\n${traceText(tr, { ask })}`, seed: id }
      }
    } catch { /* 深链失败回退浅版 */ }
  }
  const text = traceText(tr, { ask: ['why', 'after', 'settled', 'open', 'all'].includes(ask) ? ask : 'all' })
  return { ok: !!tr, text: hits.length > 1 ? text + `\n（还撞上了：${hits.slice(1, 3).map((h) => q(h.title)).join('')}）` : text, seed: id }
}
