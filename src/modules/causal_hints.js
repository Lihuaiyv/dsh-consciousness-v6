/**
 * 判边加料：产出物候选 + 动机标签（2026-12-10）
 *
 * 设计出处：docs/功能/2-记忆-写与切事/设计-判边加料-产出物候选-2026-12-09.md
 * 只做「工作场景有把握的那几类」：数字、反引号里的代码/文件名、引号里的原话短语。
 * 不抽中文专名（正则会切碎），生活场景交给模型自己说。
 */

const STOP = new Set(['the', 'and', 'with', 'from', 'this', 'that', 'true', 'false', 'null', 'json', 'http', 'https', 'class', 'function', 'return', 'const', 'let', 'var', 'string', 'number', 'object', 'array', 'error'])
const YEAR = /^(19|20)\d{2}$/

const extraOf = (r) => { try { return JSON.parse((r && r.extra) || '{}') || {} } catch { return {} } }

/** 从一件里抽「具体物」：数字 / 代码·文件名 / 引号原话。每件最多 limit 个，去重。 */
export function produceOf(db, aid, evId, { limit = 6 } = {}) {
  let ev
  try { ev = db.prepare('SELECT title, summary, quotes, extra FROM events_v2 WHERE agent_id=? AND id=?').get(aid, evId) } catch { return [] }
  if (!ev) return []
  const e = extraOf(ev)
  const text = [ev.title, e.cause, e.result, ev.summary, ev.quotes].filter(Boolean).join('\n')
  const out = []
  const seen = new Set()
  const push = (text_, kind) => {
    const t = String(text_ || '').trim()
    if (!t || seen.has(t) || out.length >= limit) return
    if (YEAR.test(t)) return
    seen.add(t)
    out.push({ text: t, kind })
  }
  // 引号原话（人给的边界，比正则可靠）
  for (const m of text.matchAll(/[「“"']([^」”"']{4,60})[」”"']/g)) push(m[1], 'quote')
  // 反引号里的代码/文件名
  for (const m of text.matchAll(/`([^`]{2,40})`/g)) push(m[1], 'code')
  // 数字：带小数点、百分比、或 ≥3 位（排除年份）
  for (const m of text.matchAll(/\b\d+(?:\.\d+)?%?\b/g)) {
    const t = m[0]
    if (t.length >= 2 && (t.includes('.') || t.includes('%') || t.length >= 3)) push(t, 'num')
  }
  // 英文标识（至少 4 个字符、含点/横线/下划线，或纯字母但不在停词表）
  for (const m of text.matchAll(/\b[A-Za-z][A-Za-z0-9_.-]{3,}\b/g)) {
    const t = m[0]
    if (STOP.has(t.toLowerCase())) continue
    if (!/[._-]/.test(t) && t.length < 5) continue
    push(t, 'code')
  }
  return out
}

/** 一件属于哪个动机（动机库里第一句非空 motive）。没有就返回空串。 */
export function motiveOf(db, aid, evId) {
  try {
    const r = db.prepare("SELECT motive FROM affair_rows WHERE agent_id=? AND event_id=? AND motive IS NOT NULL AND motive<>'' LIMIT 1").get(aid, evId)
    return r ? String(r.motive).slice(0, 60) : ''
  } catch { return '' }
}

/** 给判词的「结构提示」：A 的产出物 + B 里出现了哪些 + 两条动机是否同一目标。 */
export function hintText(db, aid, A, B, { positiveOnly = false } = {}) {
  const lines = []
  const prod = produceOf(db, aid, A.id)
  if (prod.length) {
    const bText = (() => {
      try { return db.prepare("SELECT group_concat(text,' ') t FROM fragments WHERE agent_id=? AND id IN (SELECT fragment_id FROM event_members WHERE event_id=?)").get(aid, B.id).t || '' } catch { return '' }
    })()
    const hit = prod.filter((p) => bText.includes(p.text)).map((p) => p.text)
    if (hit.length) {
      lines.push(`A 留下的具体物：${prod.map((p) => p.text).join('、')}`)
      lines.push(`B 原文里出现了：${hit.join('、')}（这条可当加分，不当否决）`)
    } else if (!positiveOnly) {
      lines.push(`A 留下的具体物：${prod.map((p) => p.text).join('、')}`)
      lines.push('B 原文里一个都没提到')
    }
  }
  const mA = motiveOf(db, aid, A.id)
  const mB = motiveOf(db, aid, B.id)
  if (mA && mB) {
    if (mA === mB) lines.push(`两条属于同一个目标：${mA}（可当加分）`)
    else if (!positiveOnly) lines.push(`A 的目标：${mA}；B 的目标：${mB}（不同目标）`)
  }
  return lines.join('\n')
}
