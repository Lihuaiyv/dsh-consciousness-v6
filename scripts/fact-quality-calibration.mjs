// 事实「像事实」分对分（只读 / 本地文件）：
//   导出待标注：node scripts/fact-quality-calibration.mjs --export=scratch/fact-quality/labels.json [--db=...]
//   对分：      node scripts/fact-quality-calibration.mjs --file=scratch/fact-quality/labels.json
// labels.json：[{ label:"usable"|"not"|"", id, value, quality, features:{...} }]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { scoreFact, factFeatures } from '../src/modules/fact_score.js'
import { dbPath } from '../src/paths.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (k, d) => { const p = process.argv.find((x) => x.startsWith('--' + k + '=')); return p ? p.split('=').slice(1).join('=') : d }
const dbFile = path.resolve(root, arg('db', '') || dbPath())
const raw = (p) => path.resolve(root, p)

const exportTo = arg('export', '')
if (exportTo) {
  const db = new DatabaseSync(dbFile, { readOnly: true })
  const rows = db.prepare(`SELECT fs.memory_id, fs.subject, fs.predicate, fs.kind, fs.value, fs.channel,
         fs.quality, fs.quality_features, mi.hits, mi.created_at
    FROM fact_struct fs JOIN memory_items mi ON mi.id = fs.memory_id
   WHERE mi.type='fact' AND mi.status='active' AND mi.invalid_at IS NULL
     AND (fs.expired_at IS NULL OR fs.expired_at='')
     AND (fs.valid_to IS NULL OR fs.valid_to='' OR fs.valid_to >= date('now','localtime'))
   ORDER BY fs.quality DESC, mi.created_at DESC`).all()
  const items = rows.map((r) => {
    // 从库里现算特征（带 valid_from/today/碎片/轮次），保证和夜里的分同一口径。
    const feats = factFeatures(db, r.memory_id)
    return {
      label: '',
      id: r.memory_id,
      value: r.value,
      quality: Number(r.quality) || 0,
      features: {
        channel: feats.channel, fragments: feats.fragments, subject: feats.subject, value: feats.value,
        valid_from: feats.valid_from, today: feats.today, hits: feats.hits, expired: feats.expired, future: feats.future,
      },
    }
  })
  const out = raw(exportTo)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify(items, null, 2), 'utf8')
  console.log(JSON.stringify({ file: out, exported: items.length, note: 'label 填 usable / not 后跑 --file=同一份' }))
  process.exit(0)
}

const file = raw(arg('file', 'scratch/fact-quality/labels.json'))
if (!fs.existsSync(file)) {
  console.error('没有标注文件：' + file + '\n先用 --export 导出，再填 label=usable/not。')
  process.exit(2)
}
const items = JSON.parse(fs.readFileSync(file, 'utf8'))
if (!Array.isArray(items) || !items.length) { console.error('标注文件要是非空数组'); process.exit(2) }
const labeled = items.filter((it) => it.label === 'usable' || it.label === 'not')
if (!labeled.length) { console.error('还没有标好的样本：label 填 usable / not'); process.exit(2) }
const scored = labeled.map((it) => ({ label: String(it.label), score: scoreFact(it.features || {}).score }))
const usable = scored.filter((x) => x.label === 'usable')
const not = scored.filter((x) => x.label !== 'usable')
const mean = (a) => a.length ? +(a.reduce((s, x) => s + x.score, 0) / a.length).toFixed(3) : null
const hit = scored.filter((x) => (x.label === 'usable') === (x.score >= 0.5)).length
const by = (t) => scored.filter((x) => (x.score >= t) === (x.label === 'usable')).length
console.log(JSON.stringify({
  file, n: scored.length, usable: usable.length, not: not.length,
  meanUsable: mean(usable), meanNot: mean(not),
  accuracyAt05: +(hit / scored.length).toFixed(3),
  accuracyAt06: +(by(0.6) / scored.length).toFixed(3),
  accuracyAt07: +(by(0.7) / scored.length).toFixed(3),
}, null, 2))
