/**
 * 把 feel 按时间窗贴到当天的件上（2026-12-08 复查新增）。
 *
 * 为什么单独一步：切事不产 feel，之前 workers 里是把「当天按时间排的 feel 列表」按下标
 * 一对一贴到「按会话分组出的件列表」上——多会话并行的那天，两个数组顺序不同，feel 会贴到
 * 另一个会话的件上，而且每次重切可能换一次。
 * 现在：写件时不给 feel，切事成功后按件的 [start_at, end_at]（±30 分钟）找时间落在里面的 feel；
 * 只填 feel_id 为空的件，不覆盖已经有的；贴不上就留空，不猜。
 */
export function linkFeelEvents(db, aid, day) {
  try {
    const d = String(day || '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return 0
    const start = new Date(d + 'T00:00:00')
    if (!Number.isFinite(start.getTime())) return 0
    const from = start.toISOString()
    const to = new Date(start.getTime() + 86400000).toISOString()
    const evs = db.prepare(`SELECT id, start_at, end_at FROM events_v2
      WHERE agent_id=? AND day=? AND (feel_id IS NULL OR feel_id='')`).all(aid, d)
    if (!evs.length) return 0
    const feels = db.prepare('SELECT id, at FROM affect_feel WHERE agent_id=? AND at>=? AND at<? ORDER BY at')
      .all(aid, from, to)
    if (!feels.length) return 0
    const slack = 30 * 60e3
    const upd = db.prepare('UPDATE events_v2 SET feel_id=? WHERE id=? AND (feel_id IS NULL OR feel_id=\'\')')
    let n = 0
    for (const e of evs) {
      const a = Date.parse(e.start_at)
      const b = Date.parse(e.end_at)
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue
      const hit = feels.find((f) => {
        const t = Date.parse(f.at)
        return Number.isFinite(t) && t >= a - slack && t <= b + slack
      })
      if (hit) n += Number(upd.run(hit.id, e.id).changes) || 0
    }
    return n
  } catch { return 0 }
}
