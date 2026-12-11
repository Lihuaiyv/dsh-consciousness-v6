#!/usr/bin/env node
/**
 * W7-4 只读体检：事实候选影子（不写库、不改 flags）
 *
 * 用法：node scripts/check-fact-candidates.mjs [--day 2026-12-10] [--json]
 * 读：runtime/consciousness/app.db（只读）+ flags 里的影子快照
 * 出：候选数 / rejected 分布 / 稳定率（有 .doneAt 时）/ 覆盖到的碎片数
 */
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'

const args = process.argv.slice(2)
const arg = (k, d) => {
  const i = args.indexOf('--' + k)
  return i >= 0 && args[i + 1] ? args[i + 1] : d
}
const onlyDay = arg('day', '')
const asJson = args.includes('--json')

const db = new DatabaseSync(dbPath(), { readOnly: true })
const rows = db.prepare(`SELECT key, value FROM flags WHERE key LIKE 'memory.fact.candidates.shadow.%'`)
  .all()
  .map((r) => ({ key: String(r.key), day: (String(r.key).match(/(\d{4}-\d{2}-\d{2})/) || [])[1], value: r.value }))
  .filter((r) => r.day && !String(r.key).endsWith('.doneAt'))
  .filter((r) => !onlyDay || r.day === onlyDay)

const out = { days: [], totals: { days: 0, candidates: 0, rejected: 0, byReason: {}, stable: 0, unstable: 0 } }
for (const r of rows) {
  let snap = null
  try { snap = JSON.parse(String(r.value)) } catch { snap = null }
  if (!snap) continue
  const cands = Array.isArray(snap.candidates) ? snap.candidates : []
  const rej = Array.isArray(snap.rejected) ? snap.rejected : []
  const byReason = {}
  for (const x of rej) byReason[x.reason || 'unknown'] = (byReason[x.reason || 'unknown'] || 0) + 1
  const votes = cands.map((c) => Number(c.votes) || 1)
  const stable = votes.filter((v) => v >= 2).length
  const day = {
    day: r.day, candidates: cands.length, rejected: rej.length, byReason,
    stable, unstable: cands.length - stable,
    stableRate: cands.length ? +(stable / cands.length).toFixed(3) : null,
    stats: snap.stats || null,
  }
  out.days.push(day)
  out.totals.days++
  out.totals.candidates += day.candidates
  out.totals.rejected += day.rejected
  out.totals.stable += stable
  out.totals.unstable += day.unstable
  for (const [k, v] of Object.entries(byReason)) out.totals.byReason[k] = (out.totals.byReason[k] || 0) + v
}
out.totals.stableRate = out.totals.candidates ? +(out.totals.stable / out.totals.candidates).toFixed(3) : null
out.ok = true

if (asJson) console.log(JSON.stringify(out, null, 2))
else {
  console.log(`fact-candidates: ${out.totals.days} 天 / ${out.totals.candidates} 条候选 / rejected ${out.totals.rejected}`)
  for (const d of out.days) console.log(`  ${d.day}: cand=${d.candidates} stable=${d.stable} reject=${d.rejected} ${JSON.stringify(d.byReason)}`)
  console.log(`  stableRate=${out.totals.stableRate}`)
}
