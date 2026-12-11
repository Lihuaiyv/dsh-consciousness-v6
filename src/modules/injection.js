/**
 * 注入拼装（W3-4 两壳合一，2026-12-08）
 *
 * 为什么抽这一层：网页壳（index.js 的 consciousnessBlock）和外部通道（features.js 的 chatReply：
 * /chat、微信、QQ）各自拼提示词，各自的「取数 → 拼装 → 收口」散在两处：
 *   - 网页壳最后走 clampInjection(token 预算, 单开 feelguide)；
 *   - chatReply 原来先自己 recall/softRecall/asof，再用 clampContextBlock(字符上限) 一刀截。
 * 结果同一个 ctx（同一句问话、同一份召回）在两条路上出来的注入块不一样，预算也不是一张表。
 *
 * 现在：
 *   - buildContextBlock / attachContextBlock 在本模块（网页与外部通道共用同一个 builder）；
 *   - buildInjection(ctx, channel) 把 eventLine / backLine / 人格包拆成行，统一走 finishInjection
 *     （token 预算 + 单开额度），两条通道只差「谁取数」，不再差「怎么收口」；
 *   - finishInjection 是收口的唯一入口（实现在 modules/pack.js）。
 */
import { clampInjection, finishInjection } from './pack.js'
import { budgetOf as injectBudgetOf } from './inject_budget.js'
import { getParam } from '../kernel.js'
import { localDay } from '../db.js'
import { factLinesForInjection } from './fact_read.js'
// 2026-12-11（W10）：动机读口「这一阵」——不常驻，只在点到/真变时出一行，一天一次。
import { pickMotiveLine } from './motive_read.js'

let contextBlockGetter = null

/** 挂上「完整人格包」的构建器（index.js 在加载时挂 consciousnessBlock）。 */
export function attachContextBlock(fn) {
  contextBlockGetter = typeof fn === 'function' ? fn : null
}

export function buildContextBlock(db, aid, opts) {
  try { return contextBlockGetter ? String(contextBlockGetter(db, aid, opts) || '') : '' } catch { return '' }
}

/** 按字预算截断（只在没有 token 收口的旧调用里兜底；两壳合一后生产路径不再用）。 */
export function clampContextBlock(s, max) {
  const t = String(s || '')
  if (!t || !max || t.length <= max) return t
  return t.slice(0, Math.max(0, max - 16)) + '\n…（上下文按预算截断）'
}

/**
 * 两壳共用的注入拼装。
 *
 * ctx：
 *   text            这一句问话（交给 builder 做「当下这句话」相关的取数/三观）
 *   recall          取到的记忆条目（外部通道由调用方先取；网页壳在 consciousnessBlock 内部取）
 *   audience        'owner' | 'stranger'
 *   conversationId  会话键（动机读口只认本会话）
 *   sessionId       会话键（presence/feel 只认这一段；外部通道用 conversationId 兜底）
 *   extraLines      额外行（eventLine / backLine）。**由 builder 在同一次收口里一起裁**，
 *                   不再在外面二次 clamp——否则外层一超预算就把内层已记账的行丢掉（P0）。
 *   budget          token 预算；不给就用注入预算表（memory.inject.budget）
 *   reserved        单开额度的 key（默认 feelguide）
 *
 * 返回：{ text, tokens, budget, cut, kept, dropped, channel }
 * 生产路径（builder 已挂）只有一次收口；同 ctx 不管 channel 是 web 还是 chat，text 都一样。
 */
export function buildInjection(db, aid, ctx = {}, channel = 'web') {
  const text = String(ctx.text || '')
  const recall = Array.isArray(ctx.recall) ? ctx.recall : []
  const extraLines = Array.isArray(ctx.extraLines) ? ctx.extraLines.slice() : []
  // W8-4（2026-12-10）：事实副句接入。默认关；主位不明时 factLinesForInjection 自己也返回空，
  // 所以没改调用方之前行为不变（先接线、再逐个调用方给主位）。
  try {
    if (String(getParam(db, aid, 'memory.facts.v2') || 'off') === 'on') {
      const touch = String(getParam(db, aid, 'memory.facts.touch') || 'off') === 'on'
      extraLines.push(...factLinesForInjection(db, aid, ctx, { touch }))
    }
  } catch { /* 开关读不到就当关 */ }
  // W10：动机读口。不常驻——没点到、没变化就不出；出也只出一天一次。
  try {
    const m = pickMotiveLine(db, aid, localDay(new Date()), { query: text })
    if (m && m.enabled) extraLines.push({ text: m.line, key: 'motive' })
  } catch { /* 读口失败不影响注入 */ }
  const budget = Number(ctx.budget) > 0 ? Number(ctx.budget) : injectBudgetOf(db, aid, 'memory')
  const body = buildContextBlock(db, aid, {
    recall,
    audience: ctx.audience || 'owner',
    text,
    conversationId: ctx.conversationId ? String(ctx.conversationId) : null,
    sessionId: ctx.sessionId ? String(ctx.sessionId) : (ctx.conversationId ? String(ctx.conversationId) : null),
    extraLines,
    // 2026-12-08（复查）：预算一路传给 builder，让它按同一个数收口；外层只做兜底校验。
    budget,
  })
  if (body) {
    // builder 已经把 extraLines 收进去、内层的 kept/记账都生效了。
    // 2026-12-08（W3 审查 P0-1）：超预算时截尾，但**不丢 extraLines**——被截掉的行补回末尾；
    // 以前直接按 budget 截尾，eventLine/backLine 恰好在末尾，被吃掉的行偏偏是「已记过账」的那两行。
    const tokens = Math.ceil(String(body).length / 2)
    if (tokens > budget) {
      const raw = String(body)
      let cut = raw.slice(0, Math.max(0, budget * 2 - 1)).replace(/\s+$/, '')
      // extraLines 在生产路径是 { text, key }。String(对象) 是「[object Object]」，
      // 既对不上正文里的那一行，join 进去也会把这串字写进提示词。
      const lineText = (l) => (typeof l === 'string' ? l : String((l && l.text) || '')).trim()
      const keptLines = new Set(cut.split('\n'))
      const lost = extraLines.map(lineText).filter((l) => l && !keptLines.has(l))
      if (lost.length) cut += '\n' + lost.join('\n')
      const outText = cut + '…'
      return { text: outText, tokens: Math.ceil(outText.length / 2), budget, cut: true, kept: null, dropped: lost.length ? [] : ['outer-truncate'], channel }
    }
    return { text: body, tokens, budget, cut: false, kept: null, dropped: [], channel }
  }
  // 兜底：没有挂 builder（测试 / 初始化阶段）才把 extraLines 拆行自己收一次。
  const lines = [...extraLines]
  const packed = finishInjection(lines, budget, ctx.reserved || ['feelguide'])
  return {
    text: packed.text,
    tokens: Number(packed.tokens) || 0,
    budget,
    cut: String(packed.text || '').length < lines.join('\n').length,
    kept: packed.kept,
    dropped: packed.dropped,
    channel,
  }
}

export { finishInjection, clampInjection }
