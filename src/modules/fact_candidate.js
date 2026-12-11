/**
 * 事实候选（W7 影子步）
 *
 * 口径见 docs/功能/7-记忆统一-v2-主线/设计-事实库-W7W8-地基-2026-12-10.md
 * 2026-12-11 决策：自动抽取冻结（v4 试跑整天 0 候选、20 条自审 5/20 可用），
 *   生产只走显式入口（fact_explicit.js）；本文件的模型路径保留，接电前必须重跑基线。
 * 核心约束（改的时候不许破）：
 *   1. 模型**逐字复制 quote**（8~80 字，含 value）；代码核对它在原文里且唯一，span 由代码反推。
 *      （2026-12-10 真机实测：模型算不准字符 offset，span 方案整批失败，已改回 quote 复制。）
 *   2. 断言：frag 匹配 / quote 连续存在 / 8~80 字 / value ⊂ quote / 有主语 / 非问句 / value 长度。
 *      锚词**不再硬卡**（真机里 decision 的锚词常落在 quote 外）。
 *   3. 指纹**不含 valid_from**，**含 polarity**。
 *   4. 三跑投票按 (fp, frag_id) 双键，只比 fp 会虚高。
 *   5. 本模块**不写 memory_items**；候选落 flags，W7 一行库都不改。
 */
import crypto from 'node:crypto'
import { getParam } from '../kernel.js'
import { localDay } from '../db.js'
import { matchExplicit } from './fact_explicit.js'
import { liveFactKeys } from './fact_store.js'

export const PREDICATES = Object.freeze(['time_rule', 'preference', 'boundary', 'identity', 'decision', 'number', 'world'])
export const KINDS = Object.freeze(['profile', 'preference', 'boundary', 'project', 'behavior', 'world'])
export const VALUE_MAX = 40
export const VALUE_MAX_SHORT = 20 // preference / project
const SHORT_KINDS = new Set(['preference', 'project'])
export const QUOTE_MIN = 8
export const QUOTE_MAX = 80
export const QUESTION_RE = /[？?吗呢么嘛]\s*$/
export const PRONOUN_RE = /^(你|您|他|她|它|他们|她们|我们|你们)$/
// 命令式 / 任务口令：这一轮要做的事，不是「稳定属性」。7 天影子回放里这类占了大头（跨事 2.6%）。
export const COMMAND_RE = /^(让|先|去|计算|确保|统一|看看|检查|查|跑|修|改|删|加|提取|整理|列|输出|实现|搞|弄|做|写|读|把|往)/
export const DIRECTIVE_RE = /(让他|让她|让你|让我|你给|给我)/
export const BARE_NUMBER_RE = /^[\d.]+(%|轮|条|个|次|小时|分钟)?$/
// 判官 M-2：指代/本轮时态——任务口令的本质是「离开这一轮就不成立」。
export const TASK_DEIXIS_RE = /(这轮|这次|现在要|上面|接下来|刚才|待会|这一个|这一版)/
export const VAGUE_VALUE_RE = /^(清晰|清楚|简洁|放松|认真|注意|小心|快|慢|好一点|一点点?|一些些?|一下)/
export const VALUE_SHAPE_RE = /[0-9一二三四五六七八九十]|以后|必须|不许|不要|别|是|有|不|要|能|会|表|库|文件|路径|字段|规则|点|次|天|周|月|年|主人|我/
// 材料分堆（候选步纯函数，不迁移 fragments 表；按判官 M-1 的裁：先记 flags）
const WORK_RE = /(代码|函数|接口|脚本|文档|门禁|测试|验收|部署|迁移|数据库|sql|表|字段|日志|报错|bug|提交|分支|进程|队列|模型|提示词|token|schema|仓库|插件|端口|W\d|切事|事实库|影子|重放|候选|注入|升格|实现|重构|修)/
const LIFE_RE = /(睡|吃|饭|心情|喜欢|讨厌|习惯|害怕|累|开心|难过|身体|头疼|梦|家|猫|狗|周末|早上|晚上|生日|妈妈|爸爸|朋友|生病|医院|药|咖啡|茶|散步|天气|冷|热|哭|笑|生气|委屈|抱|失眠|醒|起床|洗澡|衣服|头发|照片|听歌|歌|电影|书)/
const RELATION_RE = /(主人|关系|吵架|陪|亲|抱)/
const BODY_RE = /(身体|头疼|心跳|饿|疼|药|医院|失眠)/
export function materialTag(text) {
  const t = String(text || '')
  if (!t) return 'other'
  if (WORK_RE.test(t)) return 'work'
  if (BODY_RE.test(t)) return 'body'
  if (RELATION_RE.test(t)) return 'relation'
  if (LIFE_RE.test(t)) return 'life'
  return 'other'
}

/**
 * 工程实体键（G-1）：确定性、可复现，不调模型、不建图。
 * 同一文件两种写法（gate.js / ./src/modules/gate.js）归到同一个 key。
 * @returns {{entity_type:string, entity_key:string}} 无法判定时 type=''、key=''
 */
export function codeEntityKey(subject) {
  let t = String(subject || '').normalize('NFKC').trim()
  if (!t) return { entity_type: '', entity_key: '' }
  // 显式前缀优先
  const explicit = t.match(/^(file|table|fn|field|module|repo):(.+)$/)
  if (explicit) {
    return { entity_type: explicit[1], entity_key: explicit[1] + ':' + normalizeRef(explicit[2]) }
  }
  const ref = normalizeRef(t)
  if (!ref) return { entity_type: '', entity_key: '' }
  if (/\.[a-z0-9]{1,5}$/i.test(ref) || ref.includes('/')) return { entity_type: 'file', entity_key: 'file:' + ref }
  if (/^[a-z][a-z0-9_]{2,}$/.test(ref)) return { entity_type: 'table', entity_key: 'table:' + ref }
  return { entity_type: '', entity_key: '' }
}

/**
 * 抽取后归并（W7 计划第 6 条）：只对 work 候选，按 `(entity_key, predicate, value_key, polarity)` 合并。
 * 同一文件的不同写法（`gate.js` / `./src/modules/gate.js`）归到一条；保留最长 quote，记 `merged_from`。
 * **不改 fp**：合并后的候选沿用第一条的 fp，baseline 与 stable_rate 仍可比。
 * polarity 也进 key：工程轨里「必须 X」和「不许 X」不能并。
 */
export function mergeByEntity(candidates) {
  const out = []
  const byKey = new Map()
  for (const c of candidates) {
    const isWork = String(c.material || '') === 'work'
    let ek = ''
    if (isWork) { try { ek = codeEntityKey(c.subject).entity_key || '' } catch { ek = '' } }
    if (!ek) { out.push(c); continue }
    const key = [ek, String(c.predicate || ''), valueKey(c.value), String(c.polarity || '+')].join('|')
    const hit = byKey.get(key)
    if (!hit) { byKey.set(key, c); out.push(c); continue }
    hit.merged_from = [...new Set([...(hit.merged_from || []), ...(c.merged_from || []), String(c.fp || '')])].filter(Boolean)
    if (String(c.quote || '').length > String(hit.quote || '').length) {
      hit.quote = c.quote
      hit.frag_id = c.frag_id
      hit.span = c.span
      hit.valid_from = c.valid_from
      hit.approx = c.approx
      hit.occurrence = c.occurrence
    }
  }
  return out
}

function normalizeRef(s) {
  let r = String(s || '')
  r = r.replace(/^["'`「」【】]+|["'`「」【】]+$/g, '')
  r = r.replace(/\\/g, '/')
  while (r.startsWith('./')) r = r.slice(2)
  r = r.replace(/^\/+/, '').replace(/\/+$/, '')
  r = r.replace(/\/{2,}/g, '/')
  return r
}

const ANCHORS = {
  time_rule: /[点时分天周]/,
  preference: /(喜欢|讨厌|习惯|不爱|爱)/,
  boundary: /(不许|不要|别|必须|只能)/,
  identity: /(我是|我叫|我的)/,
  decision: /(决定|定了|以后)/,
  number: /[0-9一二三四五六七八九十两俩]/,
}

/** 去空白 + NFKC；切片断言与指纹都从这份算。 */
export function stripSpace(s) {
  return String(s ?? '').normalize('NFKC').replace(/\s+/g, '')
}

/** 中文数字→阿拉伯（只用于归一 key，不改正文）。 */
export function numNorm(s) {
  const map = { 一: '1', 二: '2', 两: '2', 俩: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9', 十: '10' }
  return String(s ?? '').replace(/[一二两俩三四五六七八九十]/g, (c) => map[c] ?? c)
}

export function subjectKey(s) {
  return stripSpace(s).toLowerCase() || null
}

export function valueKey(s) {
  return numNorm(stripSpace(s)).toLowerCase()
}

/**
 * 值的签名：数字+单位、方向、极性。
 * 为什么需要：8 点起 vs 9 点起，字面距离 1，0.85 会把 9 点吞成 support；
 * 8 点前 vs 8 点起，只抽数字会撞车。签名不同就直接判「值不同」。
 */
export function slotSig(value) {
  const s = numNorm(stripSpace(value))
  const pairs = [...s.matchAll(/(\d+)(点|时|分钟|小时|天|周|次|个)/g)].map((m) => m[1] + m[2])
  const dirs = ['之前', '之后', '前', '后', '起', '睡'].filter((d) => s.includes(d))
  return [...new Set([...pairs, ...dirs])].sort().join('|')
}

/** 事实指纹：不含 valid_from（跨日补跑会裂），含 polarity（喜欢/不喜欢不能同键）。 */
export function fingerprint(c) {
  const parts = [subjectKey(c.subject) ?? '', String(c.predicate ?? ''), valueKey(c.value), String(c.polarity ?? '+')]
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16)
}

/** 从碎片原文切 quote；start/len 按 UTF-16 code unit，与 JS slice 一致。 */
export function sliceQuote(fragText, start, len) {
  const t = String(fragText ?? '')
  if (!Number.isInteger(start) || !Number.isInteger(len) || start < 0 || len <= 0) return null
  return t.slice(start, start + len)
}

/**
 * 时间反解：quote 里能读出绝对/相对日期就解出来；读不出就用当天 + approx=1。
 * 只认「今天/昨天/前天/刚才/现在/YYYY-MM-DD」；「8点」这种不单独当日期（留给 valid_from 之外）。
 */
export function resolveValidFrom(quote, day) {
  const s = stripSpace(quote)
  const shift = (d, n) => {
    const t = new Date(String(d) + 'T00:00:00')
    t.setDate(t.getDate() + n)
    const p = (x) => String(x).padStart(2, '0')
    return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate())
  }
  const abs = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (abs) {
    const p = (x) => String(x).padStart(2, '0')
    return { valid_from: `${abs[1]}-${p(Number(abs[2]))}-${p(Number(abs[3]))}`, approx: 0 }
  }
  if (/前天/.test(s)) return { valid_from: shift(day, -2), approx: 0 }
  if (/昨天/.test(s)) return { valid_from: shift(day, -1), approx: 0 }
  if (/今天/.test(s)) return { valid_from: day, approx: 1 }
  if (/刚才|现在/.test(s)) return { valid_from: day, approx: 1 }
  return { valid_from: day, approx: 1 }
}

/**
 * 六条断言。frag: {id, text}；cand: {frag_id, start,len | quote, occurrence, ...}
 * 两种来源都支持：
 *   - cand.quote：模型逐字复制的原文段（**主路**，真模型算不准字符 offset）
 *   - cand.start/len：从原文切出来的指针（兼容老调用）
 * 返回 {ok:true, quote, quote_span} 或 {ok:false, reason}
 */
export function validateCandidate(frag, cand) {
  if (!frag || !cand) return { ok: false, reason: 'quote_miss' }
  if (String(cand.frag_id ?? '') !== String(frag.id ?? '')) return { ok: false, reason: 'span_mismatch' }

  const raw = String(frag.text ?? '')
  let q = ''
  let span = null
  if (typeof cand.quote === 'string' && cand.quote.trim()) {
    q = String(cand.quote)
    const first = raw.indexOf(q)
    if (first < 0) return { ok: false, reason: 'quote_miss' }
    const second = raw.indexOf(q, first + 1)
    const occ = Math.max(1, Number(cand.occurrence) || 1)
    if (second >= 0 && occ === 1) return { ok: false, reason: 'quote_ambiguous' }
    span = [first, q.length]
  } else {
    q = sliceQuote(raw, cand.start, cand.len) || ''
    if (!q) return { ok: false, reason: 'span_mismatch' }
    span = [cand.start, cand.len]
  }

  const qs = stripSpace(q)
  if (qs.length < QUOTE_MIN) return { ok: false, reason: 'quote_short' }
  if (qs.length > QUOTE_MAX) return { ok: false, reason: 'len_too_long' }

  const value = String(cand.value ?? '')
  if (!value || !stripSpace(q).includes(stripSpace(value))) return { ok: false, reason: 'value_not_in_quote' }

  if (!PREDICATES.includes(String(cand.predicate))) return { ok: false, reason: 'enum_miss' }
  if (!KINDS.includes(String(cand.kind))) return { ok: false, reason: 'enum_miss' }

  const subject = String(cand.subject ?? '').trim()
  if (!subject) return { ok: false, reason: 'no-subject' }
  if (QUESTION_RE.test(qs)) return { ok: false, reason: 'question' }
  if (PRONOUN_RE.test(subject)) return { ok: false, reason: 'pronoun_ambiguous' }
  // 任务口令 / 命令式 / 裸数字：只有「这一轮要做的事」的意思，跨不了事，不算事实。
  if (COMMAND_RE.test(stripSpace(value)) || DIRECTIVE_RE.test(stripSpace(value)) || BARE_NUMBER_RE.test(stripSpace(value))) {
    return { ok: false, reason: 'command' }
  }
  if (TASK_DEIXIS_RE.test(stripSpace(value))) return { ok: false, reason: 'task_deixis' }
  // value 形状（v4）：纯程度词/口味词不给过（不做白名词表，负例交给 prompt）。
  const vshape = stripSpace(value)
  if (VAGUE_VALUE_RE.test(vshape)) return { ok: false, reason: 'vague-value' }

  // 锚词不再作为硬断言：quote 已经是「逐字复制的连续原文」，定位作用由它承担；
  // 真模型实测里 decision/preference 这类谓词的锚词经常落在 quote 外，硬卡会误杀。
  // （保留 ANCHORS 表，供以后软打分用。）

  const max = SHORT_KINDS.has(String(cand.kind)) ? VALUE_MAX_SHORT : VALUE_MAX
  if (stripSpace(value).length > max) return { ok: false, reason: 'value_long' }

  return { ok: true, quote: q, quote_span: span }
}

/** 三跑投票：按 (fp, frag_id) 双键；返回 {stable, singles, union, stableRate} */export function voteCandidates(runs) {
  const map = new Map()
  for (const run of Array.isArray(runs) ? runs : []) {
    for (const c of Array.isArray(run) ? run : []) {
      const key = c.fp + '|' + c.frag_id
      const hit = map.get(key)
      if (hit) hit.votes += 1
      else map.set(key, { ...c, votes: 1 })
    }
  }
  const all = [...map.values()]
  const stable = all.filter((c) => c.votes >= 2)
  const singles = all.filter((c) => c.votes < 2)
  const union = all.length
  return { stable, singles, union, stableRate: union ? stable.length / union : 0 }
}

/** 从模型回包里抠 JSON（允许 ```json 围栏）。 */
export function parseFacts(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  const body = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  try {
    const obj = JSON.parse(body)
    return Array.isArray(obj?.facts) ? obj.facts : null
  } catch {
    const a = body.indexOf('{')
    const b = body.lastIndexOf('}')
    if (a < 0 || b <= a) return null
    try {
      const obj = JSON.parse(body.slice(a, b + 1))
      return Array.isArray(obj?.facts) ? obj.facts : null
    } catch { return null }
  }
}

export function candidateFlagKey(day) {
  return `memory.fact.candidates.shadow.${day}`
}

/**
 * 候选批的索引清单（借 HippoRAG 的 manifest 做法）。
 * 同一索引（同模型/同提示词/同温度/同枚举）产出的候选才许合并算稳定率；
 * 换了任何一项就是新一批，只记账不混算。
 */
export function manifestOf({ model = 'local', prompt_sha = '', temperature = 0 } = {}) {
  const body = {
    schema: 1,
    model: String(model || 'local'),
    prompt_sha: String(prompt_sha || ''),
    temperature: Number(temperature) || 0,
    preds: [...PREDICATES].sort(),
    kinds: [...KINDS].sort(),
  }
  const key = crypto.createHash('sha1').update(JSON.stringify(body)).digest('hex').slice(0, 16)
  return { ...body, key }
}

/** 当天 user 碎片的指纹：条数 + 最后一条时间。用来做「同日不重跑」的幂等键。 */
export function fragmentFingerprint(db, aid, day) {
  try {
    const r = db.prepare(
      `SELECT COUNT(*) n, MAX(created_at) last FROM fragments WHERE agent_id=? AND day=? AND role='user'`,
    ).get(aid, day)
    if (!r || !r.n) return null
    return `${r.n}|${r.last || ''}`
  } catch { return null }
}

export function buildSystem(day = '') {
  const lines = [
    '你在为「事实库」抽候选。只做两件事：指原文位置、填槽位。',
    '绝不改写原话。facts[].frag_id 指向那条碎片；facts[].quote 必须逐字复制原文里**连续的一段**（8~80 字，含 value），代码会核对它是否真在原文里。',
    'predicate ∈ ' + PREDICATES.join(' / ') + '；kind ∈ ' + KINDS.join(' / ') + '；polarity 只用 + 或 -。',
    'value 必须是 quote 里的子串，尽量短（≤40 字，偏好/项目 ≤20 字）。',
    'value 必须从 quote 里**逐字复制**连续一段（不许改写、不许概括）。',
    '反例：原文写「选择最合理的那一个」，value 不许写「最优选择」或「继续施工」；只能写「选择最合理的那一个」。',
    'subject 必填：用「主人」「我」或具体名词，**不许留空**。',
    '只收「稳定属性/规则/边界/偏好/项目决定」；这一轮的任务口令一律不收（「先让他确保…」「计算一下…」「提取出来」）。',
    '反例：「先让他确保块与块之间不要有相似」「计算进入 14B 的那一次窗口」「0.08」「认真一点」→ 全部不出。',
    // 借 Mem0 V3：few-shot 里带空输出，教「不是关于这个人的就不出」；不用关键词白名单。
    '例子（只学格式与取舍，不要复述例子本身）：',
    '输入：你好呀。 → 输出：{"facts":[]}',
    // 负例来自 2026-12-11 20 条人工自审里被判“误收”的真样本：任务/口味/状态更新一律不出。
    '输入：吧这块的所有文档移动到回收站。我要新写文档。 → 输出：{"facts":[]}',
    '输入：右侧面板先给我显示它所有的状态数值吧。 → 输出：{"facts":[]}',
    '输入：放松到 0.8我看看怎么分的。 → 输出：{"facts":[]}',
    '输入：真库的表已经手动建好并回填了。 → 输出：{"facts":[]}',
    '输入：清晰一点。 → 输出：{"facts":[]}',
    '输入：我以后都八点起。 → 输出：{"facts":[{"frag_id":"f1","quote":"我以后都八点起。","occurrence":1,"subject":"我","predicate":"time_rule","value":"八点起","kind":"boundary","polarity":"+"}]}',
    '输入：以后验收先跑全量门禁再汇报。 → 输出：{"facts":[{"frag_id":"f1","quote":"以后验收先跑全量门禁再汇报。","occurrence":1,"subject":"验收","predicate":"decision","value":"先跑全量门禁再汇报","kind":"project","polarity":"+"}]}',
    '输入：我不喜欢太吵的地方。 → 输出：{"facts":[{"frag_id":"f1","quote":"我不喜欢太吵的地方。","occurrence":1,"subject":"我","predicate":"preference","value":"不喜欢太吵的地方","kind":"preference","polarity":"-"}]}',
    '五条规则：①自包含——换一天、换一件事还成立；②具体——不把对象/数字/标题写模糊；③不做元描述（「用户想要…」「让我…」开头一律不出，抽内容不抽动作）；④同一件事只说一次；⑤收的是稳定的事实/规则/项目决定（「以后都…」「必须…」「每次…」），不是这一轮临时怎么做。',
    '两问自检：①这句话换一天、换一件事还成立吗？②能指认一个具体对象或数值吗？两问都过才输出。',
    // 借 Mem0 的「观察日」：相对时间锚在产生这段对话的那天，不是跑批那天。
    day ? `## 观察日 ${day}（相对时间以这一天为准：昨天=前一天，今天=当天）` : '',
    '反例：寒暄、语气词、纯提问（「在吗」「今天怎么样？」）→ 什么都不出。',
    '反例：把问句当事实（「不是说那个吗」）→ 什么都不出，别补主语。',
    '输出 JSON：{"facts":[{"frag_id":"","quote":"","occurrence":1,"subject":"","predicate":"","value":"","kind":"","polarity":"+"}]}',
  ].filter(Boolean)
  return lines.join('\n')
}

/**
 * 一步（影子）。complete 由调用方注入（应走 localComplete，temperature 0）。
 * 返回 {ok, skipped?, reason?, stats}
 * 只写 flags，不写 memory_items。
 */
export async function runFactCandidateStep({ db, aid, day, complete, params = {} }) {
  const shadow = String(params.shadow ?? 'off') === 'on'
  if (!shadow) return { ok: true, skipped: true, reason: 'shadow-off' }
  if (!db || !aid || !day) return { ok: false, reason: 'bad-args' }
  if (typeof complete !== 'function') return { ok: false, reason: 'no-complete' }

  const limit = Number(params.maxChars) || 6000
  const frags = db.prepare(
    `SELECT id, text, created_at FROM fragments
      WHERE agent_id=? AND day=? AND role='user' ORDER BY created_at ASC`,
  ).all(aid, day)
  if (!frags.length) return { ok: true, skipped: true, reason: 'no-fragments' }

  let used = 0
  const all = []
  for (const f of frags) {
    const t = String(f.text || '')
    if (!t) continue
    if (used + t.length > limit) break
    all.push(f)
    used += t.length
  }
  if (!all.length) return { ok: true, skipped: true, reason: 'empty-input' }
  // 判官 M-1 的取料分堆：work 最多 60% 字数，其余留给 life/relation/body（防工程日把生活桶饿死）。
  const workFrags = all.filter((f) => materialTag(String(f.text || '')) === 'work')
  const otherFrags = all.filter((f) => materialTag(String(f.text || '')) !== 'work')
  const workBudget = Math.floor(limit * 0.6)
  const picked = []
  let wUsed = 0
  for (const f of workFrags) {
    const t = String(f.text || '')
    if (wUsed + t.length > workBudget) break
    picked.push(f)
    wUsed += t.length
  }
  let lUsed = 0
  for (const f of otherFrags) {
    const t = String(f.text || '')
    if (wUsed + lUsed + t.length > limit) break
    picked.push(f)
    lUsed += t.length
  }
  if (!picked.length) picked.push(all[0])
  used = wUsed + lUsed

  const system = buildSystem(day)
  // 索引身份不含「观察日」：观察日每天不同，但模型/提示词/枚举没变，不能因此分裂成两批。
  const basePrompt = buildSystem('')

  // 小批次（默认 3 条/调用）：真机实测 batch=3 密度 23.3%、batch=5 只有 10%，且大批次更容易坏 JSON。
  const batch = Math.max(1, Number(params.batch) || 3)
  const chunks = []
  for (let i = 0; i < picked.length; i += batch) chunks.push(picked.slice(i, i + batch))

  const byId = new Map(picked.map((f) => [String(f.id), f]))
  const rejected = []
  const kept = new Map()
  let calls = 0
  let badJson = 0
  let approxCount = 0
  let truncated = 0
  const dailyMax = Math.max(1, Number(params.dailyMax) || 20)
  const t0 = Date.now()
  for (const chunk of chunks) {
    const input = chunk.map((f) => `[${f.id}]\n${f.text}`).join('\n---\n')
    let res
    try {
      res = await complete({ system, text: input, maxTokens: 1200, temperature: 0, format: 'json' })
    } catch (e) {
      return { ok: false, reason: 'call-failed', error: String(e && e.message ? e.message : e) }
    }
    calls += 1 + (res && res.retries ? Number(res.retries) : 0)
    const facts = parseFacts(res && (res.text ?? res.content ?? res))
    if (!facts) { badJson++; rejected.push({ reason: 'bad-json' }); continue }
    for (const c of facts) {
      // 模型常把 frag_id 写成 "[raw_xxx]" 或干脆写错：先洗 id，再按 quote 回查本批碎片。
      let fid = String((c && c.frag_id) || '').replace(/^[\[\]【】]+|[\[\]【】]+$/g, '').trim()
      if (!byId.has(fid)) {
        const q = String(c && c.quote || '')
        const hit = q ? chunk.find((f) => String(f.text || '').includes(q)) : null
        if (hit) fid = String(hit.id)
      }
      const frag = byId.get(fid)
      const cc = frag ? { ...c, frag_id: fid } : c
      const v = validateCandidate(frag, cc)
      if (!v.ok) { rejected.push({ reason: v.reason, frag_id: fid || (c && c.frag_id) }); continue }
      if (kept.size >= dailyMax) { truncated++; continue }
      const t = resolveValidFrom(v.quote, day)
      const validFrom = /^\d{4}-\d{2}-\d{2}$/.test(String(cc.valid_from || '')) ? String(cc.valid_from) : t.valid_from
      const approx = cc.approx != null ? (Number(cc.approx) ? 1 : 0) : t.approx
      if (approx) approxCount++
      const fp = fingerprint(cc)
      const key = fp + '|' + fid
      const prev = kept.get(key)
      if (prev) {
        if (v.quote.length > prev.quote.length) prev.quote = v.quote
        continue
      }
      kept.set(key, {
        fp, frag_id: fid, span: v.quote_span, occurrence: Number(cc.occurrence) || 1,
        subject: String(cc.subject || ''), predicate: String(cc.predicate), value: String(cc.value),
        kind: String(cc.kind), polarity: String(cc.polarity || '+'), quote: v.quote,
        valid_from: validFrom, approx, material: materialTag(String(frag?.text || '')), votes: 1,
      })
    }
  }
  if (!kept.size && badJson === chunks.length) return { ok: false, reason: 'bad-json' }

  // 显式通道（L-1）：同一批碎片做零模型扫描，「明说记住」的句子不靠 14B 碰运气。
  // 开关 memory.facts.explicit（默认 off）：off 不扫；开关语义与 turn_write 将来那条一致，夜里不再偷偷扫。
  const explicitOn = String(params.explicit ?? 'off') === 'on'
  let explicitAdded = 0
  if (explicitOn) {
    for (const f of picked) {
      const m = matchExplicit(String(f.text || ''))
      if (!m.ok) continue
      const fp = fingerprint({ subject: '主人', predicate: 'boundary', value: m.quote, polarity: '+' })
      const key = fp + '|' + String(f.id)
      if (kept.has(key)) continue
      kept.set(key, {
        fp, frag_id: String(f.id), span: [0, m.quote.length], occurrence: 1,
        subject: '主人', predicate: 'boundary', value: m.quote, kind: 'boundary', polarity: '+',
        quote: m.quote, valid_from: day, approx: 1, material: materialTag(String(f.text || '')),
        via: 'explicit', votes: 1,
      })
      explicitAdded++
    }
  }

  // 抽取后归并：work 候选按实体键合并（同文件不同写法归一条，保留最长 quote）。
  const mergedList = mergeByEntity([...kept.values()])

  const byMaterial = {}
  for (const c of mergedList) byMaterial[c.material] = (byMaterial[c.material] || 0) + 1
  const out = {
    run_at: new Date().toISOString(), day, model: String(params.model || 'local'), path: 'local',
    prompt_sha: crypto.createHash('sha1').update(basePrompt).digest('hex').slice(0, 12),
    temperature: 0, samples: 1, replay_agree: null,
    manifest: manifestOf({
      model: String(params.model || 'local'),
      prompt_sha: crypto.createHash('sha1').update(basePrompt).digest('hex').slice(0, 12),
      temperature: 0,
    }),
    candidates: mergedList,
    rejected,
    stats: {
      inChars: used, calls, badJson, batch, dailyMax, ms: Date.now() - t0,
      truncated,
      approx_ratio: mergedList.length ? +(approxCount / mergedList.length).toFixed(3) : 0,
      by_material: byMaterial,
      explicit: explicitAdded,
      merged: kept.size - mergedList.length,
      time_slot_off: 0,
    },
  }
  if (typeof params.setFlag === 'function') params.setFlag(candidateFlagKey(day), JSON.stringify(out))
  const modelCandidates = mergedList.length - explicitAdded
  return { ok: true, stats: out.stats, candidates: modelCandidates, explicit: explicitAdded, rejected: rejected.length }
}

/** kind → 库里 predicate 的落点（夜里 review 直接带出来，升格时不用再猜）。 */
export const PREDICATE_OF = Object.freeze({
  preference: 'preference', boundary: 'boundary', profile: 'identity', project: 'decision', behavior: 'time_rule', world: 'world',
})

/**
 * 自标去重键：把常见否定/命令的同义写法归一（别/不要/不准/不可以/不许 → 别），去掉标点空白。
 * 只用于自标/夜里判账的「同一条规则」去重，不动 fact_struct 的 value_key。
 */
export function normRuleKey(text) {
  let t = stripSpace(String(text || ''))
  t = t.replace(/[，。！？、；：,.!?;:]/g, '')
  t = t.replace(/不要|不准|不可以|不许/g, '别')
  return t
}

/**
 * 夜里统一判自标事实（shadow）：读 memory.fact.selfmark.<aid>.<day>.*，规则筛 keep/drop，
 * 只写 memory.fact.review.<aid>.<day> 一条账；**不写 fact_struct / memory_items**。
 * 规则：kind 合法、subject 有、长度按 kind（preference/project ≤20）、text ⊂ quote（stripSpace）、
 * 口令/指代/程度词拒、quote 还在那一轮原话里、批内/库里（只比 live）不重复。空日不写账。
 * 返回 {ok, total, kept, dropped, reasons}
 */
export function reviewSelfMarks(db, aid, day) {
  const dayKey = String(day)
  const agent = String(aid || '')
  const prefix = 'memory.fact.selfmark.' + agent + '.' + dayKey + '.'
  let rows = []
  try { rows = db.prepare('SELECT key, value FROM flags WHERE key LIKE ? ORDER BY key').all(prefix + '%') } catch { rows = [] }
  if (!rows.length) return { ok: true, total: 0, kept: 0, dropped: 0, reasons: {} }
  const existing = liveFactKeys(db)
  const seen = new Set()
  const seenPrior = new Set()
  // 之前几天的自标账也参与去重（跨天同义写法）
  try {
    for (const r of db.prepare('SELECT key, value FROM flags WHERE key LIKE ?').all('memory.fact.selfmark.' + agent + '.%')) {
      if (String(r.key).startsWith(prefix)) continue
      try {
        const m = JSON.parse(String(r.value))
        seenPrior.add(subjectKey(m && m.subject) + '|' + normRuleKey(m && m.text))
      } catch { /* 坏账跳过 */ }
    }
  } catch { /* flags 读不到就只按批内去重 */ }
  const items = []
  const reasons = {}
  let kept = 0
  let dropped = 0
  const drop = (base, reason) => {
    items.push({ ...base, verdict: 'drop', reason })
    dropped++
    reasons[reason] = (reasons[reason] || 0) + 1
  }
  for (const r of rows) {
    let m = null
    try { m = JSON.parse(String(r.value)) } catch { m = null }
    const base = {
      key: String(r.key),
      text: m ? String(m.text || '') : '',
      quote: m ? String(m.quote || '') : '',
      kind: m ? String(m.kind || '') : '',
      subject: m ? String(m.subject || '') : '',
      predicate: m ? (PREDICATE_OF[String(m.kind || '')] || '') : '',
      turn_id: m ? (m.turn_id || null) : null,
    }
    if (!m) { drop(base, 'bad-json'); continue }
    if (!KINDS.includes(base.kind)) { drop(base, 'kind'); continue }
    if (!base.subject || base.subject.length > 20) { drop(base, 'subject'); continue }
    if (base.text.length < 4 || base.quote.length < 4 || base.quote.length > QUOTE_MAX) { drop(base, 'length'); continue }
    const max = SHORT_KINDS.has(base.kind) ? VALUE_MAX_SHORT : VALUE_MAX
    if (base.text.length > max) { drop(base, 'value_long'); continue }
    const flat = stripSpace(base.text)
    if (COMMAND_RE.test(flat) || DIRECTIVE_RE.test(flat) || BARE_NUMBER_RE.test(flat)) { drop(base, 'directive'); continue }
    if (TASK_DEIXIS_RE.test(flat)) { drop(base, 'task_deixis'); continue }
    if (VAGUE_VALUE_RE.test(flat)) { drop(base, 'vague'); continue }
    if (!stripSpace(base.quote).includes(flat)) { drop(base, 'text-not-in-quote'); continue }
    let inTurn = false
    try {
      inTurn = !!db.prepare("SELECT 1 FROM fragments WHERE role='user' AND turn_id=? AND instr(text, ?)>0 LIMIT 1").get(String(base.turn_id || ''), base.quote)
    } catch { inTurn = false }
    if (!inTurn) { drop(base, 'quote-not-in-turn'); continue }
    const key = subjectKey(base.subject) + '|' + normRuleKey(base.text)
    if (seenPrior.has(key)) { drop(base, 'duplicate-prior'); continue }
    if (seen.has(key)) { drop(base, 'duplicate-batch'); continue }
    if (existing.has(subjectKey(base.subject) + '|' + valueKey(base.text))) { drop(base, 'duplicate-existing'); continue }
    seen.add(key)
    items.push({ ...base, verdict: 'keep', reason: '' })
    kept++
  }
  const out = {
    day: dayKey, agent, at: new Date().toISOString(), total: rows.length, kept, dropped,
    reasons, items, mode: 'shadow',
  }
  try { db.prepare('INSERT OR REPLACE INTO flags(key,value) VALUES(?,?)').run('memory.fact.review.' + agent + '.' + dayKey, JSON.stringify(out)) } catch { /* flags 写不进就只是没账 */ }
  return { ok: true, total: out.total, kept, dropped, reasons }
}

/**
 * 夜巡里用的薄壳：开关 memory.facts.selfmark 关着就跳过（不打 review 账）。
 * 只读 flags/fact_struct，不写事实。
 */
export function selfmarkReviewStep(db, aid, day) {
  try {
    const mode = String(getParam(db, aid, 'memory.facts.selfmark') || 'shadow')
    if (mode === 'off') return { ok: true, skipped: 'off' }
    return reviewSelfMarks(db, aid, day)
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 120) }
  }
}

/**
 * 只留最近 retainDays 天的自标/判账 flags（默认 7）。
 * 键形如 memory.fact.selfmark.<aid>.<日>.<n> / memory.fact.review.<aid>.<日>，按 yyyy-mm-dd 比。
 */
export function pruneSelfmarkFlags(db, today, retainDays = 7) {
  const keep = Math.max(1, Number(retainDays) || 7)
  const cut = new Date(String(today) + 'T00:00:00')
  cut.setDate(cut.getDate() - keep)
  const cutoff = localDay(cut)
  let removed = 0
  try {
    const rows = db.prepare("SELECT key FROM flags WHERE key LIKE 'memory.fact.selfmark.%' OR key LIKE 'memory.fact.review.%'").all()
    for (const r of rows) {
      const m = String(r.key).match(/(\d{4}-\d{2}-\d{2})/)
      if (!m) continue
      if (m[1] < cutoff) {
        try { db.prepare('DELETE FROM flags WHERE key=?').run(String(r.key)); removed++ } catch { /* 单条失败不影响 */ }
      }
    }
  } catch { /* flags 读不到就什么都不删 */ }
  return removed
}
