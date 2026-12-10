/**
 * 事卡：把「一轮一轮的流水」压成「一件事的结构」（2026-12-10，D1）。
 *
 * 设计出处：docs/功能/2-记忆-写与切事/设计-因果库升级想法集-2026-12-10.md
 * 只读，不改库；产出 { goal, goals, steps, blocked_at, closed, open, feel }。
 * 原则：先代码（0 模型调用），压不出来就留空，不编。
 */

export const DIGEST_VERSION = 1
const FAIL = /(失败|报错|跑不通|不通过|没通过|卡住|卡在|挂了|超时|崩了|回退|未生效|异常|出错了|错了|红了的)/
const DONE = /(通过了|已完成|完成|落库|跑通|修好|绿了|搞定|生效|已改|已修|已加|没问题|全绿)/
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n)
const norm = (s) => String(s || '').replace(/[\s\u3000]+/g, '').trim()
/** 清掉口语头尾，留下“这一步要干什么”。 */
function cleanStep(s) {
  let x = String(s || '').replace(/\s+/g, ' ').trim()
  x = x.replace(/^(好[，,。 ]*|嗯[，,。 ]*|啊[，,。 ]*|那[么]?[，,。 ]*|然后[，,。 ]*|对[，,。 ]*|是的[，,。 ]*|所以[，,。 ]*|行[，,。 ]*|OK[，,。 ]*)/i, '')
  x = x.replace(/[，,。 ]*(吧|呢|啊|呗|呀|哈)$/u, '')
  return x.trim()
}

/** 从若干行里按时间取“步骤”，连续重复的去重。 */
function stepsOf(rows, { max = 5, minLen = 3 } = {}) {
  const out = []
  let last = ''
  for (const r of rows) {
    const t = cleanStep(clip(r.step || r.text || '', 26))
    if (!t || t.length < minLen) continue
    const k = norm(t)
    if (k === last) continue
    last = k
    out.push(t)
    if (out.length >= max) break
  }
  return out
}

/** 目标叙事：动机去重，保留开头的和转折的（最多 max 段）。 */
function goalsOf(rows, { max = 3 } = {}) {
  const out = []
  const seen = new Set()
  for (const r of rows) {
    const t = clip(r.motive || '', 24)
    if (!t) continue
    const k = norm(t)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(t)
  }
  if (out.length <= max) return out
  return [out[0], out[Math.floor(out.length / 2)], out[out.length - 1]]
}

function textsOf(db, evId) {
  try {
    return db.prepare(`SELECT f.role, f.text FROM event_members m JOIN fragments f ON f.id=m.fragment_id WHERE m.event_id=? ORDER BY f.created_at`).all(evId)
  } catch { return [] }
}

function affairsOf(db, aid, evId) {
  try {
    return db.prepare(`SELECT step, motive, at FROM affair_rows WHERE agent_id=? AND event_id=? ORDER BY at`).all(aid, evId)
  } catch { return [] }
}

/** 造一张事卡。缺料就留空字段，不猜。 */
export function buildDigest(db, aid, evId, { maxSteps = 5, maxGoal = 3 } = {}) {
  let ev = null
  try { ev = db.prepare('SELECT id, title, summary, extra, feel_id FROM events_v2 WHERE agent_id=? AND id=?').get(aid, evId) } catch { ev = null }
  if (!ev) return null
  const extra = (() => { try { return JSON.parse(ev.extra || '{}') || {} } catch { return {} } })()
  const affairs = affairsOf(db, aid, evId)
  const frags = textsOf(db, evId)
  // 先用户原话（真实推进），不够再用事行的 step（事行常是逐轮复述、重复多）
  let steps = stepsOf(frags.filter((f) => f.role === 'user'), { max: maxSteps })
  if (!steps.length) steps = stepsOf(affairs.filter((a) => a.step), { max: maxSteps })
  const goals = goalsOf(affairs, { max: maxGoal })
  const goal = clip(goals[0] || extra.cause || ev.title || '', 30)

  // 卡点：碎片里最后一次“失败/报错”的句子；收口：最后一次“完成”在最后一次“失败”之后
  const all = frags.map((f) => String(f.text || ''))
  let blocked = ''
  let lastFail = -1
  let lastDone = -1
  all.forEach((t, i) => {
    if (FAIL.test(t)) { blocked = clip(t, 34); lastFail = i }
    if (DONE.test(t)) lastDone = i
  })
  const result = String(extra.result || '')
  const closed = DONE.test(result) || (lastDone >= 0 && lastDone > lastFail)

  // 未决：没收口时，最后一步/最后一句话兜底
  const open = closed ? '' : clip(steps[steps.length - 1] || all[all.length - 1] || '', 34)

  let feel = null
  if (ev.feel_id) {
    try { feel = db.prepare('SELECT total FROM affect_feel WHERE id=?').get(ev.feel_id)?.total ?? null } catch { feel = null }
  }
  return { v: DIGEST_VERSION, id: evId, goal, goals, steps, blocked_at: blocked, closed, open, feel }
}

/** 一行话（判词/读口用）。没料就返回空串。 */
export function digestText(d, { maxSteps = 4 } = {}) {
  if (!d) return ''
  const parts = []
  if (d.goal) parts.push(`目标：${d.goal}`)
  const ss = (d.steps || []).slice(0, maxSteps)
  if (ss.length) parts.push(`过程：${ss.map((s, i) => `${i + 1}.${s}`).join('；')}`)
  if (d.blocked_at) parts.push(`卡在：${d.blocked_at}`)
  parts.push(`收口：${d.closed ? '是' : '否'}`)
  if (d.open) parts.push(`未决：${d.open}`)
  return parts.join('；')
}


/**
 * 情绪后置核验（I6，2026-12-10）：B 的情绪 total − A 的。
 * 只读；两边有一边没贴 feel 就返回 null。不改变任何判定。
 */
export function feelDeltaOf(db, aid, aId, bId) {
  const tot = (id) => {
    try {
      const r = db.prepare('SELECT total FROM affect_feel WHERE id=(SELECT feel_id FROM events_v2 WHERE agent_id=? AND id=?)').get(aid, id)
      if (!r || r.total == null) return null
      const n = Number(r.total)
      return Number.isFinite(n) ? n : null
    } catch { return null }
  }
  const a = tot(aId)
  const b = tot(bId)
  if (a == null || b == null) return null
  return { a, b, delta: +(b - a).toFixed(3) }
}
