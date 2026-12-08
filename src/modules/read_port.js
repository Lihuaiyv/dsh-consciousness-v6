/**
 * 读口 · 统一出口（P3 第一步）：四路候选挑一条，一轮最多一条。
 *
 * 开关 `read.port.unified` 默认 off（旧路：事件行自己拼）。翻 on 才用这个口；
 * 删掉 flag 就回旧路。预算：单条 ≤60 字（约 30 token），远小于读口的 800。
 *
 * 还没做（见问题登记 D30）：同分时「主一条 + 副一句」；写链/读口预算分开；
 * 各路小配额。现在就是一个口、一条。
 */
import { collectCandidates, pickOne } from './candidate_pool.js'
import { forgottenTurnIds, turnRefsOfCandidate } from './visibility.js'
import { planInjection } from './planner.js'
import { recordSurfaced } from './surfacing.js'
import { getFlag, setFlag } from '../kernel.js'
import { budgetOf as injectBudgetOf } from './inject_budget.js'
import { recordInject } from './event_causal_read.js'

export function unifiedReadOn(db, aid) {
  // 用 flags 一行切，跟 memory.episode.write 同一套：删掉即回旧路。
  try {
    const r = db.prepare("SELECT value FROM flags WHERE key='read.port.unified'").get()
    return !!r && String(r.value).toLowerCase() === 'on'
  } catch {
    return false
  }
}

const TAG = { event: '想起', loop: '还挂着', memory: '记忆', pulse: '念头', thread: '' }

/** 挑一条，返回 { source, id, text, line }；没有就 null。 */
export function pickReadLine(db, aid, { query = '', memories = [] } = {}) {
  try {
    const cands = collectCandidates(db, aid, { query, memories, limit: 3 })
    // 2026-12-07（W1-6b）：被忘的那一轮不许靠联想再被带出来。
    const forgotten = forgottenTurnIds(db, aid)
    const kept = cands.filter((c) => {
      for (const t of turnRefsOfCandidate(db, aid, c)) if (forgotten.has(t)) return false
      return true
    })
    const one = pickOne(kept)
    if (!one) return null
    // 2026-12-08（W3-3）：planner 先跑影子——只记账（预算/去哪条），不改注入。
    try {
      if (String(getFlag(db, 'inject.planner') || 'off') === 'shadow') {
        const plan = planInjection(kept)
        const total = Object.values(plan.tokens).reduce((a, b) => a + Number(b || 0), 0)
        setFlag(db, 'inject.planner.shadow', JSON.stringify({
          at: new Date().toISOString(),
          kept: plan.kept.length, dropped: plan.dropped.length,
          bySource: plan.bySource, tokens: plan.tokens, total,
          picked: one.source,
        }))
      }
    } catch { /* 记账失败不影响挑条 */ }
    // W5：因果线（thread）自带完整格式，不截 60、不套 TAG，长度由 readLineV2 的 ≤200 预算管；
    // 其它来源仍按一行 ≤60 字（read_port 头注释的契约只对非 thread 来源）。
    const text = one.source === 'thread'
      ? String(one.text || '').replace(/\s+/g, ' ').trim()
      : String(one.text || '').replace(/\s+/g, ' ').trim().slice(0, 60)
    if (!text) return null
    // 2026-12-08（竖审 W3V2-03）：记账只在统一口做一次——pick 与 inject 的字数天然一致；
    // surfaced_items 用真写口 recordSurfaced（markSurfaced 只动 hot_events，对 ev2_ 是空转）。
    try {
      const line = one.source === 'thread' ? text : '〔' + (TAG[one.source] || '想起') + '〕' + text
      const at = new Date().toISOString()
      // W5（审查 P1-12）：记的是「挑中」不是「真进提示词」，加 stage 区分
      db.prepare('INSERT INTO events(id, agent_id, type, payload, created_at) VALUES(?,?,?,?,?)').run(
        'evt_' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
        aid, 'read.port.pick', JSON.stringify({ source: one.source, id: one.id, chars: line.length, stage: 'pick' }), at)
      if (one.source === 'thread') {
        // W5（审查 P1-2）：因果线只记 event.causal.inject，不再混写 event.inject（那是事件标题的账），
        // 否则统计口径会把线算成「事件标题注入」。
        try { recordInject(db, aid, { seed: one.id, edgeIds: (one.meta && one.meta.edges) || [], chars: line.length }, { channel: 'read_port' }) } catch { /* 只记账 */ }
      } else {
        // 2026-12-08（W3 审查 P1-6）：event.inject 以前写死 budget:0/cut:false，审计看到的截断信息全是假的。
        const injBudget = Number(injectBudgetOf(db, aid, 'memory')) || 0
        db.prepare('INSERT INTO events(id, agent_id, type, payload, created_at) VALUES(?,?,?,?,?)').run(
          'evt_' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
          aid, 'event.inject', JSON.stringify({ id: one.id, chars: line.length, budget: injBudget, cut: injBudget > 0 && line.length > injBudget, channel: 'read_port' }), at)
      }
      try { recordSurfaced(db, aid, [{ id: one.id, text: line, via: 'cue', ref_kind: String(one.id).split('_')[0] }]) } catch { /* surfaced 失败不影响挑条 */ }
    } catch { /* 记账失败不影响挑条 */ }
    return {
      source: one.source, id: one.id, text, line: one.source === 'thread' ? text : `〔${TAG[one.source] || '想起'}〕${text}`,
      // 2026-12-07（W1-1）：网页壳要靠这些字段渲染与记账；以前只给 line，features.js 读 id/title/story 全是 undefined。
      title: text, story: String(one.detail || ''), score: Number(one.score) || 0,
      want: one.meta && one.meta.want, weight: one.meta && one.meta.weight, status: one.meta && one.meta.status,
    }
  } catch {
    return null
  }
}
