/**
 * 上推判官（2026-11-29 第三版）。
 *
 * 为什么改成逐格判：宿主模型不声明 none 档位，`reasoningEffort:'none'` 会被静默摘掉、
 * 回落到 high，六次调用里五次把 6000 额度全烧在思考上、正文为空。整条路径一次判，
 * 输入越长它想得越久。所以改成「一对相邻层判一次」：每次只喂两句话，它没那么多可想的。
 *
 * 一次调用判四样（判相邻两层）：
 *   verdict：删掉上面那层，下面那件还成不成立 → upgrade / flat / unclear
 *   kind：这层写的是目的还是做法 → end / means / unclear（判的是上面那层）
 *   advance：删掉它，这条路会更难走到底吗 → yes / no / unclear
 *   gap：这两句之间是不是跳太大、中间还该有一层 → yes / no / unclear
 *        （2026-11-29 加：之前只查「有没有升级」，跳步没人拦，
 *         结果一路从「把判官做成三路都能判」直接跨到「能作为我自己继续存在」。）
 */

const VERDICTS = ['upgrade', 'flat', 'unclear']
const KINDS = ['end', 'means', 'unclear']
const ADVANCES = ['yes', 'no', 'unclear']
const GAPS = ['yes', 'no', 'unclear']

function norm(v, list) {
  const s = String(v || '').trim().toLowerCase()
  return list.includes(s) ? s : 'unclear'
}

/** 一对相邻层的提示词（纯函数）。upper 在上面（更远），lower 在下面（更近）。 */
const textOf = (x) => String(typeof x === 'string' ? x : ((x && x.text) || '')).trim()

/** 一段文字（对象或纯字符串都认）。空的就是空。 */
export function segText(x) { return textOf(x) }

export function buildPairPrompt(lower, upper) {
  const lo = textOf(lower).slice(0, 60)
  const up = textOf(upper).slice(0, 60)
  const system = [
    '你是判官，只判下面这两句话之间的关系，别的事一概不管。',
    '',
    '下面那句（近）：' + lo,
    '上面那句（远）：' + up,
    '',
    '判四样，每样都要给：',
    '1) verdict：上面那句，是不是下面那句「做成之后的结果」？',
    '   是更远的结果（下面做成了，才谈得上它）→ upgrade；',
    '   只是同一件事换个说法、加修饰、复述 → flat。',
    '   注意：不要用「删掉上面那句，下面还能不能照做」来判——具体的事删了目的都还能照做，那不算 flat。',
    '2) kind：「上面那句」写的是为了什么（end），还是怎么做（means，写代码/写提示词/跑一遍这种动作）？',
    '   越往上越该是 end；上面还写着怎么做，就是顺序倒了。',
    '3) advance：删掉「上面那句」，这条路会更难走到底吗？会 → yes，不会 → no。',
    '4) gap：从「下面那句」走到「上面那句」，中间是不是还该有一层（跳得太大）？',
    '   该有 → yes；本来就只差一步 → no。',
    '   判 yes 时要在 answer 里写出你心里那一层的原话（不超过 20 字），那是它缺的那层。',
    '',
    '判 flat 或判 no 都要说得出具体坏在哪；说不出来就照 flat / no 判。不恭维，不替它找理由。',
    '只输出一行 JSON，不要代码块，不要解释：',
    '{"verdict":"upgrade|flat|unclear","why":"不超过20字","kind":"end|means|unclear","advance":"yes|no|unclear","gap":"yes|no|unclear","answer":"gap 判 yes 时中间那层的一句话"}',
  ].join('\n')
  const text = '判这一对：'
  return { system, text }
}

/** 解析一格（纯函数）。 */
export function parseLayer(raw) {
  if (/"overlap"\s*:/.test(String(raw || ''))) return { ok: false, reason: 'judge-fallback-model' }
  const txt = String(raw || '')
  const i = txt.indexOf('{')
  const j = txt.lastIndexOf('}')
  if (i < 0 || j <= i) return { ok: false, reason: 'judge-no-json' }
  let obj = null
  try { obj = JSON.parse(txt.slice(i, j + 1)) } catch { return { ok: false, reason: 'judge-bad-json' } }
  if (!obj || typeof obj !== 'object' || !obj.verdict) return { ok: false, reason: 'judge-no-verdict' }
  return {
    ok: true,
    layer: {
      verdict: norm(obj.verdict, VERDICTS),
      why: String(obj.why || '').slice(0, 40),
      kind: norm(obj.kind, KINDS),
      advance: norm(obj.advance, ADVANCES),
      gap: norm(obj.gap, GAPS),
      answer: String(obj.answer || '').slice(0, 40),
    },
  }
}

/** 把几格合成一次判决（纯函数，方便单测）。 */
export function foldLayers(layers) {
  const out = layers.map((x, k) => ({ i: k + 1, ...x }))
  const gaps = out.filter((x) => x.gap === 'yes')
  return {
    ok: true,
    layers: out,
    flat: out.filter((x) => x.verdict === 'flat').map((x) => x.i),
    means: out.filter((x) => x.kind === 'means').map((x) => x.i),
    stagnant: out.filter((x) => x.advance === 'no').map((x) => x.i),
    gaps: gaps.map((x) => x.i),
    // 缺的那一层原话，给主人看；没给就留空，不替它编。
    missing: gaps.map((x) => String(x.answer || '').trim()).filter(Boolean),
    unclear: out.filter((x) => x.verdict === 'unclear').map((x) => x.i),
  }
}

/**
 * 判一版路径：逐格调用。complete 由调用方给（`(req) => m.complete(req)`）。
 * 任何一格判不出来就整笔失败（打回不能靠猜）。
 */
export async function judgeClimb({ complete, path = [], maxTokens = 1500 } = {}) {
  if (typeof complete !== 'function') return { ok: false, reason: 'judge-no-model' }
  const raw = Array.isArray(path) ? path : []
  // 2026-11-29：以前传纯字符串的路径会让提示词里两句话都空，判官照样返回 flat/gap——凭空判。
  // 现在只要有一段文字为空，整笔就失败，宁可判不了也不许编。
  for (let k = 0; k < raw.length; k++) {
    if (!textOf(raw[k])) return { ok: false, reason: 'judge-empty-layer@' + (k + 1) }
  }
  const segs = raw.filter((s) => textOf(s))
  const pairs = Math.max(0, segs.length - 1)
  if (pairs < 1) return { ok: false, reason: 'judge-not-enough-layers' }
  const layers = []
  const raws = []
  for (let k = 0; k < pairs; k++) {
    const { system, text } = buildPairPrompt(segs[k], segs[k + 1])
    let raw = ''
    try {
      raw = await complete({ system, text, maxTokens })
    } catch (e) {
      return { ok: false, reason: 'judge-throw:' + String((e && e.message) || e).slice(0, 60), raw: raws.join(' | ').slice(0, 240), layers: [] }
    }
    raws.push(String(raw || ''))
    const one = parseLayer(raw)
    if (!one.ok) return { ok: false, reason: one.reason + '@' + (k + 1), raw: raws.join(' | ').slice(0, 240), layers: [] }
    layers.push(one.layer)
  }
  return { ...foldLayers(layers), raw: raws.join(' | ').slice(0, 240) }
}

/**
 * 判官点名之后，下一版还拿原样那层交吗？（纯函数，好测）
 * block: { layers: [{ i, text }], texts: [...], why }
 * 返回命中的那几层：没命中就是空数组。
 */
export function judgeBlockHit(block, pathTexts) {
  const now = (Array.isArray(pathTexts) ? pathTexts : []).map((t) => String(t || '').trim())
  if (!block || !Array.isArray(block.layers) || !block.layers.length) return []
  const hits = []
  for (const l of block.layers) {
    const t = String((l && l.text) || '').trim()
    if (!t) continue
    if (now.includes(t)) hits.push({ i: l.i, text: t })
  }
  return hits
}
