/**
 * INV10：扫描 tracked 模块的 SQL，表必须落在归属白名单内；写还要落在 `writes` 里。
 * 读写拆分是逐个域补的：填了 writes 的域，写别的表就被拒；没填的仍按老样子放行。
 * 用法：node scripts/check-ownership.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { OWNERSHIP, SHARED, WRITE_SPLIT, WRITES, MAINTENANCE, isTableAllowed } from '../src/ports/ownership.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const src = path.join(__dirname, '..', 'src')

// 写：INSERT / REPLACE / UPDATE / DELETE / 改表结构；读：FROM / JOIN
// 2026-12-02：建表写的是 `CREATE TABLE IF NOT EXISTS ${INTENT_TABLE}`——表名在模板变量里，
// 正则抓不到字面量，就会退回去把 IF 当成表名。现在把 `${VAR}` 也当一个 token 抓出来再跳过。
const WRITE_RE = /\b(?:INSERT(?:\s+OR\s+(?:REPLACE|IGNORE))?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE)\s+(?:IF\s+NOT\s+EXISTS\s+)?(\$\{[^}]+\}|[a-zA-Z_][a-zA-Z0-9_]*)/gi
const READ_RE = /\b(?:FROM|JOIN)\s+(\$\{[^}]+\}|[a-zA-Z_][a-zA-Z0-9_]*)/gi
const SKIP = new Set(['select', 'set', 'values', 'where', 'and', 'or', 'on', 'as', 'left', 'right', 'inner', 'outer', 'cross', 'if', 'not', 'exists'])

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name)
    const st = fs.statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (name.endsWith('.js')) out.push(p)
  }
  return out
}

const tracked = new Set()
for (const spec of Object.values(OWNERSHIP)) {
  if (spec.tables.includes('*')) continue
  for (const f of spec.files) tracked.add(f.replace(/\\/g, '/'))
}

const violations = []
const files = walk(src).filter((p) => {
  const rel = path.relative(src, p).replace(/\\/g, '/')
  return tracked.has(rel)
})

for (const file of files) {
  const rel = path.relative(src, file).replace(/\\/g, '/')
  const text = fs.readFileSync(file, 'utf8')
  const writes = new Set()
  const reads = new Set()
  for (const m of text.matchAll(WRITE_RE)) {
    if (String(m[1]).startsWith('${')) continue // 模板变量，静态扫不出表名
    const t = m[1].toLowerCase()
    if (!SKIP.has(t)) writes.add(t)
  }
  for (const m of text.matchAll(READ_RE)) {
    if (String(m[1]).startsWith('${')) continue // 模板变量，静态扫不出表名
    const t = m[1].toLowerCase()
    if (!SKIP.has(t)) reads.add(t)
  }
  for (const t of writes) {
    const r = isTableAllowed(rel, t, 'write')
    if (!r.ok) {
      violations.push({
        file: rel, table: t, op: 'write', module: r.module,
        reason: r.reason || 'not_allowed', allowed: r.allowed,
      })
    }
  }
  for (const t of reads) {
    const r = isTableAllowed(rel, t, 'read')
    if (!r.ok) {
      violations.push({
        file: rel, table: t, op: 'read', module: r.module,
        reason: r.reason || 'not_allowed', allowed: r.allowed,
      })
    }
  }
}

// 声明自检：writes 必须在 tables 里；同一张表最多一个域声明写（SHARED 除外）
const declared = []
let declaredDomains = 0
for (const [mod, spec] of Object.entries(OWNERSHIP)) {
  const writes = Object.prototype.hasOwnProperty.call(WRITES, mod) ? WRITES[mod] : null
  if (!writes) continue
  declaredDomains++
  for (const t of writes) {
    if (!spec.tables.includes(t)) {
      violations.push({ module: mod, table: t, op: 'declare', reason: 'writes_not_in_tables' })
    }
    if (SHARED.includes(t)) continue
    declared.push([t, mod])
  }
}
const byTable = new Map()
for (const [t, mod] of declared) {
  if (!byTable.has(t)) byTable.set(t, [])
  byTable.get(t).push(mod)
}
for (const [t, mods] of byTable) {
  const uniq = [...new Set(mods)]
  if (uniq.length > 1) {
    const business = uniq.filter((m) => !MAINTENANCE.includes(m))
    // 搬库域可以帮忙写，但业务写手最多一个；或者整张表在分写白名单里。
    if (business.length === 0 || business.length === 1) continue
    const split = WRITE_SPLIT[t]
    if (split && business.every((m) => split.includes(m))) continue
    violations.push({ table: t, op: 'declare', reason: 'multi_writer', modules: uniq })
  }
}

if (violations.length) {
  console.error('INV10 表白名单失败：')
  for (const v of violations) {
    if (v.file) {
      console.error(`  ${v.file} → ${v.table}（${v.op}，module=${v.module}，${v.reason}）`)
    } else if (v.reason === 'multi_writer') {
      console.error(`  ${v.table} 被多个域声明写：${v.modules.join(', ')}`)
    } else {
      console.error(`  ${v.module || '?'} → ${v.table}（${v.reason}）`)
    }
  }
  process.exit(1)
}

// 没进归属名单、又在写业务表的文件。schema 是建表的地方，不算业务写手。
// 欠账只许变短：新文件写了业务表却不登记，这里会红。
const SCHEMA_FILES = new Set(['db.js', 'schema_recovered.js'])
const WRITER_DEBT = new Set()
const untracked = []
for (const file of walk(src)) {
  const rel = path.relative(src, file).replace(/\\/g, '/')
  if (tracked.has(rel) || SCHEMA_FILES.has(rel) || WRITER_DEBT.has(rel)) continue
  const text = fs.readFileSync(file, 'utf8')
  const business = new Set()
  for (const m of text.matchAll(WRITE_RE)) {
    if (String(m[1]).startsWith('${')) continue
    const t = m[1].toLowerCase()
    if (SKIP.has(t) || SHARED.includes(t)) continue
    business.add(t)
  }
  if (business.size) untracked.push(rel + ' → ' + [...business].join(','))
}
if (untracked.length) {
  console.error('有文件在写业务表，却不在归属名单里（欠账名单也不含它）：')
  for (const line of untracked) console.error('  ' + line)
  process.exit(1)
}

const pending = Object.keys(OWNERSHIP).length - declaredDomains
console.log(`ownership ok — ${files.length} files；已分读写 ${declaredDomains} 个域，其余 ${pending} 个域还按老样子；shared=[${SHARED.join(',')}]`)
console.log(WRITER_DEBT.size
  ? '写手欠账 ' + WRITER_DEBT.size + ' 个文件（不许再增加）：' + [...WRITER_DEBT].join('、')
  : '写手欠账 0')
