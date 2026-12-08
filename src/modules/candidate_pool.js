/**
 * 候选池（P3 的地基）：把各路「想起」收成一种形状，**只出候选，不直接进提示词**。
 *
 * 2026-11-13：现在五条通道各拼各的（检索 / 事件 / pulse / 情绪 / 引语 / 开环），
 * 互不知道、抢同一个 800。这里先把「形状」统一：
 *   { source, id, text, detail, score, confidence, meta }
 * 排序与预算由调用方（将来的 planner）决定，本模块不写库、不碰提示词。
 *
 * 2026-11-24：已经有人调用。`features.js` 和 `read_port.js` 都走 `collectCandidates`。
 * 头上那句「未接线」是 11-13 的，过期了。
 *
 * TODO（2026-11-16 主人定）：**先只用一个口**——自动浮上来的只放一条。
 * 以后优化（不在本周）：
 *   1) 同分时允许「主一条 + 副一句」，副的只带出处、不展开；
 *   2) 预算分开：写链一份、读口一份；读口内部检索/事件/情绪/开环各给一个小配额，再留总上限兜底，别再抢同一个 800。
 * 验收：注入 token 中位不涨 >10%，命中率不掉。见问题登记 D30。
 */
import { recallEvents } from './event_recall.js'
import { readLineV2 } from './event_causal_read.js'
import { seedsV2 } from './event_causal_read.js'
import { pendingLoops } from '../parts/loops/index.js'
import { getFlag, setFlag } from '../kernel.js'

/**
 * 收集候选。
 * @param {object} opt
 *  - query: 这句话（用于事件撞抓手）
 *  - memories: 已召回的记忆（调用方从 retrieve 拿，形状 {id,text,score,type,band,confidence}）
 *  - limit: 每路最多取几条
 */
export function collectCandidates(db, aid, opt = {}) {
  const out = []
  const query = String(opt.query || '').trim()
  const limit = Math.max(1, Math.min(20, Number(opt.limit) || 3))

  // 1) 事件：撞抓手。2026-12-08（W3-1）种子切活库：on 走 seedsV2（events_v2），shadow 两边都算只记账，
  //    off 走旧路（recallEvents → 冻结的 hot_events）。want 在新路上降权到 0（件不拿旧想头）。
  if (query) {
    const v2 = String(getFlag(db, 'read.port.v2') || 'off')
    if (v2 === 'off') {
      try {
        const r = recallEventsSafe(db, aid, query, { limit })
        for (const it of r.items || []) {
          out.push({
            source: 'event', id: it.id, text: it.title, detail: it.story,
            score: Number(it.score) || 0, confidence: 0.8,
            meta: { want: it.want, weight: it.weight, status: it.status },
          })
        }
      } catch { /* 事件库没有也不影响别的路 */ }
    } else {
      let seeds = []
      try { seeds = seedsV2(db, aid, query, { limit }) } catch { seeds = [] }
      if (v2 === 'on') {
        for (const s of seeds) {
          out.push({
            source: 'event', id: s.id, text: s.title, detail: '',
            score: Number(s.score) || 0, confidence: 0.8,
            meta: { want: 0, weight: 0.5, status: null, v2: true },
          })
        }
      } else {
        // shadow：新路只记账，注入仍走旧路
        try {
          const old = recallEventsSafe(db, aid, query, { limit })
          setFlag(db, 'read.port.v2.shadow', JSON.stringify({
            at: new Date().toISOString(),
            v2: seeds.map((s) => s.id).slice(0, 5),
            old: (old.items || []).map((i) => i.id).slice(0, 5),
          }))
          for (const it of old.items || []) {
            out.push({
              source: 'event', id: it.id, text: it.title, detail: it.story,
              score: Number(it.score) || 0, confidence: 0.8,
              meta: { want: it.want, weight: it.weight, status: it.status },
            })
          }
        } catch { /* shadow 记账失败不影响注入 */ }
      }
    }
  }

  // 2) 记忆：不在这里重跑检索，由调用方传进来
  for (const m of Array.isArray(opt.memories) ? opt.memories : []) {
    if (!m || !m.id) continue
    out.push({
      source: 'memory', id: m.id, text: String(m.text || ''),
      score: Number(m.score != null ? m.score : (m.heat || m.weight || 0.5)),
      confidence: Number(m.confidence != null ? m.confidence : 0.6),
      meta: { type: m.type, band: m.band },
    })
  }

  // 3) pulse：队列里的候选。**只有 surface.direct 开着才参与**——关着时「只排不消费」，
  //    拿它来争这一行等于每轮都提同一条旧念头（2026-11-15 实测 29/30 轮被它赢）。
  try {
    const direct = String(getFlag(db, 'surface.direct') || 'off') === 'on'
    if (direct) {
      const rows = db.prepare(`SELECT id, memory_id, reason, created_at FROM surface_queue
        WHERE agent_id=? AND state='pending' ORDER BY created_at DESC LIMIT ?`).all(aid, limit)
      for (const r of rows) {
        out.push({ source: 'pulse', id: r.memory_id || r.id, text: '', score: 0.45, confidence: 0.4, meta: { reason: r.reason } })
      }
    }
  } catch { /* 老库没有队列 */ }

  // 5) thread：因果库的一句线（W5，2026-12-08）——event.causal.inject 开着才接。
  //    线自带「（「B」是接着「A」来的…）」的格式，不套 TAG 前缀；seed/edgeIds 留给记账。
  if (query) {
    try {
      if (String(getFlag(db, 'event.causal.inject') || 'off') === 'on') {
        const r = readLineV2(db, aid, query, { budget: 200 })
        if (r && r.text) out.push({ source: 'thread', id: r.seed, text: r.text, detail: '', score: 0.62, confidence: 0.7, meta: { edges: r.edgeIds || [], chars: r.chars } })
      }
    } catch { /* 线读不出来不影响别的路 */ }
  }

  // 4) 开环：答应过 / 到点的事。只取「到点或该提了」的，并且沿用 loops 自己的节流（6h、提满 5 次自动收）。
  try {
    const rows = pendingLoops(db, aid, { limit: Math.min(2, limit) })
    for (const r of rows) {
      out.push({ source: 'loop', id: r.id, text: String(r.text || ''), score: 0.5, confidence: 0.5, meta: { due_at: r.due_at, state: r.state } })
    }
  } catch { /* 老库没有开环 */ }

  return out
}

/** 排序 + 去重（同一件事只留一条）。不丢弃，只排队。 */
export function rankCandidates(list, { limit = 3 } = {}) {
  const seen = new Set()
  const out = []
  const sorted = [...(list || [])].sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
  for (const c of sorted) {
    if (!c) continue
    // 事件按 id 去重；其余按正文前 80 字（同一句话别占两个名额）
    const key = c.source === 'event' ? 'event:' + c.id : 'text:' + String(c.text || c.id || '').slice(0, 80)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(c)
    if (out.length >= Math.max(1, limit)) break
  }
  return out
}

/** 一轮只留一条「自己想起」。 */
export function pickOne(list) {
  // 2026-12-08（W5/D147）：因果线优先——但要和 seed 对齐：readLineV2 会跳过「没有出边的最高分种子」，
  // 若线来自次匹配件，直接优先会压掉最高分事件。只在 thread 的件就是最高分候选时才优先。
  const best = rankCandidates(list, { limit: 1 })[0] || null
  const th = (list || []).find((c) => c && c.source === 'thread')
  if (th && best && th.id === best.id) return th
  return best
}

/** 事件撞手抓的薄封装：没表/没模型都不该让候选池整段挂掉。 */
function recallEventsSafe(db, aid, query, opt) {
  try {
    return recallEvents(db, aid, query, opt)
  } catch {
    return { items: [] }
  }
}
