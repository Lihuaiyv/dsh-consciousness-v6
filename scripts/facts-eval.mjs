// 事实库评测（只读）：sample / report / rehearsal 三个子命令。
//   node scripts/facts-eval.mjs sample            # 按固定 seed 抽 20 条候选 → scratch/w7/eval/sample20.json
//   node scripts/facts-eval.mjs report            # 候选层/升格层两表，缺「窗口/分子/分母/单位」exit 1
//   node scripts/facts-eval.mjs rehearsal --phase=baseline|canary|diff
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from '../src/paths.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'scratch', 'w7', 'eval')
fs.mkdirSync(outDir, { recursive: true })
const db = new DatabaseSync(dbPath(), { readOnly: true })
const cmd = process.argv[2] || 'report'
const arg = (k) => { const i = process.argv.indexOf('--' + k); return i >= 0 ? process.argv[i + 1] : '' }

const days = db.prepare("SELECT key, value FROM flags WHERE key LIKE 'memory.fact.candidates.shadow.%' AND key NOT LIKE '%.doneAt' ORDER BY key DESC LIMIT 7").all()
const cands = []
for (const r of days) {
  let snap = null
  try { snap = JSON.parse(String(r.value)) } catch { continue }
  for (const c of (snap && snap.candidates) || []) cands.push({ day: String(r.key).split('.').pop(), ...c, badJson: snap.stats && snap.stats.badJson })
}
const uniq = [...new Map(cands.map((c) => [c.fp, c])).values()]

function sample() {
  const seed = 20261211
  const arr = [...uniq].sort((a, b) => String(a.fp).localeCompare(String(b.fp)))
  // 简单可复现的洗牌（固定 seed 的 LCG）
  let s = seed
  for (let i = arr.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648
    const j = s % (i + 1)
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t
  }
  const pick = arr.slice(0, 20).map((c) => ({
    quote: String(c.quote || ''), value: String(c.value || ''), subject: String(c.subject || ''),
    kind: String(c.kind || ''), day: c.day, frag_id: String(c.frag_id || ''),
    judgment: '', reason: '',
  }))
  const file = path.join(outDir, 'sample20.json')
  fs.writeFileSync(file, JSON.stringify({ seed, window: 7, denominator: 20, unit: 'candidate', items: pick }, null, 2), 'utf8')
  console.log(JSON.stringify({ file, picked: pick.length, pool: uniq.length }))
}

function fmt(win, n, den, unit, extra = {}) {
  if (!win || !Number.isFinite(n) || !Number.isFinite(den) || !unit) {
    console.error('缺四件套（窗口/分子/分母/单位）')
    process.exit(1)
  }
  return { window: win, n, denominator: den, unit, ...extra }
}

function report() {
  const day = days[0] ? String(days[0].key).split('.').pop() : ''
  const dayList = days.map((r) => String(r.key).split('.').pop()).filter(Boolean)
  const placeholders = dayList.map(() => '?').join(',')
  const fragDen = dayList.length
    ? db.prepare(`SELECT COUNT(1) n FROM fragments WHERE role='user' AND day IN (${placeholders})`).get(...dayList).n
    : 1
  const quotesOk = uniq.filter((c) => String(c.quote || '').includes(String(c.value || ''))).length
  const q = uniq.filter((c) => /[？?吗呢么嘛]\s*$/.test(String(c.quote || '').trim())).length
  const cand = fmt('7d', uniq.length, fragDen, 'fragment', {
    density: fragDen ? +(uniq.length / fragDen).toFixed(3) : 0,
    quoteHit: uniq.length ? +(quotesOk / uniq.length).toFixed(3) : 0,
    questions: q,
    badJson: cands.filter((c) => c.badJson).length,
    note: '密度只告警，不判过线',
  })
  const cols = new Set(db.prepare('PRAGMA table_info(fact_struct)').all().map((r) => String(r.name)))
  const hasEntity = cols.has('entity_key')
  const rows = db.prepare(`SELECT memory_id${hasEntity ? ', entity_key' : ', NULL AS entity_key'}, recorded_at FROM fact_struct`).all()
  const cross = rows.filter((r) => {
    try {
      const ev = db.prepare(`SELECT DISTINCT e.event_id FROM memory_support s JOIN event_members e ON e.fragment_id=s.fragment_id WHERE s.memory_id=?`).all(r.memory_id)
      return ev.length >= 2
    } catch { return false }
  }).length
  const sup = rows.filter((r) => { try { return db.prepare('SELECT 1 FROM memory_support WHERE memory_id=? LIMIT 1').get(r.memory_id) } catch { return false } }).length
  const fact = fmt('30d', rows.length, rows.length || 1, 'fact', {
    supportCoverage: rows.length ? +(sup / rows.length).toFixed(3) : 0,
    cross_event: rows.length ? +(cross / rows.length).toFixed(3) : 0,
    cross_entity: rows.length ? +(rows.filter((r) => r.entity_key).length / rows.length).toFixed(3) : 0,
    note: 'cross_event 只押个人轨；工程轨只报不判',
  })
  const out = { candidateLayer: cand, promoteLayer: fact, day }
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(out, null, 2), 'utf8')
  console.log(JSON.stringify(out, null, 2))
}

function rehearsal() {
  const phase = arg('phase') || 'baseline'
  const reportFile = path.join(outDir, 'report.json')
  if (!fs.existsSync(reportFile)) { console.error('先跑 report'); process.exit(1) }
  const rep = JSON.parse(fs.readFileSync(reportFile, 'utf8'))
  const row = { phase, at: new Date().toISOString(), report: rep, invariants: null }
  try {
    const inv = JSON.parse(fs.readFileSync(path.join(root, 'scratch', 'w7', 'invariants.json'), 'utf8'))
    row.invariants = inv
  } catch { /* 没有就留空 */ }
  const file = path.join(outDir, `rehearsal-${phase}.json`)
  fs.writeFileSync(file, JSON.stringify(row, null, 2), 'utf8')
  console.log(JSON.stringify({ file, phase }))
}

if (cmd === 'sample') sample()
else if (cmd === 'rehearsal') rehearsal()
else report()
