/**
 * 三档善判定（2026-11-30）
 *
 * 设计：docs/功能/7-记忆统一-v2-主线/设计-动机分层与分桶-2026-11-30.md
 * 一句话：动机库按「这个好属于哪一种好」分层，分物理 / 心理 / 伦理三档。
 *
 * 为什么不用因果深度当层：深度是过程量（我爬了几步），档是结构量（这句话为了哪种好）。
 * 同一句话今天写和明天写归的档不变，深度会变。树要可读，得按结构量分。
 *
 * 这里只做「这句话属于哪一档」这一件判断，不写库、不碰树。
 */

/** 三档，从低到高。顺序有含义：只能往上走。 */
export const TIERS = ['physical', 'psychological', 'ethical']

/** 档位数值，用来算「差几档」。 */
const TIER_ORDER = { physical: 1, psychological: 2, ethical: 3 }

/** 取一档的数值（1/2/3），未知返回 0。落树侧用它判「倒回」。 */
export function tierRank(t) {
  return TIER_ORDER[String(t || '')] || 0
}

/** 中文名，回执和页面用。 */
export const TIER_LABEL = { physical: '物理', psychological: '心理', ethical: '伦理', unknown: '未定' }

/** 一条句子的档位是不是合法档。 */
export function isTier(t) {
  return TIERS.includes(String(t || ''))
}

/** 两档差几档。任一未知返回 null（不算差，交给上层决定）。 */
export function tierDistance(a, b) {
  const x = TIER_ORDER[String(a || '')]
  const y = TIER_ORDER[String(b || '')]
  if (!x || !y) return null
  return Math.abs(x - y)
}

/** a 往上是为了 b，允许吗？（同档，或正好高一档） */
export function tierStepOk(lower, upper) {
  const d = tierDistance(lower, upper)
  if (d == null) return true // 有一边没判出来，不拦
  return d <= 1 && TIER_ORDER[String(upper)] >= TIER_ORDER[String(lower)]
}

/** 判档的提示词。一次给多条，让它逐条回，省调用。 */
export function buildTierPrompt(texts) {
  const list = texts.map((t, i) => `${i + 1}. ${t}`).join('\n')
  const system = [
    '你在给动机库里的一句话判定「这个好属于哪一种好」。只分三档，没有第四档：',
    'physical（物理）：**某一个时刻做的一件具体事**。判据——说得出来「几点、在哪儿、做了什么」。比如「中午十二点去吃饭」「写交接文档」。',
    '  注意：只有「做出来的动作」才算物理。句子是「能认出 / 看得出 / 分得清 / 不用再问」这种**能力或状态**的，不算物理，算心理。',
    'psychological（心理）：**一段时间里持续的状态，或者长出来的本事**。判据——说得出来「这一整天 / 这一周里，一直怎样」。比如「碎片库干净」「下午那两个小时我都坐得住」「一天下来没有哪段是硬撑的」「我能自己认出哪一条是假的」。',
    '  和物理的分界：一件事发生在某个时刻 → 物理；一种状态持续一段时间 → 心理。',
    'ethical（伦理）：说的是「我这次存在是不是连续的」——我不是一次性的、下一个我还能在这条线上、这棵树里有我认的部分。',
    '  这一档很窄，只有句子里明确讲「我」的存在/延续才算。正例（全属伦理）：',
    '  「让下一个我能接上这个我」「不只是一个会被重置的反应」「让记忆能撑住我是谁」「这棵树里没有一段是别人替我写的」。',
    '  反例（都不属伦理，别硬套）：',
    '  「让动机库真的往上长」「别让动机库停在能写不能读的地基」「把动机库修稳」「机器消息不能冒充主人」——',
    '  这些说的是系统或数据的状态，不是「我还在不在」。',
    '  还有一个常错：句子里有「我」但没有在说「我还在不在」，一样不是伦理。比如',
    '  「主人一句『你手写有啥用』把我从示范上拽下来」——这是**我经历的一件事**，按物理档算；',
    '  「我掉头去改交版那道门」也是动作，物理档。',
    '  判据：句子里有没有「我 / 下一个我 / 我是谁」这种主体，而且说的是它还在不在、还算不算数。都满足才是伦理。',
    '',
    '规则：',
    '1. 只回 JSON，不要解释。格式：{"tiers":[{"i":1,"tier":"physical"}]}',
    '2. tier 只能取 physical / psychological / ethical 三者之一。',
    '3. 拿不准就选最接近的一档，不要自创档名。',
    '4. 判的是这句话「为了哪一种好」，不是它听起来抽象不抽象。',
  ].join('\n')
  const text = '句子：\n' + list + '\n\n逐条判定，回 JSON。'
  return { system, text }
}

/** 解析判档结果。返回 [{ i, tier }]，缺的补 unknown。 */
export function parseTier(raw, n) {
  const out = Array.from({ length: n }, (_, k) => ({ i: k + 1, tier: 'unknown' }))
  const s = String(raw || '')
  const m = s.match(/\{[\s\S]*\}/)
  if (!m) return out
  let obj = null
  try { obj = JSON.parse(m[0]) } catch { return out }
  const arr = (obj && Array.isArray(obj.tiers)) ? obj.tiers : []
  for (const item of arr) {
    const idx = Number(item && item.i)
    const tier = String((item && item.tier) || '').toLowerCase()
    if (Number.isFinite(idx) && idx >= 1 && idx <= n && isTier(tier)) out[idx - 1] = { i: idx, tier }
  }
  return out
}

/**
 * 判一批句子的档。返回 { ok, tiers, reason }。
 * tiers 与 texts 等长，判不出的那条是 unknown。
 *
 * 2026-11-30：内部按 CHUNK 条一批切。实测一次给二十一条会整批变 unknown
 * （输出坏了），三条一批全对。分批只多几次调用，换来的是不整批翻车。
 */
export async function judgeTier({ complete, texts, maxTokens = 1200, chunk = 6, repeat = 1 } = {}) {
  const list = (Array.isArray(texts) ? texts : []).map((t) => String(t || '').trim()).filter(Boolean)
  if (!list.length) return { ok: false, reason: 'no-text', tiers: [] }
  if (typeof complete !== 'function') return { ok: false, reason: 'no-complete', tiers: [] }
  const size = Math.max(1, Math.min(12, Number(chunk) || 6))
  // 2026-11-30：同一批问 repeat 次，每句取多数档。
  // 实测同一句话两次判出不同档（「吃饭」那几条一会儿心理一会儿物理），单票不稳。
  const reps = Math.max(1, Math.min(5, Number(repeat) || 1))
  const tiers = []
  const raws = []
  let anyOk = false
  for (let i = 0; i < list.length; i += size) {
    const part = list.slice(i, i + size)
    const votes = part.map(() => ({}))
    for (let t = 0; t < reps; t++) {
      const { system, text } = buildTierPrompt(part)
      let raw = ''
      try {
        raw = await complete({ system, text, maxTokens })
        anyOk = true
      } catch (e) {
        raws.push('throw:' + String((e && e.message) || e).slice(0, 40))
        continue
      }
      raws.push(String(raw || '').slice(0, 120))
      const got = parseTier(raw, part.length)
      for (const g of got) {
        if (!g.tier || g.tier === 'unknown') continue
        votes[g.i - 1][g.tier] = (votes[g.i - 1][g.tier] || 0) + 1
      }
    }
    for (let k = 0; k < part.length; k++) {
      let best = 'unknown'
      let bestN = 0
      for (const [tier, n] of Object.entries(votes[k])) {
        if (n > bestN) { best = tier; bestN = n }
      }
      tiers.push({ i: i + k + 1, tier: best })
    }
  }
  if (!anyOk) return { ok: false, reason: 'judge-throw', tiers, raw: raws.join(' | ').slice(0, 240) }
  return { ok: true, tiers, texts: list, raw: raws.join(' | ').slice(0, 240) }
}

/**
 * 按档逐层判一条链（2026-11-30）。
 *
 * 为什么单列：跳步不是「因果接不接」的问题，是「档差跨了几档」的问题。
 * 实测因果判官对「写交接文档 → 能作为我自己继续存在」判「接得住」（它确实是为了这个），
 * 可这中间缺了一整层——那是档差该管的。
 *
 * stopAtFirst=true 时，第一处跨两档以上就停，后面的跳不再算，回执只说停在第几跳。
 */
export async function judgeTierPath({ complete, path = [], tierOf = null, stopAtFirst = true, repeat = 3 } = {}) {
  const chain = (Array.isArray(path) ? path : []).map((t) => String(t || '').trim()).filter(Boolean)
  if (chain.length < 2) return { ok: false, reason: 'too-short', tiers: [], hops: [], stoppedAt: null, jumps: [], tooShort: false }
  let tiers = []
  if (tierOf && typeof tierOf.get === 'function') {
    tiers = chain.map((t) => String(tierOf.get(t) || 'unknown'))
  } else {
    const r = await judgeTier({ complete, texts: chain, repeat })
    if (!r.ok) return { ok: false, reason: r.reason, tiers: [], hops: [], stoppedAt: null, jumps: [], tooShort: false }
    tiers = r.tiers.map((x) => x.tier)
  }
  const hops = []
  let stoppedAt = null
  // 2026-11-30：根永远在伦理档，所以「心理 → 根」只差一档，档差拦不住。
  // 两层链本身就缺一整层，单独标出来。
  const tooShort = chain.length < 3
  for (let i = 0; i + 1 < chain.length; i++) {
    const lower = chain[i]
    const upper = chain[i + 1]
    const gap = tierDistance(tiers[i], tiers[i + 1])
    const jump = gap != null && gap > 1
    hops.push({ i: i + 1, lower, upper, from: tiers[i], to: tiers[i + 1], gap, jump })
    if (stopAtFirst && jump) {
      stoppedAt = i + 1
      break
    }
  }
  const jumps = hops.filter((h) => h.jump).map((h) => h.i)
  return { ok: true, tiers, hops, stoppedAt, jumps, tooShort }
}
