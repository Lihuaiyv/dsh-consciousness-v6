// 旧事实严格筛（当前体系的口径）：不合格就封口。
// 规则（任一命中即不合格）：
//   R1 问句（？/?/吗/呢/么/嘛 结尾）
//   R2 去空白 < 8 字
//   R3 以「用户不是 / 用户以前是 / 用户没有是」开头（问句半句）
//   R4 没有任何出处（memory_provenance 与 memory_support 都没有）——当前体系要求每条能回原话
// 用法：
//   node scripts/strict-fact-sweep.mjs                 # 只读清单
//   node scripts/strict-fact-sweep.mjs --apply --yes --backup <备份>
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'
import { invalidateMemory } from '../src/modules/timeline.js'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const yes = args.includes('--yes')
const arg = (k) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : '' }
const backup = arg('backup')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const db = new DatabaseSync(dbPath())
const rows = db.prepare(`
  SELECT m.id, m.agent_id, m.text, m.source, m.created_at,
         EXISTS(SELECT 1 FROM memory_provenance p WHERE p.memory_id=m.id) has_prov,
         EXISTS(SELECT 1 FROM memory_support s WHERE s.memory_id=m.id) has_support
    FROM memory_items m
   WHERE m.type='fact' AND m.invalid_at IS NULL`).all()

const reasonsOf = (r) => {
  const s = String(r.text || '').replace(/\s+/g, '')
  const out = []
  if (/[？?吗呢么嘛]$/.test(s)) out.push('question')
  if (s.length < 8) out.push('short')
  if (/^用户(不是|以前是|没有是)/.test(s)) out.push('manual-half')
  if (!r.has_prov && !r.has_support) out.push('no-source')
  return out
}
const bad = rows.map((r) => ({ r, reasons: reasonsOf(r) })).filter((x) => x.reasons.length)
const byReason = {}
for (const x of bad) for (const k of x.reasons) byReason[k] = (byReason[k] || 0) + 1

const out = { totalActive: rows.length, bad: bad.length, keep: rows.length - bad.length, byReason }
if (!apply) {
  const file = path.join(root, 'scratch', 'w7', 'strict-sweep-preview.md')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '# 旧事实严格筛（预览）\n\n' + bad.map((x, i) => `${i + 1}. [${x.reasons.join(',')}] ${x.r.text}`).join('\n') + '\n', 'utf8')
  console.log(JSON.stringify({ ...out, preview: file, sample: bad.slice(0, 10).map((x) => ({ reasons: x.reasons, text: x.r.text })) }, null, 2))
  process.exit(0)
}
if (!yes) { console.log('拒绝：--apply 必须带 --yes'); process.exit(1) }
if (!backup || !fs.existsSync(backup)) { console.log(JSON.stringify({ refuse: 'backup', backup, exists: fs.existsSync(backup), args })); process.exit(1) }

let done = 0
for (const x of bad) {
  try {
    const r = invalidateMemory(db, x.r.agent_id, x.r.id, { reason: 'quarantine', actor: 'backfill' })
    if (Number(r && r.changes)) done++
  } catch { /* 单条失败不连累 */ }
}
const left = db.prepare("SELECT COUNT(1) n FROM memory_items WHERE type='fact' AND invalid_at IS NULL").get().n
console.log(JSON.stringify({ ...out, quarantined: done, activeLeft: left }, null, 2))
