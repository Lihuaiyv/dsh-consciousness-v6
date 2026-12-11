/**
 * 事实升格 writer（W8-3→W8 出口）
 *
 * 口径：地基 §6.3。输入是 flags 里的影子候选（可跨天按 fp 合并），
 * 先过双门（观测门 / 宣告门），过了才写 memory_items + fact_struct + memory_support。
 * 影子模式（dryRun）只出计划，一行都不写。
 */
import crypto from 'node:crypto'
import { now } from '../db.js'
import { shouldPromote, explicitCountToday, promoteCaps, QUESTION_MARKS } from './fact_gate.js'
import { putFactStruct, addSupport, markFactExpired } from './fact_store.js'
import { codeEntityKey } from './fact_candidate.js'
import { subjectKey, valueKey, normRuleKey, fingerprint, PREDICATE_OF, KINDS } from './fact_candidate.js'
import { bigramJaccard } from './pair_judge.js'
import { resolveEntity } from './entities.js'
import { refreshFactQuality } from './fact_score.js'

const dayOf = (iso) => String(iso || '').slice(0, 10)
const cut = (d, n) => {
  const t = new Date(d + 'T00:00:00')
  t.setDate(t.getDate() - n)
  const p = (x) => String(x).padStart(2, '0')
  // 用本地日期拼，不用 toISOString：东八区本地零点转 UTC 会退一天
  return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate())
}

/** 读最近 N 天的影子候选，按 fp 合并（同一事实的不同原话）。
 *  batchKey 给了就只读这一批（同索引）的候选，别把换提示词前后的混在一起。 */
export function collectShadowCandidates(db, { day, days = 7, batchKey = null } = {}) {
  const from = cut(day || new Date().toISOString().slice(0, 10), days)
  let rows = []
  try {
    rows = db.prepare(`SELECT key, value FROM flags WHERE key LIKE 'memory.fact.candidates.shadow.%'`).all()
  } catch { return [] }
  const map = new Map()
  for (const r of rows) {
    const m = String(r.key).match(/(\d{4}-\d{2}-\d{2})$/)
    if (!m || String(r.key).endsWith('.doneAt')) continue
    const d = m[1]
    if (d < from) continue
    let snap = null
    try { snap = JSON.parse(String(r.value)) } catch { continue }
    if (batchKey && snap.manifest && snap.manifest.key && String(snap.manifest.key) !== String(batchKey)) continue
    for (const c of snap.candidates || []) {
      const hit = map.get(c.fp)
      if (hit) {
        hit.frag_ids.add(String(c.frag_id))
        hit.days.add(d)
        if (String(c.quote || '').length > String(hit.cand.quote || '').length) hit.cand = c
      } else {
        map.set(c.fp, { cand: c, frag_ids: new Set([String(c.frag_id)]), days: new Set([d]) })
      }
    }
  }
  const groups = [...map.values()].map((x) => ({ ...x, frag_ids: [...x.frag_ids], days: [...x.days] }))
  // Mem0 式两级去重：指纹先挡，同指纹之外再按「同主语同谓词 + 措辞相似 ≥0.85」并一次。
  // 只并，不改 value（取最具体那条 = quote 最长的那条）。
  const out = []
  for (const g of groups) {
    const hit = out.find((o) => {
      const a = o.cand, b = g.cand
      if (String(a.subject || '').toLowerCase() !== String(b.subject || '').toLowerCase()) return false
      if (String(a.predicate || '') !== String(b.predicate || '')) return false
      if (String(a.kind || '') !== String(b.kind || '')) return false
      return bigramJaccard(a.value, b.value) >= 0.85
    })
    if (!hit) { out.push(g); continue }
    for (const f of g.frag_ids) if (!hit.frag_ids.includes(f)) hit.frag_ids.push(f)
    for (const d of g.days) if (!hit.days.includes(d)) hit.days.push(d)
    if (String(g.cand.quote || '').length > String(hit.cand.quote || '').length) hit.cand = g.cand
  }
  return out
}

/**
 * 最近 N 天每天候选批的 manifest key（借 HippoRAG：同一索引才许合并比）。
 * 返回 { "<day>": "<key>" | null }。
 */
export function manifestsOf(db, { day, days = 7 } = {}) {
  const today = day || new Date().toISOString().slice(0, 10)
  const from = cut(today, days)
  const out = {}
  let rows = []
  try {
    rows = db.prepare(`SELECT key, value FROM flags WHERE key LIKE 'memory.fact.candidates.shadow.%'`).all()
  } catch { return out }
  for (const r of rows) {
    const m = String(r.key).match(/(\d{4}-\d{2}-\d{2})$/)
    if (!m || String(r.key).endsWith('.doneAt')) continue
    const d = m[1]
    if (d < from) continue
    let snap = null
    try { snap = JSON.parse(String(r.value)) } catch { continue }
    out[d] = snap && snap.manifest && snap.manifest.key ? String(snap.manifest.key) : null
  }
  return out
}

/** 支撑：碎片集合 + 这些碎片落进的件集合（去重）。 */
export function supportFor(db, fragIds = []) {
  const frs = [...new Set((fragIds || []).map(String).filter(Boolean))]
  const evs = new Set()
  if (frs.length) {
    const marks = frs.map(() => '?').join(',')
    try {
      for (const r of db.prepare(`SELECT DISTINCT event_id FROM event_members WHERE fragment_id IN (${marks})`).all(...frs)) {
        evs.add(String(r.event_id))
      }
    } catch { /* 表不在就只算碎片 */ }
  }
  return { event_ids: [...evs], fragment_ids: frs }
}

function factId(cand) {
  return 'mem_fact_' + crypto.createHash('sha1').update(String(cand.fp)).digest('hex').slice(0, 12)
}

/**
 * 升格一条。dryRun 只算计划。
 * @returns {{ok:boolean, channel?:string, memory_id?:string, reason?:string}}
 */
export function promoteCandidate(db, aid, { cand, support, day, explicitToday = 0, dryRun = false } = {}) {
  const gate = shouldPromote({ cand, support, explicitToday, explicitCap: 2 })
  if (!gate.ok) return { ok: false, reason: gate.reason }
  const mid = factId(cand)
  // 工程轨（G-3 后半）：同键旧决定比新候选新 → stale-pointer 拒；旧的更早 → 取代并封旧。
  let superseded = null
  if (gate.channel === 'pointer') {
    try {
      const sk = String(cand.subject_key || cand.subjectKey || subjectKey(cand.subject) || '')
      const vk = String(cand.value_key || cand.valueKey || valueKey(cand.value) || '')
      const old = db.prepare(`SELECT f.memory_id, f.value_key, f.valid_from
        FROM fact_struct f JOIN memory_items m ON m.id=f.memory_id
        WHERE f.subject_key=? AND f.predicate=? AND m.status='active' AND m.invalid_at IS NULL AND f.value_key<>?
        ORDER BY f.valid_from DESC LIMIT 1`).get(sk, String(cand.predicate || ''), vk)
      if (old) {
        const nv = String(cand.valid_from || day || '')
        const ov = String(old.valid_from || '')
        if (ov && nv && ov > nv) return { ok: false, reason: 'stale-pointer' }
        if (!dryRun) { try { markFactExpired(db, old.memory_id, { validTo: nv || null }) } catch { /* 封旧失败不连累新写 */ } }
        superseded = String(old.memory_id)
      }
    } catch { /* 表/列不在就跳过 */ }
  }
  const exists = (() => { try { return !!db.prepare('SELECT 1 FROM memory_items WHERE id=?').get(mid) } catch { return false } })()
  if (exists) return { ok: true, channel: gate.channel, memory_id: mid, reason: 'exists' }
  if (dryRun) return { ok: true, channel: gate.channel, memory_id: mid, reason: 'dry-run', plan: { support, caps: promoteCaps(gate.channel) } }

  const at = now()
  const caps = promoteCaps(gate.channel)
  // 事实→实体桥（Mem0 的 entity_store 思路，但只做精确/包含归一，不建图、不向量）。
  let entityId = null
  try {
    const e = resolveEntity(db, aid, String(cand.subject || ''))
    entityId = e && e.id ? String(e.id) : null
  } catch { entityId = null }
  db.prepare(`INSERT INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at,confidence)
    VALUES(?,?,?,?,?,?,?,?)`)
    .run(mid, aid, 'fact', String(cand.value), String(cand.via || 'nightly-candidate'), at, at, caps.confidence)
  if (entityId) {
    try { db.prepare('UPDATE memory_items SET entity_id=? WHERE id=?').run(entityId, mid) } catch { /* 列不在就算了 */ }
  }
  // 工程实体键（G-1）：只对 work 材料算，确定性、不写 entities 行。
  let entityType = null
  let entityKey = null
  if (String(cand.material || '') === 'work') {
    try {
      const k = codeEntityKey(cand.subject)
      entityType = k.entity_type || null
      entityKey = k.entity_key || null
    } catch { /* 归一失败就留空 */ }
  }
  putFactStruct(db, {
    memory_id: mid, subject: String(cand.subject || ''),
    subject_key: String(cand.subject_key || cand.subjectKey || subjectKey(cand.subject) || ''),
    predicate: String(cand.predicate || ''), value: String(cand.value || ''),
    value_key: String(cand.value_key || cand.valueKey || valueKey(cand.value) || ''),
    kind: String(cand.kind || ''), polarity: String(cand.polarity || '+'),
    valid_from: String(cand.valid_from || day || '') || null, recorded_at: at,
    approx: Number(cand.approx) || 0, entity_id: entityId,
    // 未来时（valid_from 在观测日之后）：只当提醒，不当现状；注入默认不出。
    future: cand.valid_from && day && String(cand.valid_from) > String(day) ? 1 : 0,
    explicit: Number(caps.explicit) || 0,
    entity_type: entityType, entity_key: entityKey,
    channel: gate.channel,
  })
  for (const f of support.fragment_ids) {
    addSupport(db, { memory_id: mid, fragment_id: f, quote: String(cand.quote || ''), via: String(cand.via || 'nightly-candidate') })
  }
  try { refreshFactQuality(db, mid, { channel: gate.channel }) } catch { /* 分算不出不影响事实 */ }
  // A-MEM 的字段化（只借结构）：事实带标签（predicate/kind/subject_key），并进 FTS，
  // 否则升格出来的事实在检索里根本搜不到（之前只写 memory_items，没写 memory_fts）。
  const terms = [String(cand.predicate || ''), String(cand.kind || ''), subjectKey(cand.subject) || ''].filter(Boolean)
  const searchText = [String(cand.value || ''), ...terms].filter(Boolean).join(' ')
  try {
    db.prepare('UPDATE memory_items SET terms=?, search_text=? WHERE id=?').run(terms.join(' '), searchText, mid)
  } catch { /* 老库没这两列 */ }
  try {
    db.prepare('INSERT INTO memory_fts(id,text) VALUES(?,?)').run(mid, searchText)
  } catch { /* FTS 表不在就算了 */ }
  return { ok: true, channel: gate.channel, memory_id: mid, reason: 'promoted' }
}

/** 影子升格：扫最近 N 天候选，逐条过门。dryRun 不写。
 *  真写必须 `memory.facts.v2=on`（W8 的 shadow→on 闸；没开就只许 dryRun）。 */
export function promoteShadow(db, aid, { day, days = 7, dryRun = true, cap = 20 } = {}) {  const today = day || new Date().toISOString().slice(0, 10)
  if (!dryRun) {
    let on = false
    try {
      const r = db.prepare('SELECT value FROM agent_params WHERE agent_id=? AND key=?').get(aid, 'memory.facts.v2')
      on = r && String(r.value).replace(/"/g, '') === 'on'
    } catch { on = false }
    if (!on) return { day: today, dryRun: false, ok: false, skipped: 'need-facts-v2', promoted: [], rejected: [] }
  }
  const manifests = manifestsOf(db, { day: today, days })
  const keys = [...new Set(Object.values(manifests).filter(Boolean))]
  const newestDay = Object.keys(manifests).filter((d) => manifests[d]).sort().pop() || null
  const newestKey = newestDay ? manifests[newestDay] : null
  // 换了索引（模型/提示词/温度/枚举）就是新一批：只读新批，旧批不混进来。
  const items = collectShadowCandidates(db, { day: today, days, batchKey: newestKey })
  const skippedOldBatch = Object.keys(manifests).filter((d) => manifests[d] && newestKey && manifests[d] !== newestKey).length
  const out = {
    day: today, dryRun, candidates: items.length, promoted: [], rejected: [], truncated: 0,
    batch: { key: newestKey, mixed: keys.length > 1, batches: keys.length, skippedOldBatch },
  }
  let usedExplicit = explicitCountToday(db, today)
  for (const it of items) {
    if (out.promoted.length >= cap) { out.truncated++; continue }
    const support = supportFor(db, it.frag_ids)
    const r = promoteCandidate(db, aid, {
      cand: it.cand, support, day: today, explicitToday: dryRun ? usedExplicit : usedExplicit, dryRun,
    })
    if (r.ok) {
      out.promoted.push({ memory_id: r.memory_id, channel: r.channel, fp: it.cand.fp, reason: r.reason })
      if (r.channel === 'explicit' && !dryRun) usedExplicit++
    } else {
      out.rejected.push({ fp: it.cand.fp, reason: r.reason, kind: it.cand.kind })
    }
  }
  return out
}

/**
 * 自标事实升格（2026-12-11，主人定）：读夜里 review 的 keep，写 memory_items + fact_struct + memory_support。
 * 门：subject/value/quote 齐、非问句、kind 合法、≤2/天（与宣告门共用 explicit 配额）、live 去重（同义写法也算）。
 * dryRun 只出计划，一行不写；真写才落库。
 */
export function promoteSelfMarks(db, aid, { day, dryRun = true, explicitCap = 2 } = {}) {
  const out = { day: String(day || ''), dryRun, candidates: 0, promoted: [], rejected: [], skipped: null }
  let snap = null
  try {
    const r = db.prepare('SELECT value FROM flags WHERE key=?').get('memory.fact.review.' + aid + '.' + out.day)
    snap = r ? JSON.parse(String(r.value)) : null
  } catch { snap = null }
  if (!snap) { out.skipped = 'no-review'; return out }
  const keeps = (snap.items || []).filter((x) => x && x.verdict === 'keep')
  out.candidates = keeps.length
  let used = explicitCountToday(db, out.day)
  const live = new Set()
  try {
    for (const r of db.prepare("SELECT subject_key, value FROM fact_struct WHERE (expired_at IS NULL OR expired_at='') AND (valid_to IS NULL OR valid_to='')").all()) {
      live.add(String(r.subject_key || '') + '|' + normRuleKey(r.value))
    }
  } catch { /* 没表就按空算 */ }
  for (const it of keeps) {
    const text = String(it.text || '')
    const quote = String(it.quote || '')
    const subject = String(it.subject || '')
    const kind = String(it.kind || '')
    if (!subject || !text || !quote) { out.rejected.push({ reason: 'missing', text }); continue }
    if (QUESTION_MARKS.test(quote)) { out.rejected.push({ reason: 'question', text }); continue }
    if (!KINDS.includes(kind)) { out.rejected.push({ reason: 'kind', text }); continue }
    let fragId = String(it.fragment_id || '')
    if (!fragId && it.turn_id) {
      try {
        const f = db.prepare("SELECT id FROM fragments WHERE role='user' AND turn_id=? AND instr(text, ?)>0 LIMIT 1").get(String(it.turn_id), quote)
        if (f) fragId = String(f.id)
      } catch { /* ignore */ }
    }
    if (!fragId) { out.rejected.push({ reason: 'no-fragment', text }); continue }
    const k = subjectKey(subject) + '|' + normRuleKey(text)
    if (live.has(k)) { out.rejected.push({ reason: 'duplicate', text }); continue }
    const cand = {
      subject, predicate: String(it.predicate || PREDICATE_OF[kind] || ''), value: text, kind,
      polarity: '+', quote, via: 'selfmark', valid_from: out.day,
    }
    cand.fp = fingerprint(cand)
    // 升格门：走地基那三扇（观测 / 宣告 / 项目 / 指针），不再由「我标了」自己说了算。
    // 单句讨论里的 project 批评（如「不能靠聚类」）会被 project-fail 拒；world 单句被观测门拒。
    const gate = shouldPromote({ cand, support: supportFor(db, [fragId]), explicitToday: used, explicitCap })
    if (!gate.ok) { out.rejected.push({ reason: gate.reason, text }); continue }
    const caps = promoteCaps(gate.channel)
    const mid = 'mem_fact_' + crypto.createHash('sha1').update(String(cand.fp)).digest('hex').slice(0, 12)
    if (dryRun) {
      out.promoted.push({ memory_id: mid, reason: 'dry-run', channel: gate.channel, text, subject, predicate: cand.predicate, kind })
      used++
      live.add(k)
      continue
    }
    let exists = false
    try { exists = !!db.prepare('SELECT 1 FROM memory_items mi JOIN fact_struct fs ON fs.memory_id=mi.id WHERE mi.id=?').get(mid) } catch { exists = false }
    if (exists) { out.promoted.push({ memory_id: mid, reason: 'exists', text }); continue }
    const at = now()
    // OR IGNORE：上一次可能只写了 memory_items、没写 fact_struct（半截账），这里补完而不是卡住。
    db.prepare(`INSERT OR IGNORE INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at,confidence)
      VALUES(?,?,?,?,?,?,?,?)`).run(mid, aid, 'fact', text, 'selfmark', at, at, Number(caps.confidence) || 0.6)
    putFactStruct(db, {
      memory_id: mid, subject, subject_key: subjectKey(subject), predicate: cand.predicate,
      value: text, value_key: valueKey(text), kind, polarity: '+', valid_from: out.day,
      recorded_at: at, approx: 0, explicit: Number(caps.explicit) || 0, future: 0,
      channel: gate.channel,
    })
    addSupport(db, { memory_id: mid, fragment_id: fragId, quote, via: 'selfmark' })
    try { refreshFactQuality(db, mid, { channel: gate.channel }) } catch { /* 分算不出不影响事实 */ }
    const terms = [cand.predicate, kind, subjectKey(subject)].filter(Boolean).join(' ')
    const searchText = [text, terms].filter(Boolean).join(' ')
    try { db.prepare('UPDATE memory_items SET terms=?, search_text=? WHERE id=?').run(terms, searchText, mid) } catch { /* 老库没列 */ }
    try { db.prepare('INSERT INTO memory_fts(id,text) VALUES(?,?)').run(mid, searchText) } catch { /* FTS 不在 */ }
    used++
    live.add(k)
    out.promoted.push({ memory_id: mid, reason: 'promoted', channel: gate.channel, text, subject, predicate: cand.predicate, kind })
  }
  return out
}
