/**
 * 把 affair_rows 指回当天的事件（2026-12-08 复查新增）。
 *
 * 为什么单独一步：事行（affair_rows）是「这一轮」实时写的，而件（events_v2）是夜里切事才切出来的——
 * 写事行的那一刻，当天的件还不存在，所以不能在写事行时查件（原来那段用 now 去比件的时间窗，
 * 件都在过去，永远查不中，event_id 恒 NULL）。
 * 正确时序：切事成功之后，按事行的 at 落在哪一杆件的时间窗里补写 event_id；
 * 只填 NULL 行，可重复跑（幂等）。贴不上就留空，不猜。
 */
export function linkAffairEvents(db, aid, day) {
  try {
    const rows = db.prepare(`SELECT id, at FROM affair_rows
      WHERE agent_id=? AND day=? AND (event_id IS NULL OR event_id='')`).all(aid, day)
    if (!rows.length) return 0
    const evs = db.prepare('SELECT id, start_at, end_at FROM events_v2 WHERE agent_id=? AND day=?').all(aid, day)
    if (!evs.length) return 0
    const upd = db.prepare('UPDATE affair_rows SET event_id=? WHERE id=?')
    let n = 0
    for (const r of rows) {
      const t = Date.parse(r.at)
      if (!Number.isFinite(t)) continue
      const hit = evs.find((e) => {
        const a = Date.parse(e.start_at)
        const b = Date.parse(e.end_at)
        return Number.isFinite(a) && Number.isFinite(b) && a <= t && t <= b
      })
      if (hit) { upd.run(hit.id, r.id); n++ }
    }
    return n
  } catch { return 0 }
}
