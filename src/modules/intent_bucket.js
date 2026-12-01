/**
 * 动态分桶（2026-11-30）
 *
 * 设计：docs/功能/7-记忆统一-v2-主线/设计-动机分层与分桶-2026-11-30.md
 *
 * 为什么要有桶：同一档里很多「意思一样但说法不同」的节点。两两比是 O(n²)，
 * 而且实测字面和向量都抓不到它们——该合的那对字面 0.153、向量 0.405；
 * 不该合的那对字面 0.536、向量 0.890。机器分只能当粗筛，真判得读意思。
 *
 * 桶不预设、自己长：一个新句子先跟本档已有桶的**代表**比（不跟桶里每个比），
 * 像就落进去，不像就自己开一个新桶当代表。拿不准开新桶，不许硬塞。
 *
 * 代表是谁：hits 最高的那个（跟「留热并冷」同一条规则）。
 */

/**
 * 一次判桶里给模型看几条代表。
 * 2026-11-30：原来 24 条，真机上 reps 涨到 55~80 时，2.5 秒预算里判桶几乎全 skipped
 * （判档先花掉约 2 秒，判桶只剩 400~1800ms）。先收窄到 12 条观察；
 * 只影响「看几条候选」，不影响归桶规则（拿不准仍开新桶）。
 */
const MAX_SHOW = 12

/**
 * 从本档节点里挑出桶代表：bucket_id 为空（或等于自己）的就是代表。
 * @param nodes [{ id, text, hits, bucketId }]
 * @returns [{ id, text, hits }] 按 hits 降序
 */
export function bucketRepresentatives(nodes) {
  const reps = []
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (!n || !n.id) continue
    // 2026-12-01：根节点不当桶代表——它是终点，不是「同一件事」的代表。
    if (String(n.anchor || '') === 'root') continue
    const bid = n.bucketId == null ? '' : String(n.bucketId)
    if (!bid || bid === String(n.id)) {
      reps.push({ id: String(n.id), text: String(n.text || ''), hits: Number(n.hits || 0), tier: n.tier == null ? null : String(n.tier) })
    }
  }
  reps.sort((a, b) => b.hits - a.hits || a.id.localeCompare(b.id))
  return reps
}

/**
 * 2026-11-30：判桶代表只从「同一档」里挑（设计原话）。
 * tiers 是本版各句的档（近→远、与句子一一对应；空串/未知不参与过滤）。
 * 档未知的旧节点仍参与，不然历史节点 tier 全空时会过滤成全空、每条都开新桶。
 * 抽成纯函数是为了能单测：原来这段内联在 actions 里，改坏没人发现。
 */
export function bucketRepsForTiers(reps, tiers = [], { limit = 12 } = {}) {
  const list = Array.isArray(reps) ? reps : []
  const wanted = new Set((Array.isArray(tiers) ? tiers : []).filter(Boolean).map((x) => String(x)))
  const pool = wanted.size ? list.filter((r) => !r.tier || wanted.has(String(r.tier))) : list
  return pool.slice(0, Math.max(1, Math.floor(Number(limit) || 12)))
}

/** 判「这句属于哪个桶」的提示词。给句子 + 若干代表。 */
export function buildBucketPrompt(text, reps) {
  const list = reps.slice(0, MAX_SHOW).map((r, i) => `${i + 1}. ${r.text}`).join('\n')
  const system = [
    '你在判断：一个新句子，跟下面这些已有的「桶代表」里，哪一个是同一件事。',
    '只比较意思，不比较用词。说法完全不同但指的是同一件事，就算同一个。',
    '',
    '规则：',
    '1. 只回 JSON，不要解释。格式：{"match":2} 或 {"match":0}',
    '2. match 是代表的编号；没有一个真跟它是一件事，就回 0。',
    '3. 拿不准回 0——宁可开新桶，不要硬塞。',
    '4. 「相关」不算同一件事：一个是目标一个是手段，不算。',
  ].join('\n')
  const text2 = '新句子：' + String(text || '') + '\n\n已有桶代表：\n' + (list || '（没有）') + '\n\n回 JSON。'
  return { system, text: text2 }
}

/** 解析桶判定。返回 { match }，0 表示不落任何桶。越界也当 0。 */
export function parseBucket(raw, repCount) {
  const s = String(raw || '')
  const m = s.match(/\{[\s\S]*\}/)
  if (!m) return { match: 0 }
  let obj = null
  try { obj = JSON.parse(m[0]) } catch { return { match: 0 } }
  const n = Number(obj && obj.match)
  if (!Number.isFinite(n) || n < 1 || n > repCount) return { match: 0 }
  return { match: Math.floor(n) }
}

/**
 * 给一个句子定桶。
 * @returns { ok, bucketId, rep, isNew, reason }
 *   bucketId = 代表的节点 id；isNew = 自己开新桶（bucketId 为 null）
 */
export async function assignBucket({ text, reps, complete, maxTokens = 240 } = {}) {
  const t = String(text || '').trim()
  if (!t) return { ok: false, reason: 'no-text' }
  const list = Array.isArray(reps) ? reps : []
  // 一个代表都没有：自己就是新桶。
  if (!list.length) return { ok: true, bucketId: null, rep: null, isNew: true, reason: 'first-bucket' }
  if (typeof complete !== 'function') return { ok: false, reason: 'no-complete' }
  const { system, text: prompt } = buildBucketPrompt(t, list)
  let raw = ''
  try {
    raw = await complete({ system, text: prompt, maxTokens })
  } catch (e) {
    return { ok: false, reason: 'bucket-throw:' + String((e && e.message) || e).slice(0, 60), raw: '' }
  }
  const { match } = parseBucket(raw, Math.min(list.length, MAX_SHOW))
  if (!match) return { ok: true, bucketId: null, rep: null, isNew: true, reason: 'no-match', raw: String(raw || '').slice(0, 160) }
  const rep = list[match - 1]
  return { ok: true, bucketId: rep ? String(rep.id) : null, rep: rep || null, isNew: false, raw: String(raw || '').slice(0, 160) }
}

/**
 * 批量判桶：一条链的所有句子一次问完（2026-11-30）。
 *
 * 为什么批量：单句问一次，五段链就是五次调用、五秒，塞不进提交（那边预算 5 秒）。
 * 整条链 + 全部代表一次发出去，一次调用就判完。
 */
export function buildBatchBucketPrompt(texts, reps) {
  const list = reps.slice(0, MAX_SHOW).map((r, i) => `${i + 1}. ${r.text}`).join('\n')
  const system = [
    '你在判断：下面这些新句子，每一句跟已有的「桶代表」里哪一个是同一件事。',
    '只比较意思，不比较用词。说法完全不同但指的是同一件事，就算同一个。',
    '',
    '规则：',
    '1. 只回 JSON，不要解释。格式：{"matches":[2,0,1]}',
    '2. matches 的长度必须等于新句子的条数，按顺序一一对应。',
    '3. 数字是代表的编号；没有一个真跟它是一件事，就填 0。',
    '4. 拿不准填 0——宁可开新桶，不要硬塞。',
    '5. 「相关」不算同一件事：一个是目标一个是手段，不算。',
  ].join('\n')
  const newList = texts.map((t, i) => `${i + 1}. ${String(t || '')}`).join('\n')
  const text2 = '新句子（共 ' + texts.length + ' 句）：\n' + newList + '\n\n已有桶代表：\n' + (list || '（没有）') + '\n\n回 JSON。'
  return { system, text: text2 }
}

/** 解析批量桶判定。长度对齐、越界归 0。解析不了返回 null。 */
export function parseBatchBucket(raw, count, repCount) {
  const s = String(raw || '')
  const m = s.match(/\{[\s\S]*\}/)
  if (!m) return null
  let obj = null
  try { obj = JSON.parse(m[0]) } catch { return null }
  const arr = obj && Array.isArray(obj.matches) ? obj.matches : null
  if (!arr) return null
  const out = []
  for (let i = 0; i < count; i++) {
    const n = Number(arr[i])
    out.push(Number.isFinite(n) && n >= 1 && n <= repCount ? Math.floor(n) : 0)
  }
  return out
}

/**
 * 整条链判桶：一次调用。
 * @returns { ok, matches:[{ text, bucketId, isNew }], reason }
 */
export async function assignBucketsBatch({ texts, reps, complete, maxTokens = 400 } = {}) {
  const list = (Array.isArray(texts) ? texts : []).map((t) => String(t || '').trim()).filter(Boolean)
  if (!list.length) return { ok: false, reason: 'no-text', matches: [] }
  const rl = (Array.isArray(reps) ? reps : []).slice(0, MAX_SHOW)
  // 一个代表都没有：每句自己开新桶。
  if (!rl.length) return { ok: true, matches: list.map((t) => ({ text: t, bucketId: null, isNew: true })), reason: 'first-bucket' }
  if (typeof complete !== 'function') return { ok: false, reason: 'no-complete', matches: [] }
  const { system, text } = buildBatchBucketPrompt(list, rl)
  let raw = ''
  try {
    raw = await complete({ system, text, maxTokens })
  } catch (e) {
    return { ok: false, reason: 'bucket-throw:' + String((e && e.message) || e).slice(0, 60), matches: [] }
  }
  const nums = parseBatchBucket(raw, list.length, rl.length)
  if (!nums) return { ok: false, reason: 'bucket-no-json', matches: [], raw: String(raw || '').slice(0, 200) }
  const matches = list.map((t, i) => {
    const n = nums[i]
    if (!n) return { text: t, bucketId: null, isNew: true }
    const rep = rl[n - 1]
    return { text: t, bucketId: rep ? String(rep.id) : null, isNew: false }
  })
  return { ok: true, matches, raw: String(raw || '').slice(0, 200) }
}

/**
 * 桶的增长率估算：给定节点数与代表数，返回平均桶大小。
 * 用来验「桶数应该远小于节点数」。
 */
export function bucketStats(nodeCount, repCount) {
  const n = Math.max(0, Number(nodeCount) || 0)
  const r = Math.max(0, Number(repCount) || 0)
  if (!n) return { nodes: 0, reps: 0, avgSize: 0, ratio: 0 }
  return { nodes: n, reps: r, avgSize: r ? Number((n / r).toFixed(2)) : 0, ratio: r ? Number((r / n).toFixed(3)) : 0 }
}
