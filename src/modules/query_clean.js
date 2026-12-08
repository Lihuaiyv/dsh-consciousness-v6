/**
 * 读口 · 入口清洗（W1-2）。
 * 2026-12-07：近 14 天 370/4837 次检索把「轮尾提醒」当查询词（M-20）；
 * 这里把宿主提醒、system-reminder、引用块、机器话行从查询里去掉，只留人话。
 */
export function cleanQuery(text) {
  let s = String(text == null ? '' : text)
  if (!s) return ''
  // 引用块：markdown 的 > 开头
  s = s.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n')
  // 轮尾提醒（整块，含括号中的多行）
  s = s.replace(/（轮尾提醒[\s\S]*?）/g, ' ')
  // 宿主 system-reminder 块
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
  // 时间戳 / 取样行
  s = s.replace(/Time sampled[^\n]*/gi, ' ')
  // 机器话行：<goal_…> / <dsh-…> / [dsh-…]
  s = s.split('\n').filter((l) => !/^\s*</.test(l) && !/^\s*\[dsh-/.test(l)).join('\n')
  return s.replace(/\s+/g, ' ').trim().slice(0, 300)
}
