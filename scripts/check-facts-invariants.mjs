// 事实库不变量体检（只读）：开关、空表、升格未接电、封口计数。
// 用法：node scripts/check-facts-invariants.mjs [--json]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const asJson = process.argv.includes('--json')
const db = new DatabaseSync(dbPath(), { readOnly: true })

const param = (k) => {
  const r = db.prepare('SELECT value FROM agent_params WHERE key=? ORDER BY updated_at DESC LIMIT 1').get(k)
  return r ? String(r.value).replace(/"/g, '') : null
}
const count = (t, w = '') => { try { return db.prepare(`SELECT COUNT(1) n FROM ${t} ${w}`).get().n } catch { return null } }

const factsCode = fs.readFileSync(path.join(root, 'src/modules/nightly.js'), 'utf8')
const checks = [
  { name: 'shadow on', ok: param('memory.facts.candidate.shadow') === 'on', got: param('memory.facts.candidate.shadow') },
  { name: 'facts.v2 off', ok: param('memory.facts.v2') !== 'on', got: param('memory.facts.v2') },
  { name: 'judge off', ok: param('memory.judge.enable') !== 'on', got: param('memory.judge.enable') },
  { name: 'fact_struct empty', ok: count('fact_struct') === 0, got: count('fact_struct') },
  { name: 'memory_support empty', ok: count('memory_support') === 0, got: count('memory_support') },
  { name: 'no promoteShadow in nightly', ok: !/promoteShadow/.test(factsCode), got: /promoteShadow/.test(factsCode) },
]
const days = db.prepare("SELECT key FROM flags WHERE key LIKE 'memory.fact.candidates.shadow.%'").all()
  .map((r) => String(r.key)).filter((k) => !k.endsWith('.doneAt')).length
const out = {
  checks,
  shadowDays: days,
  factActive: count('memory_items', "WHERE type='fact' AND invalid_at IS NULL"),
  factInvalid: count('memory_items', "WHERE type='fact' AND invalid_at IS NOT NULL"),
  quarantineRows: count('memory_timeline', "WHERE op='INVALIDATE' AND reason='quarantine'"),
}
out.ok = checks.every((c) => c.ok)
if (asJson) console.log(JSON.stringify(out, null, 2))
else {
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name} (${JSON.stringify(c.got)})`)
  console.log(`shadowDays=${days} fact active=${out.factActive} invalid=${out.factInvalid} quarantine=${out.quarantineRows}`)
  console.log(out.ok ? 'ALL INVARIANTS OK' : 'INVARIANT FAILED')
}
process.exit(out.ok ? 0 : 1)
