#!/usr/bin/env node
/**
 * 表盘点（只读）：全库表 × 行数 × 谁登记了写/读 × 分类。
 *
 * 用法：node scripts/check-table-inventory.mjs [--json] [--min-rows 1]
 * 分类：writer（有人登记写）/ reader-only（只许读）/ no-owner（没人登记）/ empty（0 行）
 * 只读：不写库、不改 flags。
 */
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'
import { OWNERSHIP, WRITES, SHARED } from '../src/ports/ownership.js'

const args = process.argv.slice(2)
const asJson = args.includes('--json')
const summary = args.includes('--summary')
const minRows = Number((args[args.indexOf('--min-rows') + 1] || 0)) || 0

const db = new DatabaseSync(dbPath(), { readOnly: true })
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all().map((r) => String(r.name))

const writers = {}
const readers = {}
for (const [domain, spec] of Object.entries(OWNERSHIP)) {
  const w = WRITES[domain]
  for (const t of spec.tables || []) {
    if (Array.isArray(w) && w.includes(t)) (writers[t] = writers[t] || []).push(domain)
    else (readers[t] = readers[t] || []).push(domain)
  }
}
for (const t of SHARED) (writers[t] = writers[t] || []).push('shared')

const rows = []
for (const t of tables) {
  let n = null
  try { n = Number(db.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n) } catch { n = null }
  const wr = writers[t] || []
  const rd = readers[t] || []
  const isFtsShadow = /^(fact|memory|raw)_fts_(config|content|data|docsize|idx)$/.test(t)
  const kind = isFtsShadow ? 'fts-shadow' : (n === 0 ? 'empty' : (wr.length ? 'writer' : (rd.length ? 'reader-only' : 'no-owner')))
  rows.push({ table: t, rows: n, kind, writers: wr, readers: rd })
}
const filtered = rows.filter((r) => (r.rows ?? 0) >= minRows)
const byKind = filtered.reduce((m, r) => { (m[r.kind] = m[r.kind] || []).push(r.table); return m }, {})

const out = { totalTables: tables.length, byKind, tables: filtered }
if (asJson) console.log(JSON.stringify(out, null, 2))
else if (summary) {
  console.log(`全库 ${tables.length} 张表`)
  for (const k of ['writer', 'reader-only', 'no-owner', 'empty', 'fts-shadow']) {
    const rowsOfKind = filtered.filter((x) => x.kind === k)
    console.log(`${k}: ${rowsOfKind.length}`)
    console.log('  ' + rowsOfKind.map((r) => `${r.table}(${r.rows})`).join(' '))
  }
} else {
  console.log(`全库 ${tables.length} 张表`)
  for (const k of ['writer', 'reader-only', 'no-owner', 'empty']) {
    const list = byKind[k] || []
    console.log(`\n[${k}] ${list.length} 张`)
    for (const r of filtered.filter((x) => x.kind === k)) {
      console.log(`  ${r.table}  rows=${r.rows}  writers=${r.writers.join(',') || '-'}  readers=${r.readers.join(',') || '-'}`)
    }
  }
}
