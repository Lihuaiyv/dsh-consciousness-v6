/**
 * 事实「像事实」分（2026-12-11，主人定）
 *
 * 只做**排序**，不删数据、不裁决真假。确定性、可解释：
 *   score = 0.35*渠道 + 0.30*支撑广度 + 0.15*主语 + 0.10*时间 + 0.05*被用 + 0.05*具体度
 * - 渠道：观测门(两件两碎片) 1.0 > 宣告门 0.9 > 项目门 0.6 > 指针门 0.5；未知 0.3
 * - 支撑广度：distinct 碎片 1/2/3+ → 0.33/0.67/1.0
 * - 主语：主人 / 小汐 / 我 或具体名词 → 1；泛词 → 0.4
 * - 时间：7 天内 1 / 30 天 0.8 / 90 天 0.5 / 更早 0.3；过期 0；未来 0.2
 * - 被用：hits 1~5 → 0.2~1（只给 5% 权重，防自增强）
 * - 具体度：value 8~40 字 1 / 4~7 字 0.5 / 更短 0.2
 * 夜里 rescore 时同 subject+predicate 组内：最具体/最新 +0.03，其余 -0.03（夹在 0..1）。
 */
import { localDay } from '../db.js'

export const CHANNEL_WEIGHT = Object.freeze({ observe: 1.0, explicit: 0.85, project: 0.5, pointer: 0.4 })
const GENERIC_SUBJECT = /^(他|她|它|他们|她们|我们|你们|你|您|有人|别人|事情|问题|东西|这个|那个)$/
const PERSON_SUBJECT = /^(主人|小汐|我)$/

function daysBetween(a, b) {
  const t1 = Date.parse(String(a || ''))
  const t2 = Date.parse(String(b || ''))
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 999
  return Math.max(0, Math.round((t2 - t1) / 86400000))
}

/** 纯函数：给一组特征打分。 */
export function scoreFact(f = {}) {
  const channel = Object.prototype.hasOwnProperty.call(CHANNEL_WEIGHT, String(f.channel || ''))
    ? CHANNEL_WEIGHT[String(f.channel)]
    : 0.2
  const support = Math.min(3, Math.max(0, Number(f.fragments) || 0)) / 3
  const subjectText = String(f.subject || '')
  const subject = (PERSON_SUBJECT.test(subjectText) || (subjectText.length >= 2 && !GENERIC_SUBJECT.test(subjectText))) ? 1 : 0.4
  let time = 0
  if (f.expired) time = 0
  else if (f.future) time = 0.2
  else {
    const d = daysBetween(f.valid_from || f.recorded_at, f.today)
    time = d <= 7 ? 1 : d <= 30 ? 0.8 : d <= 90 ? 0.5 : 0.3
  }
  const hits = Math.min(5, Math.max(0, Number(f.hits) || 0)) / 5
  const len = String(f.value || '').length
  const specific = len >= 8 && len <= 40 ? 1 : len >= 4 ? 0.5 : 0.2
  const score = 0.40 * channel + 0.25 * support + 0.15 * subject + 0.10 * time + 0.05 * hits + 0.05 * specific
  return {
    score: Number(score.toFixed(3)),
    features: { channel, support, subject, time, hits, specific, len },
  }
}

/** 从库里收一条事实的特征（只读）。 */
export function factFeatures(db, memoryId, { today = localDay() } = {}) {
  let fs = null
  let mi = null
  try { fs = db.prepare('SELECT * FROM fact_struct WHERE memory_id=?').get(String(memoryId)) || null } catch { fs = null }
  try { mi = db.prepare('SELECT text, hits, created_at FROM memory_items WHERE id=?').get(String(memoryId)) || null } catch { mi = null }
  const frags = new Set()
  const turns = new Set()
  try {
    for (const r of db.prepare('SELECT fragment_id FROM memory_support WHERE memory_id=?').all(String(memoryId))) frags.add(String(r.fragment_id))
    if (frags.size) {
      const marks = [...frags].map(() => '?').join(',')
      for (const r of db.prepare(`SELECT DISTINCT turn_id FROM fragments WHERE id IN (${marks})`).all(...frags)) {
        if (r.turn_id) turns.add(String(r.turn_id))
      }
    }
  } catch { /* 表不在就按 0 */ }
  const now = today
  const expired = !!(fs && (fs.expired_at || (fs.valid_to && String(fs.valid_to) < now)))
  return {
    memory_id: String(memoryId),
    subject: fs ? String(fs.subject || '') : '',
    subject_key: fs ? String(fs.subject_key || '') : '',
    predicate: fs ? String(fs.predicate || '') : '',
    value: fs ? String(fs.value || '') : String((mi && mi.text) || ''),
    kind: fs ? String(fs.kind || '') : '',
    channel: fs ? String(fs.channel || '') : '',
    valid_from: fs ? (fs.valid_from || fs.recorded_at || (mi && mi.created_at) || '') : ((mi && mi.created_at) || ''),
    recorded_at: fs ? (fs.recorded_at || '') : ((mi && mi.created_at) || ''),
    future: !!(fs && Number(fs.future)),
    expired,
    fragments: frags.size,
    turns: turns.size,
    hits: Number((mi && mi.hits) || 0),
    today,
  }
}

/** 算一条并写回 fact_struct.quality / quality_features（只写这两列）。 */
export function refreshFactQuality(db, memoryId, { today = localDay(), channel = null } = {}) {
  try {
    if (channel != null) {
      db.prepare('UPDATE fact_struct SET channel=? WHERE memory_id=? AND (channel IS NULL OR channel=?)').run(String(channel), String(memoryId), '')
    }
    const feats = factFeatures(db, memoryId, { today })
    const r = scoreFact(feats)
    db.prepare('UPDATE fact_struct SET quality=?, quality_features=? WHERE memory_id=?')
      .run(r.score, JSON.stringify({ ...r.features, fragments: feats.fragments, turns: feats.turns, expired: feats.expired, future: feats.future }), String(memoryId))
    return { ok: true, memory_id: String(memoryId), ...r }
  } catch { return { ok: false, memory_id: String(memoryId) } }
}

/**
 * 夜里重算所有 live 事实的分；同 subject+predicate 组内调权（最具体/最新 +0.03，其余 -0.03）。
 * 只写 fact_struct.quality / quality_features，不动任何别的列。
 */
export function rescoreFacts(db, { day = localDay() } = {}) {
  const today = day || localDay()
  let rows = []
  try {
    rows = db.prepare(`SELECT fs.memory_id FROM fact_struct fs
        JOIN memory_items mi ON mi.id = fs.memory_id
       WHERE mi.type='fact' AND mi.status='active' AND mi.invalid_at IS NULL
         AND (fs.expired_at IS NULL OR fs.expired_at='')
         AND (fs.valid_to IS NULL OR fs.valid_to='' OR fs.valid_to >= ?)`).all(today)
  } catch { return { ok: false, reason: 'no-table', scored: 0 } }
  const base = []
  for (const r of rows) {
    const feats = factFeatures(db, r.memory_id, { today })
    const sc = scoreFact(feats)
    base.push({ feats, ...sc })
  }
  const groups = new Map()
  for (const b of base) {
    const k = b.feats.subject_key + '|' + b.feats.predicate
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(b)
  }
  let changed = 0
  for (const [, list] of groups) {
    list.sort((a, b) => {
      if (b.feats.fragments !== a.feats.fragments) return b.feats.fragments - a.feats.fragments
      const lv = String(b.feats.value || '').length - String(a.feats.value || '').length
      if (lv) return lv
      return String(b.feats.valid_from || '').localeCompare(String(a.feats.valid_from || ''))
    })
    list.forEach((b, i) => {
      const delta = list.length > 1 ? (i === 0 ? 0.03 : -0.03) : 0
      const q = Math.max(0, Math.min(1, Number((b.score + delta).toFixed(3))))
      const features = { ...b.features, fragments: b.feats.fragments, turns: b.feats.turns, expired: b.feats.expired, future: b.feats.future, sameKey: { role: i === 0 ? 'best' : 'older', group: list.length, delta } }
      try {
        db.prepare('UPDATE fact_struct SET quality=?, quality_features=? WHERE memory_id=?').run(q, JSON.stringify(features), b.feats.memory_id)
        changed++
      } catch { /* 单条失败不影响别的 */ }
    })
  }
  return { ok: true, day: today, scored: base.length, groups: groups.size, changed }
}
