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

/** 取一档的数值（1/2/3），未知返回 0。挂树侧用它判「倒回」。 */
export function tierRank(t) {
  return TIER_ORDER[String(t || '')] || 0
}

/** 中文名，回执和页面用。 */
export const TIER_LABEL = { physical: '物理', psychological: '心理', ethical: '伦理', unknown: '未定' }

/** 一条句子的档位是不是合法档。 */
export function isTier(t) {
  return TIERS.includes(String(t || ''))
}

/**
 * 伦理档的规则兜底（2026-12-02）。
 *
 * 为什么加：模型对「伦理」这档不稳——宿主通道 50 次只给 3 次，本地 14B 给 5 条里两条明显误判
 * （「伦理层要靠判层改」「下一次交版就能看见拦」都是要做的动作）。所以伦理档不能只听模型的：
 * 句子里得真有「还在不在」的话，否则一律降档。
 *
 * 判据照设计文档：说的是「我这次存在是不是连续的」。
 *   - 强信号（存在/接上/撑住/重置/还在/连续/我是谁/下一个我/不算数）→ 保留 ethical
 *   - 只是有「我」但说的是经历的一件事 → 降档（有动作词给 physical，没有给 psychological）
 */
// 2026-12-03：原来这里有两张关键词表（强存在信号 / 动作词），用来给判官的档「纠偏」。
// 主人定：判官只判过不过、只能打回，不要降级不降级——两张表已删。
export function guardTier(text, tier) {
  // 2026-12-03（主人定）：不要降级不降级——判官判成什么就是什么，它只判过不过、只能打回。
  // 原来这里拿一张关键词表改档：一句好伦理话没踩到那几组词就被悄悄降成心理，
  // 三层永远凑不齐、树挂不上，报错还只说「还缺伦理」，比不判更坑。
  return String(tier || '')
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

/**
 * 上推链的档序判定（2026-12-02）。挂树（landPathCore）和提交闸（actions）共用这一份，别各写一套。
 *
 * seq 是「远→近」（topDown）的数组，每项 { tier, root, fresh }：
 *   tier  这一段的档（可能空 / unknown）；
 *   root  这一段是终极那句；
 *   fresh 这一版新交的段（旧段是库里已有的，只参与比较，不要求判过）。
 * 规则（设计-动机分层与分桶 §二）：
 *   1. 新段必须判过档（不是 unknown / 空），否则 tier-unjudged——没判过不许往上推；
 *   2. 相邻两段差 ≥2 档 → tier-jump（物理不能直接到伦理）；
 *   3. 往下不能倒回：远段档必须 ≥ 近段档 → tier-backward；
 *   4. 同档最多 maxPer 层 → tier-stack（物理层写 1~3 层，第四层要先跨档）；
 *   5. wantRoot 时三档各至少一层才许挂树 → tier-incomplete。根自己不算任何一档的层。
 * 旧段没判出来只是把比较断开，不拿两边隔空比（那会把没判的链误判成跳档）。
 */
export function climbTierVerdict(seq, { maxPer = 3, wantRoot = false } = {}) {
  const list = Array.isArray(seq) ? seq : []
  let prev = null
  let prevRoot = false
  let sameRun = 0
  for (let i = 0; i < list.length; i++) {
    const s = list[i] || {}
    const t = String(s.tier || '')
    // 2026-12-02：终极那句是固定最高的终结层，不是一层。
    // 它自己的判档一律不用：不参与跳档 / 倒回 / 同档计数，也不许它顶替伦理层
    // （缺伦理由下面 wantRoot 的 incomplete 抓，不靠它的档）。
    if (s.root) {
      prev = null
      prevRoot = true
      sameRun = 0
      continue
    }
    if (!isTier(t)) {
      if (s.fresh && !s.root) return { ok: false, reason: 'tier-unjudged', at: i }
      prev = null
      prevRoot = false
      sameRun = 0
      continue
    }
    if (prev) {
      const d = tierDistance(prev, t)
      if (d != null && d > 1) return { ok: false, reason: 'tier-jump', at: i }
      if (tierRank(t) > tierRank(prev)) return { ok: false, reason: 'tier-backward', at: i }
      if (d === 0 && !s.root && !prevRoot) {
        sameRun++
        // sameRun 是同档的边数；maxPer 层 = maxPer-1 条边，第 maxPer 条边就是第 maxPer+1 层。
        if (sameRun >= maxPer) return { ok: false, reason: 'tier-stack', at: i }
      } else {
        sameRun = 0
      }
    }
    prev = t
    prevRoot = !!s.root
  }
  if (wantRoot) {
    const have = new Set(list.filter((s) => s && !s.root && isTier(String(s.tier || ''))).map((s) => String(s.tier)))
    const missing = TIERS.filter((t) => !have.has(t))
    if (missing.length) return { ok: false, reason: 'tier-incomplete', missing }
  }
  return { ok: true }
}

/**
 * 每一层「要写成什么样」的写作要求（2026-12-02）。
 *
 * 给写的人看的那一份：**档名给、判据给，例子一个不给**（主人 12-02：档名不是答案，会照抄的是例子）。
 * 判据要能对着自己的句子核，不是靠感觉；判官那边才带正例反例（buildTierPrompt）。
 * index：0 物理层、1 心理层、2 伦理层、3 该挂终点了。
 */
export const LAYER_BRIEF = Object.freeze([
  // 2026-12-03（主人）：这是目的链、动机链。每一层写的都是「为了什么」，不是「做了什么」。
  // 每层都要交代两件事：这一层是什么目的，以及上一句是不是为了它才做的（上推）。
  '第一层 · 物理层：最近的那一层目的——这件事是为了什么具体的东西能成。判据：读出来是「为了 X」，不是「做了 X」。',
  '第二层 · 心理层：比它更大一层的目的——为了整件事能立起来、成为一段能自己转的东西。判据：上一句得是为了它才做的，它比上一句远一层。',
  '第三层 · 伦理层：最远的那层目的——我还在不在、还算不算数、下一个我接不接得上。判据：上一句得是为了它才做的，主语是「我」。',
  '三层写完了：这一版只交「最顶上那层 + 最上面那句固定的终点」，不带新层。',
])

/** 取第 index 层的写作要求；超出范围按最后一层算。 */
export function layerBriefOf(index) {
  const i = Math.max(0, Math.min(LAYER_BRIEF.length - 1, Number(index) || 0))
  return LAYER_BRIEF[i]
}

/** 一条链（任意顺序）三档是不是齐了；根不算。 */
export function tiersComplete(tiers) {
  const have = new Set((Array.isArray(tiers) ? tiers : []).map((t) => String(t || '')).filter(isTier))
  return TIERS.every((t) => have.has(t))
}

/**
 * 四层形状（2026-12-02，主人原话）：
 * 一层一层往上推：物理层 → 心理层 → 伦理层 → 终结层；终结层固定、给定，不写。
 * 每层必须写，层内 1~3 条随意。
 *
 * 入参是「叶子→顶」的档序列（跟 tiersUpFrom 的顺序一致）：['physical','physical','psychological','ethical']。
 * 返回 { ok } 或 { ok:false, reason, layer, at }：
 *   layer-unknown   有认不出的档
 *   layer-backward  往下倒了
 *   layer-jump      跳层（相邻两层差两档）
 *   layer-empty     某一层一条都没有
 *   layer-too-many  某一层超过 3 条
 */
export function layerShapeVerdict(tiers, { maxPer = 3 } = {}) {
  const list = (Array.isArray(tiers) ? tiers : []).map((t) => String(t || '').trim())
  const count = { physical: 0, psychological: 0, ethical: 0 }
  let last = -1
  for (let i = 0; i < list.length; i++) {
    const t = list[i]
    const idx = TIERS.indexOf(t)
    if (idx < 0) return { ok: false, reason: 'layer-unknown', at: i }
    if (last >= 0 && idx < last) return { ok: false, reason: 'layer-backward', at: i }
    if (last >= 0 && idx > last + 1) return { ok: false, reason: 'layer-jump', at: i }
    last = idx
    count[t]++
  }
  for (const t of TIERS) {
    if (!count[t]) return { ok: false, reason: 'layer-empty', layer: t }
    if (count[t] > Math.max(1, Number(maxPer) || 3)) return { ok: false, reason: 'layer-too-many', layer: t }
  }
  return { ok: true }
}

/**
 * 后补写档的逐段取舍（2026-12-02）。
 *
 * 为什么拆出来：原来后补块里判档「回头」（心理→物理→心理）就把整条链的档全丢掉，
 * 真库这一条丢了 25%（166 条），那些节点永远上不去。
 * 现在 partial=true 时只把接不上的那几段留空，别的照写；接不上的段不推翻前面已写的。
 * partial=false 保留旧行为（整条不写），要回退就关它。
 *
 * tiers 是近→远（跟 judgeTierPath 返回同序）。返回 { tiers, dropped } 或 { tiers: null, skipped }。
 */
export function pickBackfillTiers(tiers, { partial = true } = {}) {
  const src = (Array.isArray(tiers) ? tiers : []).map((t) => {
    const s = String(t || '')
    return (s === 'unknown' || s === '') ? null : s
  })
  if (!partial) {
    for (let k = 1; k < src.length; k++) {
      const lo = tierRank(src[k - 1])
      const up = tierRank(src[k])
      if (Number.isFinite(lo) && Number.isFinite(up) && (up < lo || up - lo > 1)) return { tiers: null, skipped: 'tier-order' }
    }
    return { tiers: src, dropped: [] }
  }
  const out = src.slice()
  const dropped = []
  let lastRank = 0
  for (let k = 0; k < out.length; k++) {
    const rk = tierRank(out[k])
    if (!rk) continue // 未判出的段跳过，不打断后面
    if (lastRank && (rk < lastRank || rk - lastRank > 1)) {
      dropped.push(k)
      out[k] = null
      continue
    }
    lastRank = rk
  }
  return { tiers: out, dropped }
}

/** 判档的提示词。一次给多条，让它逐条回，省调用。 */
export function buildTierPrompt(texts) {
  const list = texts.map((t, i) => `${i + 1}. ${t}`).join('\n')
  const system = [
    // 2026-12-03（主人）：这是动机库，判的是「为了什么」，不是「做了什么」。
    // 三层问的都是目的，而且下一层要是上一层的上推。判据里不带例子，免得照着套。
    '你在给动机库里的一句话判定「它是哪一层的目的」。只分三档，没有第四档：',
    'physical（物理）：最近的那一层目的。判据：读出来是「为了什么」，不是「做了什么」。',
    'psychological（心理）：比它更大一层的目的。判据：上一句是为了它才做的，它比上一句远一层。',
    'ethical（伦理）：最远的那层目的。判据：上一句是为了它才做的，主语是「我」——说的是我还在不在、还算不算数、下一个我接不接得上。',
    '这一档很窄：句子里要有「我 / 下一个我 / 我是谁」，而且说的是它还在不在、还算不算数；只是出现「我」这个字不算。',
    '',
    '还要判一件事：这句是不是上一句的上推（上一句是为了这句才做的）。',
    '',
    '规则：',
    '1. 只回 JSON，不要解释。格式：{"tiers":[{"i":1,"tier":"physical"}]}',
    '2. tier 只能取 physical / psychological / ethical 三者之一。',
    '3. 拿不准就选最接近的一档，不要自创档名。',
    '4. 判的是这句话「为了哪一种目的」，不是它听起来抽象不抽象。',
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
/**
 * 三个逐层判官（2026-12-03，主人定）：物理、心理、伦理各自一个，只回答「是/不是」+ 一句为什么不是。
 * 不再让一个判官三选一——那样它会犹豫、会判错，还报「这一层够了」这种绕人的话。
 */
export const TIER_JUDGE_BRIEF = {
  // 2026-12-03（主人）：这是目的链、动机链，不是记录链。每一层问的都是「为了什么」，
  // 不许问时间地点，也不许把「做了什么」当上一层。判据里不带例子，免得照着套。
  physical: '物理层：最近的那一层目的——这件事是为了什么具体的东西能成。判据：读出来是「为了什么」，不是「做了什么」。只问目的。',
  psychological: '心理层：比它更大一层的目的——为了整件事能立起来、成为一段能自己转的东西。判据：上一句是为了它才做的，它比上一句远一层。只问目的。',
  ethical: '伦理层：最远的那层目的——我还在不在、还算不算数、下一个我接不接得上。判据：上一句是为了它才做的，主语是「我」。',
}

export async function judgeIsTier({ complete, text, tier, maxTokens = 600 } = {}) {
  const brief = TIER_JUDGE_BRIEF[String(tier || '')]
  if (!brief) return { ok: false, reason: 'unknown-tier', yes: false, why: '' }
  const s = String(text || '').trim()
  if (!s) return { ok: false, reason: 'no-text', yes: false, why: '' }
  if (typeof complete !== 'function') return { ok: false, reason: 'no-complete', yes: false, why: '' }
  let raw = ''
  let lastErr = null
  // 2026-12-03（主人）：判官抛错不能一次就打回——重试三次，三次都不行才算叫不动。
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      raw = await complete({
        system: '你只回答两行。第一行：是 或 不是。第二行：一句为什么（二十个字以内）。不要别的。',
        text: '这句话，是不是「' + brief + '」？\n句子：' + s,
        maxTokens,
      })
      lastErr = null
      break
    } catch (e) {
      lastErr = e
    }
  }
  if (lastErr) return { ok: false, reason: 'judge-throw', yes: false, why: String((lastErr && lastErr.message) || lastErr).slice(0, 40) }
  const lines = String(raw || '').split('\n').map((x) => x.trim()).filter(Boolean)
  const first = lines[0] || ''
  // 2026-12-03（主人）：真模型不会乖乖只写「是」两个字，会写「是的」「这句话是物理层」「答案：是」。
  // 只认第一个字太死，真机上就是这样一句也落不下。改成：先看第一行整句里的意思，再退到全文。
  const head = first.slice(0, 40)
  const whole = lines.slice(0, 2).join(' ').slice(0, 60)
  const negRe = /不是|不算|不对|不属于|否/
  const posRe = /是|对|算|属于/
  let no = negRe.test(head) || /^(no|n|false)\b/i.test(head)
  let yes = false
  if (!no) yes = posRe.test(head) || /^(yes|y|true)\b/i.test(head)
  if (!no && !yes) {
    no = negRe.test(whole)
    if (!no) yes = posRe.test(whole)
  }
  const why = String(lines[1] || '').replace(/^理由[:：]\s*/, '').trim()
  if (!yes && !no) return { ok: false, reason: 'no-answer', yes: false, why }
  return { ok: true, yes, why }
}

/**
 * 2026-12-03（主人）：链上每一句都必须是上一句的上推——一层里的 1-3 句之间也一样。
 * 判官只答是/不是，加一句为什么；答不清楚也算没过。
 */
export async function judgeIsUp({ complete, from, to, maxTokens = 600 } = {}) {
  const a = String(from || '').trim()
  const b = String(to || '').trim()
  if (!a || !b) return { ok: false, reason: 'no-text', yes: false, why: '' }
  if (typeof complete !== 'function') return { ok: false, reason: 'no-complete', yes: false, why: '' }
  let raw = ''
  let lastUpErr = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      raw = await complete({
        system: '你只回答两行。第一行：是 或 不是。第二行：一句为什么（二十个字以内）。不要别的。',
        text: '上一句：「' + a + '」\n下一句：「' + b + '」\n下一句是不是上一句的上推——也就是说，上一句是为了下一句才做的？',
        maxTokens,
      })
      lastUpErr = null
      break
    } catch (e) {
      lastUpErr = e
    }
  }
  if (lastUpErr) return { ok: false, reason: 'judge-throw', yes: false, why: String((lastUpErr && lastUpErr.message) || lastUpErr).slice(0, 40) }
  const lines = String(raw || '').split('\n').map((x) => x.trim()).filter(Boolean)
  const first = lines[0] || ''
  const head = first.slice(0, 40)
  const whole = lines.slice(0, 2).join(' ').slice(0, 60)
  const negRe = /不是|不算|不对|不属于|否/
  const posRe = /是|对|算|属于/
  let no = negRe.test(head) || /^(no|n|false)\b/i.test(head)
  let yes = false
  if (!no) yes = posRe.test(head) || /^(yes|y|true)\b/i.test(head)
  if (!no && !yes) {
    no = negRe.test(whole)
    if (!no) yes = posRe.test(whole)
  }
  const why = String(lines[1] || '').replace(/^理由[:：]\s*/, '').trim()
  if (!yes && !no) return { ok: false, reason: 'no-answer', yes: false, why }
  return { ok: true, yes, why }
}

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
        // 2026-12-02：伦理档过一遍规则兜底再计票，模型说漏的拉回来，说错的降下去。
        const fixed = guardTier(part[g.i - 1], g.tier)
        votes[g.i - 1][fixed] = (votes[g.i - 1][fixed] || 0) + 1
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
  // 2026-12-02：根是固定最高的终结层、不算一层——这里只做回执里的跳档提示，
  // 真正的闸在 climbTierVerdict（它跳过根，缺层由 wantRoot 抓）。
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
