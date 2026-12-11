#!/usr/bin/env node
/**
 * 库新鲜度探针（P5 · 读口「最新事实年龄 > N 天报警」）
 *
 * 用法：node scripts/check-fact-freshness.mjs [--max-days 7] [--json]
 * 只读：读 memory_items 里 type='fact' 的最新 created_at，算出年龄；超线退出码 2。
 */
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'

const args = process.argv.slice(2)
const arg = (k, d) => {
  const i = args.indexOf('--' + k)
  return i >= 0 && args[i + 1] ? args[i + 1] : d
}
const maxDays = Number(arg('max-days', 7)) || 7
const asJson = args.includes('--json')

const db = new DatabaseSync(dbPath(), { readOnly: true })
const last = db.prepare(`SELECT MAX(created_at) t FROM memory_items WHERE type='fact'`).get()
const latest = last && last.t ? String(last.t) : null
const ageDays = latest ? (Date.now() - Date.parse(latest)) / 86400000 : null
const stale = ageDays === null ? true : ageDays > maxDays
const out = {
  latest,
  ageDays: ageDays === null ? null : +ageDays.toFixed(1),
  maxDays,
  stale,
  verdict: stale ? 'STALE(>max)' : 'fresh',
}
if (asJson) console.log(JSON.stringify(out, null, 2))
else {
  console.log(`最新事实：${latest || '（一条都没有）'}`)
  console.log(`年龄：${out.ageDays === null ? '—' : out.ageDays + ' 天'}；线 ${maxDays} 天；${out.verdict}`)
}
process.exit(stale ? 2 : 0)
