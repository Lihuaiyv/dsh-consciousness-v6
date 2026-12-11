/**
 * 事实升格门（W8-3）
 *
 * 口径：地基 §5/§6.3。两门：
 *   观测门：DISTINCT event_id ≥ 2 **且** DISTINCT fragment_id ≥ 2（防「同一句进两件」刷门）
 *   宣告门：单件 + kind=boundary + 施为词 + 第一人称/owner + 无疑问 + 每天 ≤2 + conf ≤0.6
 *   （2026-12-10 对齐：KINDS 里没有 rule，宣告门只认 boundary；偏好/项目必须看见两个件）
 * 本模块只做判断（纯函数 + 一个配额查询），不写 memory_items——写入仍走记忆模块。
 */
export const EXPLICIT_WORDS = /(以后|都|别|必须|不许|一定|记住|不再|只能)/
export const EXPLICIT_KINDS = Object.freeze(['boundary'])
// 工程轨指针（G-3）：file:/table:/fn:/field:/module:/repo: 前缀；门内只校格式，不查磁盘。
export const POINTER_RE = /^(file|table|fn|field|module|repo):\S+/
export const QUESTION_MARKS = /[吗呢嘛么？?]\s*$/

/**
 * 判断一条候选能不能升。
 * @param {{cand:object, support:{event_ids?:string[], fragment_ids?:string[]}, explicitToday?:number, explicitCap?:number}} opt
 * @returns {{ok:boolean, channel:'observe'|'explicit'|null, reason:string}}
 */
export function shouldPromote({ cand = {}, support = {}, explicitToday = 0, explicitCap = 2 } = {}) {
  const subject = String(cand.subject ?? '').trim()
  const value = String(cand.value ?? '').trim()
  const quote = String(cand.quote ?? '').trim()
  if (!subject) return { ok: false, channel: null, reason: 'no-subject' }
  if (!value) return { ok: false, channel: null, reason: 'no-value' }
  if (!quote) return { ok: false, channel: null, reason: 'no-quote' }
  if (QUESTION_MARKS.test(quote)) return { ok: false, channel: null, reason: 'question' }

  const evs = [...new Set((support.event_ids || []).map(String).filter(Boolean))]
  const frs = [...new Set((support.fragment_ids || []).map(String).filter(Boolean))]
  const observeFail = evs.length >= 2
    ? (frs.length >= 2 ? null : 'need-two-fragments')
    : (frs.length >= 2 ? 'need-two-events' : 'single-event')
  if (!observeFail) return { ok: true, channel: 'observe', reason: 'two-events-two-fragments' }

  // 工程轨指针门（G-3）：work 材料 + 指针可解析 + 决定词 → 单件可升；与宣告门共用 ≤2/天。
  if (String(cand.material || '') === 'work' && POINTER_RE.test(value)) {
    const decision = /(决定|定了|以后|规则|必须|不许|统一|先按|按这个|改成)/.test(quote)
    if (!decision) return { ok: false, channel: null, reason: 'pointer-fail' }
    if (explicitToday >= explicitCap) return { ok: false, channel: null, reason: 'explicit-cap' }
    return { ok: true, channel: 'pointer', reason: 'pointer-once' }
  }

  // 观测门没过：boundary 走宣告门；project 走「项目决定」小门（2026-12-10 主人授权自定）：
  // 单件也收，但必须带决定词、有主语、非问句、不进跨事统计；个人类仍必须看过第二次。
  const kind = String(cand.kind ?? '')
  if (kind === 'project') {
    const projectOk = /(决定|定了|以后|规则|必须|不许|统一|先按|按这个|改成)/.test(quote) && evs.length >= 1
    if (!projectOk) return { ok: false, channel: null, reason: 'project-fail' }
    if (explicitToday >= explicitCap) return { ok: false, channel: null, reason: 'explicit-cap' }
    return { ok: true, channel: 'project', reason: 'project-once' }
  }
  if (!EXPLICIT_KINDS.includes(kind)) return { ok: false, channel: null, reason: observeFail }
  const explicitOk = EXPLICIT_WORDS.test(quote) &&
    /(我|主人)/.test(quote) &&
    evs.length >= 1
  if (!explicitOk) return { ok: false, channel: null, reason: 'explicit-fail' }
  if (explicitToday >= explicitCap) return { ok: false, channel: null, reason: 'explicit-cap' }
  return { ok: true, channel: 'explicit', reason: 'explicit-once' }
}

/** 宣告门今天已经用了几条（读 fact_struct 里 explicit=1 的当天行）。 */
export function explicitCountToday(db, day) {
  try {
    const r = db.prepare(
      `SELECT COUNT(*) n FROM fact_struct WHERE recorded_at LIKE ? AND explicit=1`,
    ).get(day + '%')
    return Number(r && r.n) || 0
  } catch { return 0 }
}

/** 升格时给记忆条目用的封顶（宣告门要压置信与注入权重）。 */
export function promoteCaps(channel) {
  if (channel === 'explicit') return { confidence: 0.6, injectWeight: 0.7, explicit: 1 }
  if (channel === 'project') return { confidence: 0.6, injectWeight: 0.7, explicit: 1, project: 1 }
  if (channel === 'pointer') return { confidence: 0.6, injectWeight: 0.7, explicit: 1, pointer: 1 }
  return { confidence: 0.8, injectWeight: 1, explicit: 0 }
}
