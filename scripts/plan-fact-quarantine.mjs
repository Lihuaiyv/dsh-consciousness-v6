#!/usr/bin/env node
/**
 * 旧事实垃圾封口 · 清单（P5 第 3 条；只读，不写库）
 *
 * 规则（地基 §5 的清理线，先出清单再人工复核 ≥18/20 才许封口）：
 *   R1 正文去空白 < 6 字
 *   R2 以 { 或 [ 开头（空对象 / 半截 JSON）
 *   R3 问句结尾（？/?/吗/呢/么）且没主语（不以「我/主人/对方/小汐」开头）
 *   R4 source='manual' 且以「用户不是 / 用户以前是 / 用户没有是」开头（问句半句，88% 转述那批）
 *
 * 用法：
 *   node scripts/plan-fact-quarantine.mjs            # 汇总
 *   node scripts/plan-fact-quarantine.mjs --json     # 机器可读
 *   node scripts/plan-fact-quarantine.mjs --sample 20
 * 只读：不 UPDATE、不 DELETE、不碰 flags。
 */
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'

const args = process.argv.slice(2)
const asJson = args.includes('--json')
const sampleN = Number((args[args.indexOf('--sample') + 1] || 0)) || 0

const db = new DatabaseSync(dbPath(), { readOnly: true })
const rows = db.prepare(`SELECT id, text, source, created_at, invalid_at FROM memory_items WHERE type='fact'`).all()

const rules = []
for (const r of rows) {
  const t = String(r.text || '')
  const s = t.replace(/\s+/g, '')
  const hits = []
  if (s.length < 6) hits.push('short')
  if (/^[{[]/.test(s)) hits.push('json')
  if (/[？?吗呢么]$/.test(s) && !/^(我|主人|对方|小汐)/.test(s)) hits.push('question-nosubject')
  if (String(r.source) === 'manual' && /^用户(不是|以前是|没有是)/.test(s)) hits.push('manual-half')
  if (hits.length) rules.push({ id: r.id, source: r.source, created_at: r.created_at, text: t.slice(0, 40), rules: hits })
}

const byRule = {}
for (const x of rules) for (const k of x.rules) byRule[k] = (byRule[k] || 0) + 1

const out = {
  total: rows.length,
  candidates: rules.length,
  ratio: rows.length ? +(rules.length / rows.length).toFixed(3) : 0,
  byRule,
  sample: sampleN ? rules.slice(0, sampleN) : undefined,
}
if (sampleN && !asJson) out.sample = rules.slice(0, sampleN)

if (asJson) console.log(JSON.stringify(out, null, 2))
else {
  console.log(`旧事实 ${out.total} 条；命中清理规则 ${out.candidates} 条（${(out.ratio * 100).toFixed(1)}%）`)
  for (const [k, v] of Object.entries(byRule)) console.log(`  ${k}: ${v}`)
  for (const x of (out.sample || [])) console.log(`  - [${x.rules.join(',')}] ${x.text}`)
  console.log('只读清单；封口要人工抽 20 条 ≥18 判对后再执行（invalid_at + INVALIDATE quarantine）。')
}
