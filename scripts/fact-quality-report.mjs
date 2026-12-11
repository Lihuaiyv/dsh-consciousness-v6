// 只读：列 live 事实的「像事实」分与分项解释（按 quality 倒序）。
// 用法：node scripts/fact-quality-report.mjs [--aid=agt_xxx] [--json]
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (k, d) => { const p = process.argv.find((x) => x.startsWith('--' + k + '=')); return p ? p.split('=').slice(1).join('=') : d }
const onlyAid = String(arg('aid', '') || '')
const asJson = process.argv.includes('--json')
const dbFile = path.resolve(root, arg('db', '') || dbPath())

const db = new DatabaseSync(dbFile, { readOnly: true })
const rows = db.prepare(`SELECT fs.memory_id, fs.subject, fs.predicate, fs.kind, fs.value, fs.channel,
       fs.quality, fs.quality_features, mi.hits, mi.created_at
  FROM fact_struct fs JOIN memory_items mi ON mi.id = fs.memory_id
 WHERE mi.type='fact' AND mi.status='active' AND mi.invalid_at IS NULL
   AND (fs.expired_at IS NULL OR fs.expired_at='')
   AND (fs.valid_to IS NULL OR fs.valid_to='' OR fs.valid_to >= date('now','localtime'))
   ${onlyAid ? 'AND mi.agent_id=?' : ''}
 ORDER BY fs.quality DESC, mi.created_at DESC`).all(...(onlyAid ? [onlyAid] : []))

const items = rows.map((r) => {
  let f = {}
  try { f = JSON.parse(String(r.quality_features || '{}')) || {} } catch { f = {} }
  return { id: r.memory_id, value: r.value, subject: r.subject, predicate: r.predicate, kind: r.kind, channel: r.channel, quality: Number(r.quality) || 0, hits: r.hits, features: f }
})
const out = {
  total: items.length,
  above05: items.filter((x) => x.quality >= 0.5).length,
  above07: items.filter((x) => x.quality >= 0.7).length,
  items,
}
if (asJson) console.log(JSON.stringify(out, null, 2))
else if (!items.length) console.log('（还没有 live 事实）')
else {
  console.log(`live 事实 ${out.total} 条 · ≥0.5 ${out.above05} · ≥0.7 ${out.above07}\n`)
  for (const it of items) {
    const f = it.features
    console.log(`[${it.quality.toFixed(3)}] ${it.value}  (${it.kind}/${it.predicate} · ${it.subject} · ${it.channel || '-'} · 碎片${f.fragments || 0}/轮${f.turns || 0}${f.sameKey ? ' · 同键' + f.sameKey.role : ''})`)
  }
}
process.exit(0)
