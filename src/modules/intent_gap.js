/**
 * 「中间那件新事」判据（2026-11-30）
 *
 * 设计：docs/功能/7-记忆统一-v2-主线/设计-动机分层与分桶-2026-11-30.md §五
 *
 * 为什么加：档差只能抓大跳（物理直接蹦到伦理，差两档），
 * 抓不住小跳（心理溜到伦理，只差一档，可中间其实还缺一层）。
 * 实测六条链只对四比六，漏的那条就是「碎片库干净」直接接根。
 *
 * 这道判据逼判官写一件事：近的做成了，紧跟着真的会发生的那件**新事**是什么。
 * 写不出、或者写出来的只是复述上句/下句，就是跳了步。
 *
 * 这里不判「链接得接不接」，只判「这中间有没有一件没写出来的事」。
 */

/** 判一跳的提示词。 */
export function buildGapPrompt(lower, upper) {
  const system = [
    '你在检查一条动机链上相邻两层之间有没有跳步。',
    '给定两句：下面那句（近的，已经做成的事）和上面那句（远的，为了什么）。',
    '',
    '请回答：下面那句做成了，紧跟着真的会发生的那一件新事是什么？',
    '',
    '那件事可以是：发生了什么、我注意到什么、我意识到什么、情况起了什么变化。',
    '不必是大事，日常的小变化就算一件事。也不要因为它「太平常」就回 null。',
    '',
    '例子（这一跳是好的一跳，中间确实有件事）：',
    '  近：主人说话时，我手上那件事停了',
    '  远：我听清了他这句到底在问什么',
    '  中间那件事：我抬起头看向他，等他把这句话说完',
    '',
    '什么时候才回 null：两句之间其实还缺一整层，你只能重复近句或远句的意思，或者两句话说的是同一件事。',
    '',
    '只回 JSON，不要解释。格式：',
    '{"mid":"那件新事（一句话）","new":true}',
    '或',
    '{"mid":null,"new":false}',
  ].join('\n')
  const text = '下面（近的）：' + String(lower || '') + '\n上面（远的）：' + String(upper || '') + '\n\n回 JSON。'
  return { system, text }
}

/**
 * 解析。返回 { mid, isNew, ok }。
 * isNew=false 表示「写不出中间那件事」→ 这一跳判跳步。
 */
export function parseGap(raw) {
  const s = String(raw || '')
  const m = s.match(/\{[\s\S]*\}/)
  if (!m) return { mid: '', isNew: false, ok: false }
  let obj = null
  try { obj = JSON.parse(m[0]) } catch { return { mid: '', isNew: false, ok: false } }
  const mid = String((obj && obj.mid) || '').trim()
  const flag = obj && obj.new
  if (!mid) return { mid: '', isNew: false, ok: true }
  return { mid, isNew: flag !== false, ok: true }
}

/** 那件事是不是只是把原话换个说法（字面高度重合 / 完全一样）。 */
export function midLooksLikeRestate(mid, lower, upper) {
  const m = String(mid || '').trim()
  if (!m) return false
  const l = String(lower || '').trim()
  const u = String(upper || '').trim()
  if (m === l || m === u) return true
  // 太短也算没写（「完成了」「做好了」这种不算一件事）
  if (Array.from(m).length < 4) return true
  return false
}

/**
 * 判一条链上每一跳中间有没有缺事。
 * @returns { ok, hops: [{ i, lower, upper, mid, isNew, restate, jump }], jumps }
 */
export async function judgeMidEvent({ complete, path, maxTokens = 300 } = {}) {
  const chain = (Array.isArray(path) ? path : []).map((x) => String(x || '').trim()).filter(Boolean)
  if (chain.length < 2) return { ok: false, reason: 'too-short', hops: [], jumps: [] }
  if (typeof complete !== 'function') return { ok: false, reason: 'no-complete', hops: [], jumps: [] }
  const hops = []
  for (let i = 0; i + 1 < chain.length; i++) {
    const lower = chain[i]
    const upper = chain[i + 1]
    const { system, text } = buildGapPrompt(lower, upper)
    let raw = ''
    try {
      raw = await complete({ system, text, maxTokens })
    } catch (e) {
      hops.push({ i: i + 1, lower, upper, mid: '', isNew: false, restate: false, jump: false, error: String((e && e.message) || e).slice(0, 40) })
      continue
    }
    const g = parseGap(raw)
    const restate = midLooksLikeRestate(g.mid, lower, upper)
    // 跳步：写不出中间那件事，或者写出来的只是复述
    const jump = !g.isNew || restate
    hops.push({ i: i + 1, lower, upper, mid: g.mid, isNew: g.isNew, restate, jump })
  }
  const jumps = hops.filter((h) => h.jump).map((h) => h.i)
  return { ok: true, hops, jumps }
}
