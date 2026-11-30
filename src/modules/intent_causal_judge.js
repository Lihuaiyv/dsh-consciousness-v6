/**
 * 因果促成影子判官（2026-11-29）· 只记账、不拦真提交。
 *
 * 判法：两层都给，只问一句「近的那件做成了，远的那件会不会因此变得更可能」。
 * 为什么不是盲写：实验 1 里盲写拿字面比，把「背完这一章题 → 期末考能过」也判断，假阴性 100%。
 * 为什么不是「像不像升级」：形状能靠措辞糊过去，因果促成糊不过去——它得说得出中间那一步。
 *
 * yes 不算完：bridge（中间那一步）必须是真机制；拿两句的原文换词拼一遍，就降成 no。
 * 这是实验 2 露出的毛病（「删掉父边减少层级」是同义反复，不是中间机制）。
 */

const RELS = ['yes', 'no', 'unclear']
const textOf = (x) => String(typeof x === 'string' ? x : ((x && x.text) || '')).trim()

export function segText(x) { return textOf(x) }

const BARE = /[\s，。、；：""''！？,.!?…—·（）()《》【】<>「」『』]/g
const bare = (s) => String(s || '').replace(BARE, '')

/** 一对相邻层的提示词（纯函数）。upper 在上面（更远），lower 在下面（更近）。scene 可选：补一句这条链在什么场景里。 */
export function buildCausalPrompt(lower, upper, scene = '') {
  const lo = textOf(lower).slice(0, 60)
  const up = textOf(upper).slice(0, 60)
  const system = [
    String(scene || '').trim() ? '场景：' + String(scene).slice(0, 120) + '（判断时用这个场景的意思，别把词当成不认识的外语）' : '',
    '只判两句话之间的因果方向，别的事一概不管。',
    '下面已经给了那两句话，直接判，不要反问我「请提供两句话」。',
    '',
    '近的那句（要做的 / 正在做的）：' + lo,
    '远的那句（更往上的目的）：' + up,
    '',
    '问：把近的那一句做成了，远的那一句会不会因此变得更可能？',
    '  会，而且你说得出中间那一步 → yes',
    '  不会：两句其实是同一件事换说法 / 没关系 / 方向反了 → no',
    '  说不清 → unclear',
    '',
    '判 yes 时，在 bridge 里写出中间那一步（不超过 20 字）：做成了「近的」，所以 ____，才可能「远的」。',
    'bridge 必须说出一件这两句都没直接说过的事；说不出新的那一步，就不要判 yes，判 no。',
    '不许改写任何一句，不许恭维，不许替它补一句更漂亮的。',
    '只输出一行 JSON，不要代码块，不要解释：',
    '{"rel":"yes|no|unclear","bridge":"中间那一步","why":"不超过20字"}',
  ].filter(Boolean).join('\n')
  return { system, text: '判这一对。' }
}

/** 解析一格（纯函数）。 */
export function parseCausal(raw) {
  if (/"overlap"\s*:/.test(String(raw || ''))) return { ok: false, reason: 'judge-fallback-model' }
  const txt = String(raw || '')
  const i = txt.indexOf('{')
  const j = txt.lastIndexOf('}')
  if (i < 0 || j <= i) return { ok: false, reason: 'judge-no-json' }
  let obj = null
  try { obj = JSON.parse(txt.slice(i, j + 1)) } catch { return { ok: false, reason: 'judge-bad-json' } }
  if (!obj || typeof obj !== 'object' || !obj.rel) return { ok: false, reason: 'judge-no-rel' }
  const rel = String(obj.rel || '').trim().toLowerCase()
  return {
    ok: true,
    layer: {
      rel: RELS.includes(rel) ? rel : 'unclear',
      bridge: String(obj.bridge || '').slice(0, 40),
      why: String(obj.why || '').slice(0, 40),
    },
  }
}

/**
 * 桥是不是照抄：整句原文（或把整句包进去）就算。语义上的换词拼凑抓不住——
 * 那是判官自己的活（提示词里已经要求「说不出新的一步就判 no」），这里只挡死角。
 */
export function bridgeIsRestate(bridge, lower, upper) {
  const b = bare(bridge)
  if (!b) return false
  for (const src of [textOf(lower), textOf(upper)]) {
    const t = bare(src)
    if (!t) continue
    if (b === t || b.includes(t)) return true
  }
  return false
}

/**
 * 落点判定（2026-11-29）：这一层落在「指标」还是「日子」。
 * 指标 = 完成任务 / 效率 / 进度，做完了还得接着做；日子 = 我这个人能怎么活。
 * 推到最后停在指标上，就是「没推到人身上」——这是「感觉」差一口气的地方。
 */
export function buildLandingPrompt(top) {
  const t = String(textOf(top)).slice(0, 60)
  const system = [
    '判这一句落在哪儿。只判这个，别的事一概不管。',
    '',
    '句子：' + t,
    '',
    '指标：完成任务、效率提升、进度更快、质量更好、跑通更多——说的是外面做出来多少东西，做完了还要接着做。',
    '日子：我这个人能怎么活——有选择、能自主、被信任、踏实、不慌、来得及、睡得着、认得清自己。',
    '说的是「我这个人的状态」（哪怕只是心里的状态）→ 日子；说的是「外面做出来多少东西」→ 指标。',
    '拿不准的时候，问自己：这句话做到之后，我是不是就「能过日子」了？是 → 日子。',
    '',
    '指标 → metric；日子 → life。',
    '只有「说的是外面做出来多少东西」才判 metric；不是指标的一律 life，不必给 unclear——只要不是指标，就不算停在指标上。',
    '只输出一行 JSON，不要代码块：{"landing":"metric|life","why":"不超过20字"}',
  ].join('\n')
  return { system, text: '判这一句。' }
}

export function parseLanding(raw) {
  if (/"overlap"\s*:/.test(String(raw || ''))) return { ok: false, reason: 'judge-fallback-model' }
  const txt = String(raw || '')
  const i = txt.indexOf('{')
  const j = txt.lastIndexOf('}')
  if (i < 0 || j <= i) return { ok: false, reason: 'judge-no-json' }
  let obj = null
  try { obj = JSON.parse(txt.slice(i, j + 1)) } catch { return { ok: false, reason: 'judge-bad-json' } }
  if (!obj || typeof obj !== 'object' || !obj.landing) return { ok: false, reason: 'judge-no-landing' }
  const landing = String(obj.landing || '').trim().toLowerCase()
  return { ok: true, landing: ['metric', 'life', 'unclear'].includes(landing) ? landing : 'unclear', why: String(obj.why || '').slice(0, 40) }
}

export async function judgeLanding({ complete, top, maxTokens = 200 } = {}) {
  if (typeof complete !== 'function') return { ok: false, reason: 'judge-no-model' }
  if (!textOf(top)) return { ok: false, reason: 'landing-empty' }
  const { system, text } = buildLandingPrompt(top)
  let raw = ''
  try {
    raw = await complete({ system, text, maxTokens })
  } catch (e) {
    return { ok: false, reason: 'judge-throw:' + String((e && e.message) || e).slice(0, 60) }
  }
  return parseLanding(raw)
}

/**
 * 第二道门：桥是不是把两句换了个说法。
 * 第一道门只抓整句照抄；模型自己写的同义反复（「锚点连接结构得以调整」）抓不住，
 * 而提示词里那句「说不出新的一步就判 no」它也没守住（实验 6）。所以单独判一次。
 */
export function buildBridgeCheckPrompt(bridge, lower, upper) {
  const system = [
    '看一个判官给的「中间那一步」，判它是不是把原话换了个说法。',
    '',
    '近的：' + textOf(lower).slice(0, 60),
    '远的：' + textOf(upper).slice(0, 60),
    '判官给的那一步：' + String(bridge || '').slice(0, 40),
    '',
    '这一步说出了两句里都没有的机制 → fresh=yes',
    '这一步只是把两句的话换个顺序重组了一遍（同义反复、复述、把「做成了」换个说法） → fresh=no',
    '说不清 → fresh=unclear',
    '',
    '只输出一行 JSON，不要代码块：{"fresh":"yes|no|unclear","why":"不超过20字"}',
  ].join('\n')
  return { system, text: '判这一步。' }
}

export function parseBridgeCheck(raw) {
  if (/"overlap"\s*:/.test(String(raw || ''))) return { ok: false, reason: 'judge-fallback-model' }
  const txt = String(raw || '')
  const i = txt.indexOf('{')
  const j = txt.lastIndexOf('}')
  if (i < 0 || j <= i) return { ok: false, reason: 'judge-no-json' }
  let obj = null
  try { obj = JSON.parse(txt.slice(i, j + 1)) } catch { return { ok: false, reason: 'judge-bad-json' } }
  if (!obj || typeof obj !== 'object' || !obj.fresh) return { ok: false, reason: 'judge-no-fresh' }
  const fresh = String(obj.fresh || '').trim().toLowerCase()
  return { ok: true, fresh: ['yes', 'no', 'unclear'].includes(fresh) ? fresh : 'unclear', why: String(obj.why || '').slice(0, 40) }
}

export async function judgeBridgeFresh({ complete, bridge, lower, upper, maxTokens = 200 } = {}) {
  if (typeof complete !== 'function') return { ok: false, reason: 'judge-no-model' }
  if (!String(bridge || '').trim()) return { ok: false, reason: 'bridge-empty' }
  const { system, text } = buildBridgeCheckPrompt(bridge, lower, upper)
  let raw = ''
  try {
    raw = await complete({ system, text, maxTokens })
  } catch (e) {
    return { ok: false, reason: 'judge-throw:' + String((e && e.message) || e).slice(0, 60) }
  }
  return parseBridgeCheck(raw)
}

/**
 * 判一版路径：逐格调用。complete 由调用方给（`(req) => m.complete(req)`）。
 * 任何一格判不出来就整笔失败（打回不能靠猜）。
 * bridgeCheck=true 时，yes 的桥再过一道「是不是换了说法」；判「no」才降，unclear 放行（宁可放过，别乱杀）。
 * scene 可选：这条链在什么场景里，帮判官认领域词（「锚点」这种它不认识就判「无因果」）。
 */
export async function judgeCausal({ complete, path = [], maxTokens = 400, bridgeCheck = false, scene = '', repeat = 1, stopAtFirst = false } = {}) {
  if (typeof complete !== 'function') return { ok: false, reason: 'judge-no-model' }
  const raw = Array.isArray(path) ? path : []
  for (let k = 0; k < raw.length; k++) {
    if (!textOf(raw[k])) return { ok: false, reason: 'judge-empty-layer@' + (k + 1) }
  }
  const segs = raw.filter((s) => textOf(s))
  const pairs = Math.max(0, segs.length - 1)
  if (pairs < 1) return { ok: false, reason: 'judge-not-enough-layers' }
  const layers = []
  const raws = []
  let stoppedAt = null
  const runs = Math.max(1, Math.min(5, Number(repeat) || 1))
  for (let k = 0; k < pairs; k++) {
    const lower = textOf(segs[k])
    const upper = textOf(segs[k + 1])
    // 同一跳问 runs 次，多数票算数（2026-11-29：单次判太飘，同一条链两次跑断点位置都不一样）。
    // 每次没读到句子（没 JSON / 空答）就重问，最多两次——一次抽风不该把这一跳判死。
    const votes = []
    for (let t = 0; t < runs; t++) {
      let got = null
      for (let attempt = 0; attempt <= 2 && !got; attempt++) {
        const { system, text } = buildCausalPrompt(lower, upper, scene)
        let out = ''
        try {
          out = await complete({ system, text, maxTokens })
        } catch (e) {
          if (attempt >= 2) return { ok: false, reason: 'judge-throw:' + String((e && e.message) || e).slice(0, 60), raw: raws.join(' | ').slice(0, 240), layers: [] }
          continue
        }
        raws.push(String(out || ''))
        const one = parseCausal(out)
        if (one.ok) got = one.layer
      }
      if (got) votes.push(got)
    }
    if (!votes.length) return { ok: false, reason: 'judge-no-json@' + (k + 1), raw: raws.join(' | ').slice(0, 240), layers: [] }
    const need = Math.floor(votes.length / 2) + 1
    const yesN = votes.filter((v) => v.rel === 'yes').length
    const noN = votes.filter((v) => v.rel === 'no').length
    const rel = yesN >= need ? 'yes' : (noN >= need ? 'no' : 'unclear')
    const pick = votes.find((v) => v.rel === 'yes') || votes[0]
    const restate = rel === 'yes' && bridgeIsRestate(pick.bridge, lower, upper)
    let fresh = null
    let freshWhy = ''
    if (bridgeCheck && rel === 'yes' && !restate && pick.bridge) {
      const bc = await judgeBridgeFresh({ complete, bridge: pick.bridge, lower, upper })
      fresh = bc.ok ? bc.fresh : 'unclear'
      freshWhy = bc.ok ? String(bc.why || '') : String(bc.reason || '')
    }
    // 2026-11-29：第二道门不再直接判死——正样本里它误杀太多（睡觉那条桥被判重组）。
    // 判 no 只记「桥偏弱」，这一跳还算接得住；真拦交给第一道门（两句同一件事）和落点。
    const demoted = restate
    const whyBits = [pick.why]
    if (restate) whyBits.push('桥只是照抄')
    if (fresh === 'no') whyBits.push('桥偏弱' + (freshWhy ? '：' + freshWhy : ''))
    if (votes.length > 1) whyBits.push(Math.round(yesN / votes.length * 100) + '% 说接得住')
    layers.push({
      i: k + 1,
      lower,
      upper,
      rel: demoted ? 'no' : rel,
      bridge: pick.bridge,
      why: whyBits.filter(Boolean).join('｜'),
      restate,
      fresh,
      weak: fresh === 'no',
      votes: votes.map((v) => v.rel),
    })
    // 2026-11-30：逐层停——一处不合格就停在这儿，后面的跳不再白判。
    // 一轮照样可以把整条链写完，但验收是一层一层过：改完这跳再来判下一跳。
    if (stopAtFirst && layers[layers.length - 1].rel !== 'yes') {
      stoppedAt = k + 1
      break
    }
  }
  // 2026-11-29：单跳「桥偏弱」不判死（会误杀真链），但整条链大多数跳都偏弱，就是拼的。
  const weakN = layers.filter((x) => x.weak).length
  const weakRatio = layers.length ? weakN / layers.length : 0
  const broken = layers.filter((x) => x.rel !== 'yes').map((x) => x.i)
  // weakBridges：整条链大多数跳的桥都偏弱（拼的），单跳不算、整条算。
  return { ok: true, layers, broken, stoppedAt, weakN, weakRatio, weakBridges: weakRatio >= 0.6, raw: raws.join(' | ').slice(0, 240) }
}
