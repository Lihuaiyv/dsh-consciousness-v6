/**
 * 事实的忘口级联（W8-5）
 *
 * 口径：地基 §8。
 *   - 支撑碎片**全被藏** → 事实被藏
 *   - 部分被藏 → 事实在，quote 脱敏
 *   - 无 support 的老事实 → 不许被 HIDE，只封口（leave）
 * 纯函数：不查库、不改库；忘记集合由调用方（visibility）传入。
 */
export const MASKED_QUOTE = '（原话已藏）'

export function planForget({ supports = [], forgotten = new Set() } = {}) {
  const list = Array.isArray(supports) ? supports.filter(Boolean) : []
  if (!list.length) return { action: 'leave', reason: 'no-support' }
  const hidden = list.filter((s) => forgotten.has(String(s.fragment_id)))
  if (hidden.length === list.length) return { action: 'hide', reason: 'all-hidden' }
  if (hidden.length > 0) {
    return { action: 'mask', reason: 'partial', masked: hidden.map((s) => String(s.fragment_id)) }
  }
  return { action: 'keep', reason: 'none-hidden' }
}

/** 部分被藏时只脱敏这些 quote；没被藏的原样返回。 */
export function maskQuotes(supports = [], forgotten = new Set()) {
  return (Array.isArray(supports) ? supports : []).map((s) => ({
    ...s,
    quote: forgotten.has(String(s.fragment_id)) ? MASKED_QUOTE : s.quote,
  }))
}
