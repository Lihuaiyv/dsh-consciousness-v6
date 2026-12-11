/**
 * 遗忘可见性（只读）：哪些记忆、哪些轮次属于「已经说好要忘的」。
 *
 * 为什么要单独一层：`asof` 取原话有两条路（按 turn_id 直读、按话题在时间窗里搜），
 * 两条都不看可见性——结论 HIDE 了，原话还能被端出来。汇流也会读原话，必须共用同一层，
 * 否则修了这边、那边又漏一遍，同一个洞开两次。
 *
 * 口径：
 *   - 记忆层：memory_timeline 里出现过 HIDE / DELETE 的 memory_id，或 memory_items 已是
 *     soft_deleted / deleted / 有 deleted_at。
 *   - 轮次层：这些记忆在 memory_items.source_turn_id 或 fact_archive.source_turn_id 上
 *     指向的 turn。
 *   - 粒度：**整轮排除**。用户说「忘掉这件事」时，那一轮的原话就是那件事本身；
 *     留半句反而是更糟的泄露（见 bug-asof-遗忘不彻底-2026-11-09.md §4.1）。
 *
 * 边界：只读。不写表、不改状态、不 touch。
 */

import { planForget } from './fact_forget.js'

/** 已经说好要忘的记忆 id 集合。 */
export function forgottenMemoryIds(db, aid) {
  const out = new Set()
  if (!aid) return out
  const gateHidden = new Set()
  try {
    // 2026-12-07（W1-6）：认 UNHIDE——按每个 memory 的最后一条 op 算；以前只要出现过 HIDE 就永远算已忘。
    // 也只认 actor='user'（NULL 当老账兼容）：门禁拒收不算用户要忘。
    const rows = db.prepare(
      "SELECT memory_id, op, actor FROM memory_timeline WHERE agent_id=? AND op IN ('HIDE','DELETE','UNHIDE','REACTIVATE') ORDER BY seq"
    ).all(aid)
    const last = new Map()
    for (const r of rows) if (r.memory_id) last.set(String(r.memory_id), { op: String(r.op), actor: r.actor == null ? null : String(r.actor) })
    for (const [id, v] of last) {
      if (v.op === 'HIDE' || v.op === 'DELETE') {
        if (v.actor && v.actor !== 'user') { gateHidden.add(id); continue }
        out.add(id)
        continue
      }
      // 2026-12-07（W1-deep3）：非 user 的 UNHIDE / REACTIVATE 不算撤销（写侧只认 user，读侧原来不认 actor，两套口径）。
      if (v.actor && v.actor !== 'user') continue
    }
  } catch { /* 老库没有时效索引 */ }
  try {
    const rows = db.prepare(
      "SELECT id FROM memory_items WHERE agent_id=? AND (status IN ('soft_deleted','deleted') OR deleted_at IS NOT NULL)"
    ).all(aid)
    // 门禁拒收（actor≠user 的 HIDE）不算用户要忘，别从状态位把它捞回来。
    for (const r of rows) if (r.id && !gateHidden.has(String(r.id))) out.add(String(r.id))
  } catch { /* 老库没有 deleted_at */ }
  return out
}

/**
 * 落在某个时间窗里的「已忘」记忆条数。
 * 用途：老账可能没有 source_turn_id（现库 55 条 HIDE 全部如此），精确到轮封不住；
 * 这时 asof 只能保守处理——这一窗里但凡有忘掉的东西，就不按话题去搜原文。
 */
export function forgottenInWindow(db, aid, from, to) {
  const ids = [...forgottenMemoryIds(db, aid)]
  if (!ids.length) return 0
  const hit = new Set()
  const CHUNK = 200
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK)
    const ph = part.map(() => '?').join(',')
    try {
      for (const r of db.prepare(
        `SELECT id FROM memory_items WHERE agent_id=? AND id IN (${ph}) AND created_at>=? AND created_at<?`
      ).all(aid, ...part, from, to)) hit.add(String(r.id))
    } catch { /* ignore */ }
    try {
      for (const r of db.prepare(
        `SELECT memory_id id FROM fact_archive WHERE agent_id=? AND memory_id IN (${ph}) AND created_at>=? AND created_at<?`
      ).all(aid, ...part, from, to)) hit.add(String(r.id))
    } catch { /* ignore */ }
  }
  return hit.size
}

/**
 * 「已忘」的时间窗：老账没有 turn 链，只能按时间划一个保守窗。
 * 中心优先用来源原话的时间（有链时更准），没有就用入库时间。
 * 这样只封那一段，不会因为一条老账把整年的原话都封掉。
 */
export function forgottenWindows(db, aid, { slackHours = 12, from = null, to = null } = {}) {
  const ids = [...forgottenMemoryIds(db, aid)]
  if (!ids.length) return []
  const centers = new Map()
  const CHUNK = 200
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK)
    const ph = part.map(() => '?').join(',')
    try {
      for (const r of db.prepare(
        `SELECT id, created_at, source_turn_id FROM memory_items WHERE agent_id=? AND id IN (${ph})`
      ).all(aid, ...part)) {
        centers.set(String(r.id), { at: r.created_at, turn: r.source_turn_id || null })
      }
    } catch { /* ignore */ }
    try {
      for (const r of db.prepare(
        `SELECT memory_id id, created_at, source_turn_id FROM fact_archive WHERE agent_id=? AND memory_id IN (${ph})`
      ).all(aid, ...part)) {
        const prev = centers.get(String(r.id)) || {}
        centers.set(String(r.id), {
          at: prev.at || r.created_at,
          turn: prev.turn || r.source_turn_id || null,
        })
      }
    } catch { /* ignore */ }
  }
  const slack = Math.max(0, Number(slackHours) || 12) * 3600000
  const out = []
  for (const [id, c] of centers) {
    let center = Date.parse(c.at)
    if (c.turn) {
      try {
        const t = db.prepare('SELECT MIN(created_at) t FROM fragments WHERE agent_id=? AND turn_id=?').get(aid, String(c.turn))
        if (t && t.t) center = Date.parse(t.t)
      } catch { /* ignore */ }
    }
    if (!Number.isFinite(center)) continue
    const a = new Date(center - slack).toISOString()
    const b = new Date(center + slack).toISOString()
    if (from && b < from) continue
    if (to && a > to) continue
    out.push({ memory_id: id, from: a, to: b })
  }
  return out
}

/** 只追加账里还生效的轮次（W1-6）。 */
export function forgottenTurnIdsFromTable(db, aid) {
  const out = new Set()
  try {
    for (const r of db.prepare(
      'SELECT DISTINCT turn_id FROM forgotten_turn WHERE agent_id=? AND undone_at IS NULL'
    ).all(aid)) if (r.turn_id) out.add(String(r.turn_id))
  } catch { /* 老库还没有这张表 */ }
  return out
}

/** 这些记忆指向的原话轮次（整轮算被忘）。合并：只追加账 + 旧反推。 */
export function forgottenTurnIds(db, aid) {
  const out = forgottenTurnIdsFromTable(db, aid)
  const ids = [...forgottenMemoryIds(db, aid)]
  if (!ids.length) return out
  const CHUNK = 200
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK)
    const ph = part.map(() => '?').join(',')
    try {
      const rows = db.prepare(
        `SELECT source_turn_id t FROM memory_items
          WHERE agent_id=? AND source_turn_id IS NOT NULL AND source_turn_id<>'' AND id IN (${ph})`
      ).all(aid, ...part)
      for (const r of rows) if (r.t) out.add(String(r.t))
    } catch { /* ignore */ }
    try {
      const rows = db.prepare(
        `SELECT source_turn_id t FROM fact_archive
          WHERE agent_id=? AND source_turn_id IS NOT NULL AND source_turn_id<>'' AND memory_id IN (${ph})`
      ).all(aid, ...part)
      for (const r of rows) if (r.t) out.add(String(r.t))
    } catch { /* ignore */ }
  }
  return out
}

/** W1-6b：一个候选（事件 / 记忆）能指回哪些轮次；取不到就空集。 */
export function turnRefsOfCandidate(db, aid, cand) {
  const out = new Set()
  if (!cand || !cand.id) return out
  try {
    if (cand.source === 'event' || String(cand.id || '').startsWith('ev2_')) {
      if (String(cand.id || '').startsWith('ev2_')) {
        // 2026-12-08（竖审 W3V2-02）：轮桥是权威（一轮跨两件也都在）；取不到再退回成员反推。
        try {
          for (const r of db.prepare('SELECT turn_id t FROM turn_bridge WHERE event_id=?').all(String(cand.id))) if (r.t) out.add(String(r.t))
        } catch { /* 老库没有轮桥 */ }
        for (const r of db.prepare(`SELECT f.turn_id t FROM event_members m JOIN fragments f ON f.id=m.fragment_id
          WHERE m.event_id=? AND f.turn_id IS NOT NULL`).all(String(cand.id))) if (r.t) out.add(String(r.t))
      }
      const row = cand.source === 'event' ? db.prepare('SELECT source_cold_ids FROM hot_events WHERE id=?').get(String(cand.id)) : null
      let coldIds = []
      try { coldIds = JSON.parse((row && row.source_cold_ids) || '[]') } catch { coldIds = [] }
      for (const cid of coldIds) {
        const c = db.prepare('SELECT turn_ids FROM cold_events WHERE id=?').get(String(cid))
        let ts = []
        try { ts = JSON.parse((c && c.turn_ids) || '[]') } catch { ts = [] }
        for (const t of ts) if (t) out.add(String(t))
      }
    } else {
      const m = db.prepare('SELECT source_turn_id FROM memory_items WHERE id=?').get(String(cand.id))
      if (m && m.source_turn_id) out.add(String(m.source_turn_id))
    }
  } catch { /* 老库没有这些表 */ }
  return out
}

/**
 * 2026-12-07（W1-deep）：按 id 前缀分三层查（mem_ / raw_ / far_），返回该丢的 id 集合。
 * 以前 retrieve / recall_tool 各写一份只查 memory_items 的过滤，raw（T4）和 fact 存根（far_）都漏。
 */
export function forgottenItemIds(db, aid, items) {
  const forget = forgottenTurnIds(db, aid)
  const drop = new Set()
  if (!forget.size || !Array.isArray(items) || !items.length) return drop
  const explicitlyHidden = forgottenMemoryIds(db, aid)
  const by = { mem: [], raw: [], far: [], ev2: [] }
  for (const it of items) {
    const id = String((it && it.id) || '')
    if (!id) continue
    if (id.startsWith('raw_') || id.startsWith('turn_')) by.raw.push(id)
    else if (id.startsWith('far_')) by.far.push(id)
    else if (id.startsWith('ev2_')) by.ev2.push(id)
    else if (id.startsWith('mem_')) by.mem.push(id)
  }
  const chunks = (arr, fn) => {
    for (let i = 0; i < arr.length; i += 200) {
      const part = arr.slice(i, i + 200)
      fn(part, part.map(() => '?').join(','))
    }
  }
  chunks(by.mem, (part, ph) => {
    try {
      for (const r of db.prepare(`SELECT id, source_turn_id, type FROM memory_items WHERE agent_id=? AND id IN (${ph})`).all(aid, ...part)) {
        // 2026-12-10（地基 §8）：事实只认「显式 HIDE」与「出处链」——没有 support 的老事实
        // 不许被轮次级联 HIDE，只能封口。所以 type='fact' 跳过 source_turn_id 那条旧反推。
        if (explicitlyHidden.has(String(r.id))) { drop.add(String(r.id)); continue }
        if (String(r.type) === 'fact') continue
        if (r.source_turn_id && forget.has(String(r.source_turn_id))) drop.add(String(r.id))
      }
    } catch { /* 老库没有这列 */ }
    // W8-5（2026-12-10）：事实跟着出处走——支撑碎片所在的轮**全部**被忘，事实一起丢；
    // 只忘一部分的不在这里丢（读时脱敏，见 fact_forget.maskQuotes）。
    try {
      const rows = db.prepare(`SELECT ms.memory_id mid, ms.fragment_id fid, f.turn_id t
        FROM memory_support ms LEFT JOIN fragments f ON f.id=ms.fragment_id
        WHERE ms.memory_id IN (${ph})`).all(...part)
      const byMid = new Map()
      for (const r of rows) {
        const mid = String(r.mid)
        if (!byMid.has(mid)) byMid.set(mid, [])
        byMid.get(mid).push({ fragment_id: String(r.fid), turn_id: r.t ? String(r.t) : '' })
      }
      for (const [mid, sups] of byMid) {
        const hidden = new Set(sups.filter((s) => s.turn_id && forget.has(s.turn_id)).map((s) => s.fragment_id))
        if (planForget({ supports: sups, forgotten: hidden }).action === 'hide') drop.add(mid)
      }
    } catch { /* 没有 memory_support 表 */ }
  })
  chunks(by.raw, (part, ph) => {
    try {
      for (const r of db.prepare(`SELECT id, turn_id FROM fragments WHERE agent_id=? AND id IN (${ph})`).all(aid, ...part)) {
        if (r.turn_id && forget.has(String(r.turn_id))) drop.add(String(r.id))
      }
    } catch { /* 老库没有 fragments */ }
  })
  // 2026-12-08（横竖审）：件也要被忘口管——件里任一成员轮被忘，整件从候选里丢。
  chunks(by.ev2, (part, ph) => {
    try {
      for (const r of db.prepare(`SELECT DISTINCT m.event_id eid, f.turn_id t FROM event_members m
        JOIN fragments f ON f.id=m.fragment_id WHERE m.agent_id=? AND m.event_id IN (${ph})`).all(aid, ...part)) {
        if (r.t && forget.has(String(r.t))) drop.add(String(r.eid))
      }
    } catch { /* 老库没有件表 */ }
  })
  chunks(by.far, (part, ph) => {
    try {
      for (const r of db.prepare(`SELECT id, source_turn_id FROM fact_archive WHERE agent_id=? AND id IN (${ph})`).all(aid, ...part)) {
        if (r.source_turn_id && forget.has(String(r.source_turn_id))) drop.add(String(r.id))
      }
    } catch { /* 老库没有存根 */ }
  })
  return drop
}

/** 一轮是不是被忘了。给单点调用用；批量别用它（每次都会重算集合）。 */
export function isTurnForgotten(db, aid, turnId, forgotten = null) {
  if (!turnId) return false
  const set = forgotten instanceof Set ? forgotten : forgottenTurnIds(db, aid)
  return set.has(String(turnId))
}

/**
 * 过滤一批带 turn_id 的行。返回 { kept, dropped }。
 * dropped 只计数，不带正文——日志里不该再出现被忘的内容。
 */
export function filterForgotten(db, aid, rows, { key = 'turn_id', forgotten = null } = {}) {
  const set = forgotten instanceof Set ? forgotten : forgottenTurnIds(db, aid)
  const kept = []
  let dropped = 0
  for (const r of rows || []) {
    const t = r && r[key]
    if (t && set.has(String(t))) { dropped++; continue }
    kept.push(r)
  }
  return { kept, dropped }
}
