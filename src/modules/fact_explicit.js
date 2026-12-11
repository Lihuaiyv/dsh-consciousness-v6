// 显式记忆入口（M-3 / L-1）：零模型规则，只认「明说记住」的句子；quote 取原句逐字，不由模型改写。
// 2026-12-11 收紧：按句切、只认句首（允许「好的，」这类 ≤4 字前衬）、单句 ≤60 字、拒列表/文档片段。
export const EXPLICIT_VERBS = /(记住|记一下|别忘了|以后都|以后别|以后所有|再也不|不再|不许|必须|只能)/
export const QUESTION_RE = /[？?吗呢么嘛]\s*$/

const TASK_PREFIX = /^(记住|记一下|别忘了)/
const TASK_WORDS = /(交|发|跑|提交|明天|帮我|查|改|删|写|测试|部署|门禁|文档|邮件|报告)/

/**
 * @returns {{ok:true, quote:string, kind_hint:'boundary', via:'explicit'} | {ok:false, reason:string}}
 */
export function matchExplicit(text) {
  const t = String(text ?? '').trim()
  if (!t) return { ok: false, reason: 'empty' }
  // v3（2026-12-11 真人审后）：只认「整条消息就是一句」。
  // 真库 14 天 40 条命中里，只有 3 条像该记的规则；其余是长消息里的讨论/任务口令/文档原文
  // （「必须…」「只能…」在工程对话里遍地都是，靠句首卡不住）。长了就不是「明说记住」，宁可空。
  const sentences = t.split(/(?<=[。！？!?；;])|\n/).map((s) => s.trim()).filter(Boolean)
  if (sentences.length !== 1) return { ok: false, reason: 'multi-sentence' }
  // 逐句找「句首的显式动词」。
  for (const raw of sentences) {
    const sent = raw.trim()
    if (!sent || sent.length < 4 || sent.length > 60) continue
    if (/[*#）)|]|^\d+[.、]|^-/.test(sent)) continue
    const at = sent.search(EXPLICIT_VERBS)
    if (at < 0 || at > 6) continue
    const quote = sent.slice(at)
    if (QUESTION_RE.test(quote)) continue
    if (TASK_PREFIX.test(quote) && TASK_WORDS.test(quote)) continue
    return { ok: true, quote, kind_hint: 'boundary', via: 'explicit' }
  }
  return { ok: false, reason: 'no-sentence-verb' }
}
