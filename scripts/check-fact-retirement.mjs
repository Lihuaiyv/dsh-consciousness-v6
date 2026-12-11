#!/usr/bin/env node
/**
 * 退役准备体检（W8：extract_queue / qqBatchExtract）
 *
 * 只读：报「表里还有多少行、最后一次写、代码里还有几个读点、开关在哪」，
 * 用来决定能不能退役，不执行退役。
 *
 * 用法：node scripts/check-fact-retirement.mjs [--json]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'

const args = process.argv.slice(2)
const asJson = args.includes('--json')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const db = new DatabaseSync(dbPath(), { readOnly: true })

const q = (sql, ...a) => { try { return db.prepare(sql).all(...a) } catch { return [] } }
const one = (sql, ...a) => { try { return db.prepare(sql).get(...a) } catch { return null } }

const eq = q(`SELECT state, COUNT(*) n, MAX(updated_at) last FROM extract_queue GROUP BY state`)
const rel = q(`SELECT state, COUNT(*) n FROM rel_extract_queue GROUP BY state`)
const flags = q(`SELECT key,value FROM flags WHERE key LIKE 'memory.extract%' OR key LIKE 'memory.legacy.fact%'`)

// 代码读点：扫 src 里出现这俩名字的文件
const hits = []
const walk = (dir) => {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name)
    if (f.isDirectory()) { if (f.name !== 'node_modules') walk(p); continue }
    if (!/\.(js|mjs)$/.test(f.name)) continue
    const s = fs.readFileSync(p, 'utf8')
    const n1 = (s.match(/extract_queue/g) || []).length
    const n2 = (s.match(/qqBatchExtract/g) || []).length
    if (n1 || n2) hits.push({ file: path.relative(root, p), extract_queue: n1, qqBatchExtract: n2 })
  }
}
walk(path.join(root, 'src'))

const out = {
  extract_queue: eq,
  rel_extract_queue: rel,
  switches: flags,
  code_readers: hits.sort((a, b) => (b.extract_queue + b.qqBatchExtract) - (a.extract_queue + a.qqBatchExtract)),
  verdict: (eq.every((r) => r.state === 'done') && rel.every((r) => r.state === 'done' || r.state === 'failed'))
    ? '队列已静止，可进入退役（先把读点换掉）' : '队列还有非 done 行，先别退役',
}
if (asJson) console.log(JSON.stringify(out, null, 2))
else {
  console.log(`extract_queue: ${JSON.stringify(out.extract_queue)}`)
  console.log(`rel_extract_queue: ${JSON.stringify(out.rel_extract_queue)}`)
  console.log(`开关: ${JSON.stringify(out.switches)}`)
  console.log(`代码读点（前 8）：`)
  for (const h of out.code_readers.slice(0, 8)) console.log(`  ${h.file}  extract_queue=${h.extract_queue} qqBatchExtract=${h.qqBatchExtract}`)
  console.log(out.verdict)
}
