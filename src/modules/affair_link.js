/**
 * 把 affair_rows 指回当天的事件（2026-12-08 初版，2026-12-09 收口加强）。
 *
 * 为什么单独一步：事行是「这一轮」实时写的，而件是夜里切事才切出来的——写事行那一刻件还不存在。
 * 正确时序：切事成功之后，按事行的时间补写 event_id；只填 NULL 行，可重复跑（幂等），贴不上就留空。
 *
 * 三条路（按可靠度从高到低，逐条试，前一条不中才走下一条）：
 *   1) 精确时间：事行的 at == 某条碎片的时间 → 碎片所属的件（唯一才写）
 *   2) 唯一时间窗：at 只落在某一件的 [start_at, end_at] 里（多件重叠不写）
 *   3) 同会话最近碎片：有 conversation_id 时，同会话里离 at 最近（≤30 秒）的碎片 → 件
 * 2026-12-09 实测：旧版只有第 2 条路，连上 844 条（3.2%）；三条路补齐后 22,747 条（86.9%）。
 */
export function linkAffairEvents(db, aid, day, { dryRun = false } = {}) {
  const out = { day, rows: 0, updated: 0, exact: 0, window: 0, session: 0, ambiguous: 0, unmatched: 0 }
  let rows
  try {
    rows = db.prepare(`SELECT id, at, conversation_id FROM affair_rows
      WHERE agent_id=? AND day=? AND (event_id IS NULL OR event_id='')`).all(aid, day)
  } catch { return out }
  out.rows = rows.length
  if (!rows.length) return out

  // 碎片：这一天有哪些「时间点 → 件」（同一天，跨件查重）
  let frags = []
  try {
    frags = db.prepare(`SELECT f.id, f.created_at, f.session_id, m.event_id FROM fragments f
      JOIN event_members m ON m.fragment_id=f.id
      WHERE f.agent_id=? AND f.day=?`).all(aid, day)
  } catch { frags = [] }
  const byAt = new Map()
  const bySession = new Map()
  for (const f of frags) {
    const t = String(f.created_at || '')
    if (t) {
      if (!byAt.has(t)) byAt.set(t, new Set())
      byAt.get(t).add(f.event_id)
    }
    const s = String(f.session_id || '')
    if (s) {
      if (!bySession.has(s)) bySession.set(s, [])
      bySession.get(s).push({ at: Date.parse(f.created_at), ev: f.event_id })
    }
  }
  for (const arr of bySession.values()) arr.sort((a, b) => a.at - b.at)

  let evs = []
  try { evs = db.prepare('SELECT id, start_at, end_at FROM events_v2 WHERE agent_id=? AND day=?').all(aid, day) } catch { evs = [] }
  const win = evs.map((e) => ({ id: e.id, a: Date.parse(e.start_at), b: Date.parse(e.end_at) })).filter((e) => Number.isFinite(e.a) && Number.isFinite(e.b))

  const upd = db.prepare('UPDATE affair_rows SET event_id=? WHERE id=? AND (event_id IS NULL OR event_id=?)')
  for (const r of rows) {
    const at = Date.parse(r.at)
    if (!Number.isFinite(at)) { out.unmatched++; continue }
    let ev = null
    let route = ''
    // 1) 精确时间
    const hit = byAt.get(String(r.at || ''))
    if (hit && hit.size === 1) { ev = [...hit][0]; route = 'exact' }
    if (!ev) {
      // 2) 唯一时间窗
      const inside = win.filter((e) => e.a <= at && at <= e.b)
      if (inside.length === 1) { ev = inside[0].id; route = 'window' }
      // 多件重叠：先别放弃，下面还有同会话这条路；都没有才算模糊
    }
    if (!ev && r.conversation_id) {
      // 3) 同会话最近碎片（≤30 秒）
      const conv = String(r.conversation_id)
      const list = bySession.get(conv) || bySession.get(conv.replace(/^dsh:/, ''))
      if (list && list.length) {
        let best = null
        let diff = Infinity
        for (const f of list) { const d = Math.abs(f.at - at); if (d < diff) { diff = d; best = f } }
        if (best && diff <= 30000) { ev = best.ev; route = 'session' }
      }
    }
    if (!ev) {
      const inside = win.filter((e) => e.a <= at && at <= e.b)
      if (inside.length > 1) out.ambiguous++
      else out.unmatched++
      continue
    }
    if (!dryRun) upd.run(ev, r.id, '')
    out.updated++
    out[route]++
  }
  return out
}
