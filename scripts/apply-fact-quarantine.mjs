#!/usr/bin/env node
/**
 * 旧事实垃圾封口 · 执行（P5 第 3 条）
 *
 * 规矩：先清单、人工抽 20 条 ≥18 判对，才许执行；执行前先备份真库。
 * 默认 dry-run（只打印）；--apply 才写：invalid_at + timing 的 INVALIDATE(reason=quarantine)，不删行。
 *
 * 用法：
 *   node scripts/apply-fact-quarantine.mjs                  # dry-run
 *   node scripts/apply-fact-quarantine.mjs --sample 20      # 出 20 条样本（给人看）
 *   node scripts/apply-fact-quarantine.mjs --apply --yes --backup scratch/backup/app-2026-12-10.db
 */
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'
import { invalidateMemory } from '../src/modules/timeline.js'

const args = process.argv.slice(2)
const arg = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const apply = args.includes('--apply')
const yes = args.includes('--yes')
const sampleN = Number(arg('sample', 0)) || 0
const backup = arg('backup', '')

const db = new DatabaseSync(dbPath())
const rows = db.prepare(`SELECT id, agent_id, text, source, created_at FROM memory_items WHERE type='fact'`).all()
const rules = (r) => {
  const s = String(r.text || '').replace(/\s+/g, '')
  const hits = []
  if (s.length < 6) hits.push('short')
  if (/^[{[]/.test(s)) hits.push('json')
  if (/[？?吗呢么]$/.test(s) && !/^(我|主人|对方|小汐)/.test(s)) hits.push('question-nosubject')
  if (String(r.source) === 'manual' && /^用户(不是|以前是|没有是)/.test(s)) hits.push('manual-half')
  return hits
}
const hits = rows.map((r) => ({ r, hits: rules(r) })).filter((x) => x.hits.length)

if (sampleN) {
  console.log(`样本 ${Math.min(sampleN, hits.length)} 条（每条：规则 / 正文 / 来源 / 时间）`)
  for (const [i, x] of hits.slice(0, sampleN).entries()) {
    console.log(`\n${i + 1}. [${x.hits.join(',')}] ${String(x.r.text).slice(0, 60)}`)
    console.log(`    source=${x.r.source} created=${x.r.created_at} id=${x.r.id}`)
  }
  console.log(`\n命中合计 ${hits.length} 条；人工判对 ≥18/20 才执行。`)
  process.exit(0)
}

if (!apply) {
  console.log(`dry-run：命中 ${hits.length}/${rows.length} 条，不动库。`)
  console.log('要执行：先备份 → 人工抽样 → --apply --yes --backup <备份路径>')
  process.exit(0)
}

if (!yes) { console.log('拒绝：--apply 必须同时给 --yes'); process.exit(1) }
if (!backup || !fs.existsSync(backup)) {
  console.log('拒绝：先备份真库，再传 --backup <存在的备份文件>。例：Copy-Item runtime/consciousness/app.db scratch/backup/app-2026-12-10.db')
  process.exit(1)
}

let done = 0
for (const x of hits) {
  try {
    const r = invalidateMemory(db, x.r.agent_id, x.r.id, { reason: 'quarantine', actor: 'backfill' })
    if (Number(r && r.changes)) done++
  } catch { /* 单条失败不连累 */ }
}
console.log(`封口 ${done} 条（invalid_at + INVALIDATE quarantine，不删行）`)
