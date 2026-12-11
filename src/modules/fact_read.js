/**
 * 事实读口（W8-4）
 *
 * 口径：地基 §7。
 *   - 两跳现算：memory_support → fragments → event_members → events_v2.title
 *   - 事实**不占主位**，只做副句；副句三种情况见 sublineRule
 *   - 出处行硬约束：标题 12 +「来自《》：」5 + quote 12 = 29 ≤ 30
 *   - 2026-12-11：读口权重开关 memory.facts.quality.read（off/shadow/on）
 *     shadow = 只记「按 quality 会选谁」，不改实际注入；on 才按 quality 排序 + 0.5 下限。
 * 本模块只做读取与排版，不改注入预算、不改候选池分数。
 */
import { getParam } from '../kernel.js'
import { localDay } from '../db.js'

/** 一条事实的两跳证据（拿不到件就只回碎片那一跳）。 */
export function twoHop(db, factRows, { budget = 2 } = {}) {
  const out = []
  for (const f of Array.isArray(factRows) ? factRows : []) {
    if (out.length >= budget) break
    const id = typeof f === 'string' ? f : String(f && f.memory_id)
    let supports = []
    try {
      supports = db.prepare('SELECT fragment_id, quote FROM memory_support WHERE memory_id=? ORDER BY fragment_id').all(id)
    } catch { supports = [] }
    const fragIds = [...new Set(supports.map((s) => String(s.fragment_id)))]
    let eventId = null
    let title = null
    if (fragIds.length) {
      const marks = fragIds.map(() => '?').join(',')
      try {
        const e = db.prepare(
          `SELECT event_id FROM event_members WHERE fragment_id IN (${marks}) LIMIT 1`,
        ).get(...fragIds)
        eventId = e ? String(e.event_id) : null
        if (eventId) {
          const t = db.prepare('SELECT title FROM events_v2 WHERE id=?').get(eventId)
          title = t ? String(t.title) : null
        }
      } catch { /* 表不在就只回 quote */ }
    }
    const fact = typeof f === 'object' ? String(f.value ?? f.text ?? '') : ''
    out.push({
      memory_id: id,
      fact,
      event_id: eventId,
      title,
      quote: supports.length ? String(supports[0].quote) : null,
      support_fragments: fragIds,
    })
  }
  return out
}

/**
 * 副句要不要出（主位是 event 时按件集合判）：
 *   - 事实件集合 ⊇ 主位件且还含别的件 → show（跨件结论，有增量）
 *   - 集合 == {主位件} → drop-redundant（与主位同一件事）
 *   - 不含主位件 → drop-unrelated（无关，别抢位）
 * 主位是 memory：subject_key 不同 → show；thread → show。
 */
export function sublineRule({ main, mainEventId = null, factEventIds = [], mainSubjectKey = null, factSubjectKey = null } = {}) {
  const evs = [...new Set((factEventIds || []).map(String).filter(Boolean))]
  if (main === 'thread') return { show: true, reason: 'thread' }
  if (main === 'memory') {
    if (mainSubjectKey == null || factSubjectKey == null) return { show: true, reason: 'memory-unknown-subject' }
    return String(mainSubjectKey) === String(factSubjectKey)
      ? { show: false, reason: 'drop-same-subject' }
      : { show: true, reason: 'memory-diff-subject' }
  }
  if (main === 'event') {
    if (!mainEventId) return { show: false, reason: 'drop-no-main-event' }
    if (!evs.includes(String(mainEventId))) return { show: false, reason: 'drop-unrelated' }
    return evs.length > 1 ? { show: true, reason: 'cross-event' } : { show: false, reason: 'drop-redundant' }
  }
  return { show: false, reason: 'drop-no-main' }
}

const cut = (s, n) => {
  const t = String(s ?? '')
  return t.length > n ? t.slice(0, n) : t
}

/** 副句两行：事实一行 +「来自《》：」出处一行。合计 ≤70。 */
export function formatSubline({ fact, title, quote } = {}) {
  const f = cut(fact, 40)
  const t = cut(title || '一件事', 12)
  const q = cut(quote || '', 12)
  return { fact: f, source: `来自《${t}》：${q}`, chars: f.length + t.length + q.length + 5 }
}

/**
 * 注入用的副句行（W8-4 接线）。
 * 只在主位明确（ctx.main）时出，且最多 2 条；每条两行。
 * 调用方没给主位就什么都不出——保证默认行为不变。
 */
export function factLinesForInjection(db, aid, ctx = {}, { maxFacts = 2, touch = false } = {}) {
  const main = ctx.main || null
  if (!main) return []
  const mainEventId = ctx.mainEventId ? String(ctx.mainEventId) : null
  const mainSubjectKey = ctx.mainSubjectKey ? String(ctx.mainSubjectKey) : null
  const today = localDay()
  let rows = []
  try {
    // valid_to 已过的事实不进注入（Mem0 的 expiration 语义；只影响读，不改库）。
    rows = db.prepare(
      `SELECT mi.id, mi.text, mi.created_at, fs.entity_id, fs.quality, e.name AS entity_name
         FROM memory_items mi
         LEFT JOIN fact_struct fs ON fs.memory_id = mi.id
         LEFT JOIN entities e ON e.id = fs.entity_id
        WHERE mi.agent_id=? AND mi.type='fact' AND mi.status='active' AND mi.invalid_at IS NULL
          AND (fs.valid_to IS NULL OR fs.valid_to = '' OR fs.valid_to >= ?)
          AND COALESCE(fs.future, 0) = 0
        ORDER BY mi.created_at DESC LIMIT 40`,
    ).all(aid, today)
  } catch { return [] }
  // 实体桥（Mem0 的 entity boost 简化版）：这句话里提到的事实实体排前面。
  const talk = String(ctx.text || '')
  rows.sort((a, b) => {
    const am = a.entity_name && talk.includes(String(a.entity_name)) ? 1 : 0
    const bm = b.entity_name && talk.includes(String(b.entity_name)) ? 1 : 0
    if (am !== bm) return bm - am
    return String(b.created_at || '').localeCompare(String(a.created_at || ''))
  })
  const eligible = []
  for (const r of rows) {
    const evs = eventIdsOf(db, r.id)
    const st = structRow(db, r.id)
    const rule = sublineRule({
      main, mainEventId,
      factEventIds: evs,
      mainSubjectKey, factSubjectKey: st && st.subject_key,
    })
    if (rule.show) eligible.push({ r, q: Number(r.quality) || 0 })
  }
  let mode = 'off'
  try {
    const raw = getParam(db, aid, 'memory.facts.quality.read')
    mode = (raw == null || raw === '') ? 'shadow' : String(raw)
  } catch { mode = 'off' }
  let cutoff = 0.5
  try { cutoff = Number(getParam(db, aid, 'memory.facts.quality.min') || 0.5) || 0.5 } catch { cutoff = 0.5 }
  const byQuality = [...eligible]
    .filter((x) => x.q >= cutoff)
    .sort((a, b) => b.q - a.q || String(b.r.created_at || '').localeCompare(String(a.r.created_at || '')))
    .slice(0, maxFacts)
  let picked
  if (mode === 'on') picked = byQuality
  else {
    picked = eligible.slice(0, maxFacts)
    if (mode === 'shadow') recordRankShadow(db, { main, oldIds: picked.map((x) => String(x.r.id)), wouldIds: byQuality.map((x) => String(x.r.id)), cutoff })
  }
  const out = []
  for (const { r } of picked) {
    const hop = twoHop(db, [r.id], { budget: 1 })[0] || null
    const line = formatSubline({ fact: String(r.text || ''), title: hop && hop.title, quote: hop && hop.quote })
    out.push({ text: line.fact, key: 'fact:' + r.id })
    out.push({ text: line.source, key: 'factsrc:' + r.id })
    // A-MEM 的 retrieval_count：事实被用到就记一笔（默认关，只影响计数，不改内容）。
    if (touch) {
      try { db.prepare('UPDATE memory_items SET hits=hits+1, last_hit_at=? WHERE id=?').run(new Date().toISOString(), r.id) } catch { /* 老库没这列 */ }
    }
  }
  return out
}

/** shadow 账：只记「按 quality 会选谁」，不参与注入；一天最多 50 条。 */
function recordRankShadow(db, { main, oldIds, wouldIds, cutoff }) {
  try {
    const key = 'memory.fact.rank.shadow.' + localDay()
    let list = []
    try { const r = db.prepare('SELECT value FROM flags WHERE key=?').get(key); if (r) list = JSON.parse(String(r.value)) || [] } catch { list = [] }
    list.push({ at: new Date().toISOString(), main, old: oldIds, would: wouldIds, cutoff })
    if (list.length > 50) list = list.slice(-50)
    db.prepare('INSERT OR REPLACE INTO flags(key,value) VALUES(?,?)').run(key, JSON.stringify(list))
  } catch { /* shadow 写不进不影响注入 */ }
}

function structRow(db, id) {
  try { return db.prepare('SELECT * FROM fact_struct WHERE memory_id=?').get(String(id)) || null } catch { return null }
}
function eventIdsOf(db, id) {
  try {
    const frs = db.prepare('SELECT fragment_id FROM memory_support WHERE memory_id=?').all(String(id)).map((x) => String(x.fragment_id))
    if (!frs.length) return []
    const marks = frs.map(() => '?').join(',')
    return [...new Set(db.prepare(`SELECT event_id FROM event_members WHERE fragment_id IN (${marks})`).all(...frs).map((x) => String(x.event_id)))]
  } catch { return [] }
}
