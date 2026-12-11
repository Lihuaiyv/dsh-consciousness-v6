/**
 * P4 夜间巩固
 *
 * 每天 23:00 跑一次，把当天的原始对话压成能用的东西：
 *   ① 给当天各会话补纪要（T2）
 *   ② 用纪要给当天写日记（T3，第二天就是「昨天的日记」）
 *   ③ 重算热度与档位（T1 的 short/mid/long）
 *   ④ 顺手清理过期日志与队列
 *
 * 23:00 准点跑。关机 / 休眠 / 进程被挂起错过的，不丢：
 * dueDiaryDays() 会在下次启动或每半小时的兜底检查里，把「到点没写、但还有原料」
 * 的那几天按天补上，补的那几篇标 late=1（前端显示「补写」）。
 * 没有模型也能跑：纪要/日记的模板版本来就是确定性的。
 */

import { now } from '../db.js'
import { nid, getParam, getFlag, setFlag, model } from '../kernel.js'
// W7 事实候选影子（2026-12-10）：只落 flags，不写 memory_items。
import { runFactCandidateStep, candidateFlagKey, fragmentFingerprint, selfmarkReviewStep, pruneSelfmarkFlags } from './fact_candidate.js'
import { promoteSelfMarks } from './fact_promote.js'
import { rescoreFacts } from './fact_score.js'
// W9 动机夜间步（2026-12-11）：切块 → 起名 → 挂枝 → 写 motive_blocks / motive_leaves（shadow）。
import { runMotiveNight } from './motive_night.js'
// 2026-11-13：工作模式整轮顺延夜巡——模型重活（日记/巩固/反思/自我记忆）等切回日常再补。
import { isWorkMode } from './work_mode.js'
import { writeNote } from './selfnote.js'
import { growWorldview } from './worldview.js'
import { growLifeview } from './lifeview.js'
import { buildDiary } from './archive.js'
import { repairPending, repairOldDiaries } from './diary.js'
import { writeSelfDay, writeSelfInsight } from './self_memory.js'
import { writeSelfPattern } from './self_pattern.js'
import { refreshHeat } from './tiers.js'
import { tickTemps } from './temps.js'
import { pruneRetrievalLog } from './retrieval_log.js'
import { pruneQueue } from './extract_queue.js'
import { pruneSurfaced } from './surfacing.js'
import { consolidatePending, canConsolidate, reflectFrom, reflectCursor } from './consolidate.js'
import { prune as pruneAxisEvidence } from './axis_evidence.js'
import { scan as scanPersona } from './self_scan.js'
import { run as runPersonaJudge } from './persona_judge.js'
import { run as runProbes } from './persona_probe.js'
import { auditTimeline } from './timeline.js'
import { judgeDay } from './pair_judge.js'
import { reconcileClaims } from './claim_state.js'
import { rejudgePendingConflicts } from './memory.js'

/** 本地日期（不要用 toISOString，那是 UTC，跨零点会错一天）。 */
export function localDay(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}

/** 这天有没有写日记的原料：原文 / 纪要 / 当天记下的事实。 */
export function hasDiaryMaterial(db, aid, day) {
  try {
    if (db.prepare('SELECT 1 FROM fragments WHERE agent_id=? AND day=? LIMIT 1').get(aid, day)) return true
  } catch { /* 老库还没有原文层 */ }
  try {
    if (db.prepare('SELECT 1 FROM episodes WHERE agent_id=? AND day=? LIMIT 1').get(aid, day)) return true
  } catch { /* 老库还没有纪要层 */ }
  try {
    return !!db.prepare(`SELECT 1 FROM memory_items
      WHERE agent_id=? AND status='active' AND invalid_at IS NULL AND substr(created_at,1,10)=? LIMIT 1`).get(aid, day)
  } catch { return false }
}

/**
 * 到点但还没写的日子（升序）。
 * 今天要过了 hour 才算到期；更早的每天都算。最多回看 backfillDays 天
 * （0 = 不补，只在到点那一刻写当天）。
 */
export function dueDiaryDays(db, aid, opt = {}) {
  const t = new Date(Number(opt.from) || Date.now())
  const hour = Math.min(23, Math.max(0, Number(opt.hour ?? 23)))
  const backfill = Math.min(30, Math.max(0, Number(opt.backfillDays ?? 7)))
  const out = []
  for (let i = backfill; i >= 0; i--) {
    if (i === 0 && t.getHours() < hour) continue
    const day = localDay(new Date(t.getFullYear(), t.getMonth(), t.getDate() - i))
    if (db.prepare('SELECT 1 FROM diaries WHERE agent_id=? AND day=?').get(aid, day)) continue
    out.push(day)
  }
  return out
}

export function lastConsolidation(db, aid) {
  try {
    return db.prepare('SELECT * FROM consolidation_log WHERE agent_id=? ORDER BY day DESC LIMIT 1').get(aid) || null
  } catch { return null }
}

export function consolidationLog(db, aid, days = 14) {
  const since = localDay(new Date(Date.now() - Math.max(1, Number(days) || 14) * 86400000))
  try {
    return db.prepare('SELECT * FROM consolidation_log WHERE agent_id=? AND day>=? ORDER BY day DESC LIMIT 60')
      .all(aid, since)
      .map((r) => {
        let steps = []
        try { steps = JSON.parse(r.steps || '[]') } catch { steps = [] }
        return { ...r, steps, ok: Number(r.ok) === 1 }
      })
  } catch { return [] }
}

/**
 * W4 因果判边的一步（夜间管线用；和后台 worker 共用同一份账与一把锁）。
 * 只判「切事 v2 已收（doneAt）、早于本地今天」的天，按时间从早到晚、一次一天；
 * 开关 event.causal.write=on 才跑；失败不写 rejected（只在 event_causal_link 里记 fail 账）。
 */
export async function causalLinkStep(db, aid, { opt = {} } = {}) {
  let writeOn = false
  try { writeOn = String(getFlag(db, 'event.causal.write') || 'off') === 'on' } catch { writeOn = false }
  if (!writeOn) return { ok: true, skipped: 'off' }
  const L = await import('./event_causal_link.js')
  const tok = L.acquireTickLock(db, { by: 'nightly', ttlMs: 30 * 60e3 })
  if (!tok) return { ok: true, skipped: 'busy' }
  try {
    const swept = L.sweepDangling(db, aid)
    let intraOn = false
    try { intraOn = String(getFlag(db, 'event.causal.intra') || 'off') === 'on' } catch { intraOn = false }
    const days = L.daysToJudge(db, aid, { today: localDay(new Date()), limit: 1, intra: intraOn })
    if (!days.length) return { ok: true, swept, days: 0 }
    const complete = typeof opt.causalComplete === 'function' ? opt.causalComplete : L.localCompleteFor(db)
    const canContinue = () => true
    // 2026-12-09（v2/shadow）：影子期只记账不写边；修正/投票也走开关，默认全关
    let shadowOn = false
    let reviseOn = false
    let voteN = 0
    try { shadowOn = String(getFlag(db, 'event.causal.shadow') || 'off') === 'on' } catch { shadowOn = false }
    try { reviseOn = String(getFlag(db, 'event.causal.revise') || 'off') === 'on' } catch { reviseOn = false }
    try { voteN = Number(getFlag(db, 'event.causal.vote') || 0) || 0 } catch { voteN = 0 }
    const sum = await L.judgeDay(db, aid, days[0], { complete, canContinue, lockToken: tok, shadow: shadowOn, revise: reviseOn, vote: voteN })
    let intra = null
    if (intraOn && !sum.stopped) {
      try { intra = await L.judgeIntraDay(db, aid, days[0], { complete, canContinue, lockToken: tok }) } catch (e) { intra = { error: String((e && e.message) || e).slice(0, 120) } }
    }
    return {
      ok: !sum.failed, swept, day: days[0], events: sum.events, judged: sum.judged,
      // 2026-12-08（横审 P2-1）：别占用 `skipped` 这个「跳过标记」的字段（_summary 用 !!skipped 判），
      // 事件级的跳过数单独叫 skippedEvents。
      skippedEvents: sum.skipped, failed: sum.failed, calls: sum.calls, wrote: sum.wrote,
      shadow: sum.shadowed || 0, shadowOn, reviseOn, vote: voteN,
      byKind: sum.byKind, byStatus: sum.byStatus, stopped: sum.stopped, intra,
    }
  } finally { L.releaseTickLock(db, tok) }
}

/**
 * W7 ②b 事实候选影子步（地基 §5、§11）。
 * - 开关 memory.facts.candidate.shadow（默认 off）：off 整步跳过、不写 flags、不调模型。
 * - 幂等：当天 user 碎片指纹没变就 skipped:'done'（同日重跑不重复调用）。
 * - 只写 flags + pipeline_runs；**一行 memory_items 都不写**。
 */
export async function factCandidateStep(db, aid, day, { opt = {} } = {}) {
  let on = false
  try { on = String(getParam(db, aid, 'memory.facts.candidate.shadow') || 'off') === 'on' } catch { on = false }
  if (!on) return { ok: true, skipped: 'off' }

  const key = candidateFlagKey(day)
  const fp = fragmentFingerprint(db, aid, day)
  if (!fp) return { ok: true, skipped: 'no-fragments' }
  try {
    if (String(getFlag(db, key + '.doneAt') || '') === fp) return { ok: true, skipped: 'done', fp }
  } catch { /* 没 flags 表就继续跑 */ }

  const t0 = Date.now()
  let res
  try {
    let complete = opt.factComplete
    if (typeof complete !== 'function') {
      const L = await import('./local_llm.js')
      complete = (req) => L.localComplete(db, { ...req, label: 'batch:fact-candidate', block: 'night' })
    }
    let maxChars = 6000
    try { maxChars = Number(getParam(db, aid, 'memory.facts.candidate.maxchars') || 0) || 6000 } catch { maxChars = 6000 }
    let explicit = 'off'
    try { explicit = String(getParam(db, aid, 'memory.facts.explicit') || 'off') === 'on' ? 'on' : 'off' } catch { explicit = 'off' }
    res = await runFactCandidateStep({
      db, aid, day, complete,
      params: { shadow: 'on', maxChars, explicit, setFlag: (k, v) => setFlag(db, k, v) },
    })
  } catch (e) {
    res = { ok: false, reason: 'error', error: String((e && e.message) || e).slice(0, 200) }
  }
  const ms = Date.now() - t0
  try {
    db.prepare(`INSERT INTO pipeline_runs(id,agent_id,day,step,ok,failed,ms,at,detail) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(nid('pr_'), aid, day, 'fact-candidate', res.ok ? 1 : 0, res.ok ? 0 : 1, ms, now(), JSON.stringify(res).slice(0, 1000))
  } catch { /* 记账失败不拖垮夜巡 */ }

  if (res && res.ok && !res.skipped) {
    try { setFlag(db, key + '.doneAt', fp) } catch { /* 同上 */ }
    try { pruneFactCandidateFlags(db, day) } catch { /* 同上 */ }
  }
  return { ...res, day, ms, fp }
}

/** 只留最近 retain_days 天的影子 flags（默认 7；地基要求勿动生产对照）。 */
export function pruneFactCandidateFlags(db, today, retainDays = 7) {
  const keep = Math.max(1, Number(retainDays) || 7)
  const rows = db.prepare(`SELECT key FROM flags WHERE key LIKE 'memory.fact.candidates.shadow.%'`).all()
  const cut = new Date(today + 'T00:00:00')
  cut.setDate(cut.getDate() - keep)
  let removed = 0
  for (const r of rows) {
    const m = String(r.key).match(/(\d{4}-\d{2}-\d{2})(?:\.doneAt)?$/)
    if (!m) continue
    if (m[1] < localDay(cut)) {
      try { db.prepare('DELETE FROM flags WHERE key=?').run(r.key); removed++ } catch { /* 单条失败不影响 */ }
    }
  }
  return removed
}

/**
 * 巩固某一天。已经做过就跳过（除非 force）。
 * @returns {Promise<{day:string, skipped?:boolean, steps:Array}>}
 */
export async function runNightly(db, aid, opt = {}) {
  const day = String(opt.day || localDay(new Date(Date.now() - 86400000)))
  // 2026-11-13：工作模式只跳「要模型的步骤」，免费的整理照跑（纪要 / 热度 / 清理 / 对账）。
  // 需要理解的（日记 / 巩固 / 反思 / 自我记忆 / 判定）等切回日常那一晚再补——原文不会丢。
  const wm = !opt.force && isWorkMode(db, aid)
  if (!opt.force) {
    const done = db.prepare('SELECT 1 FROM consolidation_log WHERE agent_id=? AND day=?').get(aid, day)
    if (done) return { day, skipped: true, steps: [], reason: '这天已经做过' }
  }
  const t0 = Date.now()
  const steps = []
  const push = (name, extra = {}) => steps.push({ step: name, ...extra })

  // ① / ①b 六轮一收的纪要（buildEpisode）2026-11-22 已删：
  //     不再由对话或夜巡生成；日记和开场改读事行表（affair_rows）。
  //     老纪要还在库里，读不到事行时仍能退回。

  // ② 写这一天的日记（补写时 late=1：写的时候已经不是那一天了）
  // 顺序：先补历史待补（昨天没写成的），再写今天，最后看有没有旧 rules/stub 篇可自愈。
  let diary = null
  let repair = null
  let rewriteOld = null
  const late = localDay(new Date()) === day ? 0 : 1
  // 2026-12-03（主人）：工作模式继续当旧东西的阀门，但日记这一格单独放行——
  // 「过日子」的那一笔不该跟着那些旧加工一起停。memory.diary.in_work=off 回老行为。
  const diaryWorkOff = wm && String(getParam(db, aid, 'memory.diary.in_work') || 'on') === 'off'
  if (diaryWorkOff) {
    push('diary', { ok: true, skipped: 'work' })
  } else try {
    const ropts = {}
    if (typeof opt.chat === 'function') ropts.chat = opt.chat
    try { repair = await repairPending(db, aid, { ...ropts, limit: 1 }) } catch (e) { repair = { error: String(e && e.message) } }
    const has = db.prepare('SELECT 1 FROM diaries WHERE agent_id=? AND day=?').get(aid, day)
    if (!has) {
      const dopts = { summarize: opt.summarize || null, late }
      // 只有调用方真的给了 chat 才写进 opt：没给时让 diary 自己去问全局模型。
      if (typeof opt.chat === 'function') dopts.chat = opt.chat
      // 2026-12-08（W2#6）：工作模式走短版（件标题 + 摘要拼，不调模型）。
      // 开关默认 off——默认行为不变；打开后工作日的日记是骨架稿，日常日仍是原版。
      // 只对「当天」按当前模式判短版：补写前几天时用的是今天的 agents.mode，套到过去会误伤。
      if (wm && day === localDay(new Date()) && String(getParam(db, aid, 'memory.diary.short.work') || 'off') === 'on') dopts.short = true
      diary = await buildDiary(db, aid, day, dopts)
    }
    try { rewriteOld = await repairOldDiaries(db, aid, ropts) } catch (e) { rewriteOld = { error: String(e && e.message) } }
    push('diary', {
      ok: true,
      built: diary && diary.text ? diary.day : null,
      skipped: !has && !diary,
      late,
      source: diary ? diary.source : (has ? 'existing' : null),
      fail_reason: diary ? diary.fail_reason || null : null,
      pending: !!(diary && diary.pending),
      scenes: diary && Array.isArray(diary.scenes) ? diary.scenes.length : 0,
      repair,
      rewrite_old: rewriteOld,
    })
  } catch (e) {
    push('diary', { ok: false, error: String(e && e.message) })
  }

  // ②b 事实候选影子（W7）：要模型的步，工作模式按夜巡规矩跳过；开关默认 off。
  // 只落 flags，不写 memory_items；同日碎片没变就 skipped:'done'。
  if (wm) push('fact_candidate', { ok: true, skipped: 'work' })
  else try { push('fact_candidate', await factCandidateStep(db, aid, day, { opt })) } catch (e) { push('fact_candidate', { ok: false, error: String((e && e.message) || e).slice(0, 120) }) }

  // ②d 动机库夜间步（W9）：切块 → 起名 → 挂枝 → 写 motive_blocks / motive_leaves。
  // 要模型的步，工作模式跳过。motive.four 跟设置页同一档：off 整步不做；shadow / on 写三张表，不进提示词。
  if (wm) push('motive_night', { ok: true, skipped: 'work' })
  else try { push('motive_night', await runMotiveNight(db, aid, day, opt)) } catch (e) { push('motive_night', { ok: false, error: String((e && e.message) || e).slice(0, 120) }) }

  // ②c 自标事实夜里判账：白天的 mark_fact 只是入料，这里规则筛 keep/drop，
  // 只写 memory.fact.review.<aid>.<day>。selfmark=off 跳过。这一步不写 fact_struct。
  try {
    const r = selfmarkReviewStep(db, aid, day)
    let retain = 7
    try { retain = Number(getParam(db, aid, 'memory.facts.selfmark.retain_days') || 0) || 7 } catch { retain = 7 }
    try { r.pruned = pruneSelfmarkFlags(db, day, retain) } catch { r.pruned = 0 }
    push('selfmark_review', r)
  } catch (e) { push('selfmark_review', { ok: false, error: String((e && e.message) || e).slice(0, 120) }) }

  // ②d 自标升格：默认 on，把上一行判成 keep 的写进 fact_struct。off 不写；dry 只把计划记进 flags。
  try {
    // 读不到就当没开，不把半截开关写成事实。读到空串则用目录默认 on。
    let pm = 'off'
    try {
      const raw = getParam(db, aid, 'memory.facts.selfmark.promote')
      pm = (raw == null || raw === '') ? 'on' : String(raw)
    } catch { pm = 'off' }
    if (pm === 'off') push('selfmark_promote', { ok: true, skipped: 'off' })
    else {
      const pr = promoteSelfMarks(db, aid, { day, dryRun: pm !== 'on' })
      if (pr && pr.dryRun) { try { setFlag(db, 'memory.fact.promote.' + aid + '.' + day, JSON.stringify(pr)) } catch { /* flags 写不进只是没账 */ } }
      push('selfmark_promote', pr)
    }
  } catch (e) { push('selfmark_promote', { ok: false, error: String((e && e.message) || e).slice(0, 120) }) }

  // ②e 读口权重：重算所有 live 事实的「像事实」分（只排续，不删数据）。
  try { push('fact_rescore', rescoreFacts(db, { day })) } catch (e) { push('fact_rescore', { ok: false, error: String((e && e.message) || e).slice(0, 120) }) }

  // ③ 重算热度档位 + 推进温度状态机（P5）
  try {
    const counts = refreshHeat(db, aid)
    const moved = tickTemps(db, aid)
    push('heat', { ok: true, counts, temps: moved.length })
  } catch (e) {
    push('heat', { ok: false, error: String(e && e.message) })
  }

  // ④ 清理过期日志与队列
  try {
    const logs = pruneRetrievalLog(db, aid)
    const queued = pruneQueue(db, aid)
    const surfaced = pruneSurfaced(db, 60)
    push('prune', { ok: true, retrieval_log: logs, extract_queue: queued, surfaced })
  } catch (e) {
    push('prune', { ok: false, error: String(e && e.message) })
  }

  // ⑤ 用模型把重复的自省/摘要合并掉（没有模型就跳过，不拖慢巩固）
  if (wm) {
    push('memory_merge', { ok: true, skipped: 'work' })
  } else try {
    if (opt.merge !== false && canConsolidate()) {
      const m = await consolidatePending(db, aid, { limit: Math.max(1, Math.min(10, Number(opt.mergeLimit) || 3)) })
      push('memory_merge', { ok: !!m.ok, merged: m.done || 0, dropped: m.dropped || 0, failed: m.failed || 0, left: m.left || 0 })
    } else {
      push('memory_merge', { ok: true, skipped: true, reason: opt.merge === false ? 'off' : 'no model' })
    }
  } catch (e) {
    push('memory_merge', { ok: false, error: String(e && e.message) })
  }

  // ⑤b 累计重要性到线：白天没来得及压的流水账，这里补一次反思
  if (wm) {
    push('memory_reflect', { ok: true, skipped: 'work' })
  } else try {
    const need = Math.max(0.5, Math.min(50, Number(getParam(db, aid, 'memory.reflect.acc')) || 5))
    const cur = reflectCursor(db, aid)
    const acc = Number(cur.acc || 0)
    if (opt.merge !== false && acc >= need && canConsolidate()) {
      const r = await reflectFrom(db, aid)
      push('memory_reflect', { ok: !!r.ok, keep: r.keep, members: r.members || 0, superseded: r.superseded || 0, reason: r.reason })
    } else {
      push('memory_reflect', { ok: true, skipped: true, acc, need, reason: opt.merge === false ? 'off' : (acc < need ? 'below' : 'no model') })
    }
  } catch (e) {
    push('memory_reflect', { ok: false, error: String(e && e.message) })
  }

  // ⑤c 她自己的记忆：当天有素材就写一条「今天我怎么过的」（第一人称，一天一条）。
  if (wm) {
    push('self_day', { ok: true, skipped: 'work' })
  } else try {
    const sd = await writeSelfDay(db, aid, day, typeof opt.chat === 'function' ? { chat: opt.chat } : {})
    push('self_day', { ok: !!sd.ok, skipped: sd.skipped || null, id: sd.id || null, why: sd.why || null, n: Number.isFinite(sd.n) ? sd.n : null })
  } catch (e) {
    push('self_day', { ok: false, error: String(e && e.message) })
  }

  // ⑤e 她自己的记忆：日子攒够了，再写一条「今晚想明白的一件事」（不是流水账）。
  if (wm) {
    push('self_insight', { ok: true, skipped: 'work' })
  } else try {
    const si = await writeSelfInsight(db, aid, day, typeof opt.chat === 'function' ? { chat: opt.chat } : {})
    push('self_insight', { ok: !!si.ok, skipped: si.skipped || null, id: si.id || null, why: si.why || null, n: Number.isFinite(si.n) ? si.n : null })
  } catch (e) {
    push('self_insight', { ok: false, error: String(e && e.message) })
  }

  // ⑤d 认自己：把最近反复出现的形状攒成「我好像就是这样」。
  if (wm) {
    push('self_pattern', { ok: true, skipped: 'work' })
  } else try {
    const sp = await writeSelfPattern(db, aid, typeof opt.chat === 'function' ? { chat: opt.chat } : {})
    push('self_pattern', { ok: !!sp.ok, written: sp.written || 0, merged: sp.merged || 0, skipped: sp.skipped || null, raw: sp.raw || null, empty: sp.empty === true, days: sp.days || null, need: sp.need || null })
  } catch (e) {
    push('self_pattern', { ok: false, error: String(e && e.message) })
  }

  // ⑥ 叙事证据：v2 起并入 persona_scan（它自己也读日记，避免同一篇日记被算两遍）。
  push('narrative', { ok: true, skipped: true, reason: 'v2 并入 persona_scan' })

  // ⑦ 证据表清理（60 天前的）
  try {
    const pruned = pruneAxisEvidence(db, aid)
    push('axis_evidence', { ok: true, pruned })
  } catch (e) {
    push('axis_evidence', { ok: false, error: String(e && e.message) })
  }

  // ⑧ 性格拔河：扫「她自己这一段时间的行为」→ 左右两个拉力池 → 该动才动。
  //    时间窗从上次扫到的地方开始（挂机/关机都靠这里补），不依赖当天正好醒着。
  try {
    const p = scanPersona(db, aid)
    push('persona_scan', { ok: true, since: p.since, until: p.until, evidence: p.evidence, moved: (p.moved || []).length, skipped: p.skipped })
  } catch (e) {
    push('persona_scan', { ok: false, error: String(e && e.message) })
  }

  // ⑨ 第二判：词表没认出来的轮次交给模型判，但每条都要被她回复里的原文核对过。
  //    没配模型就跳过，不算失败——这层是锦上添花，不能拖垮夜间巩固。
  if (wm) {
    push('persona_judge', { ok: true, skipped: 'work' })
  } else try {
    const j = await runPersonaJudge(db, aid, { limit: 16 })
    push('persona_judge', { ok: true, ...j })
  } catch (e) {
    push('persona_judge', { ok: true, error: String(e && e.message) })
  }

  // ⑩ 每周情境探针：只做校准（拿她的选择跟当前字母对一对），不进拉力池。
  if (wm) {
    push('persona_probe', { ok: true, skipped: 'work' })
  } else try {
    const pr = await runProbes(db, aid)
    push('persona_probe', { ok: true, ...pr })
  } catch (e) {
    push('persona_probe', { ok: true, error: String(e && e.message) })
  }

  // ⑪ 价值观已下线：不再有旧十维表可重算。三观引擎的价值观从命题折算。
  push('values', { ok: true, skipped: true, reason: 'removed' })
  try {
    const cleaned = String(getFlag(db, 'sangguan.cleaned') || '') === '1'
    const on = !cleaned && String(getParam(db, aid, 'persona.worldview.nightly') || 'on') !== 'off'
    if (on) {
      const rows = growWorldview(db, aid, { force: true })
      push('worldview', { ok: true, n: Array.isArray(rows) ? rows.length : 0 })
    } else {
      push('worldview', { ok: true, skipped: true, reason: cleaned ? 'cleaned' : 'off' })
    }
  } catch (e) {
    push('worldview', { ok: false, error: String(e && e.message) })
  }
  try {
    const cleaned = String(getFlag(db, 'sangguan.cleaned') || '') === '1'
    const on = !cleaned && String(getParam(db, aid, 'persona.lifeview.nightly') || 'on') !== 'off'
    if (on) {
      const rows = growLifeview(db, aid, { force: true })
      push('lifeview', { ok: true, n: Array.isArray(rows) ? rows.length : 0 })
    } else {
      push('lifeview', { ok: true, skipped: true, reason: cleaned ? 'cleaned' : 'off' })
    }
  } catch (e) {
    push('lifeview', { ok: false, error: String(e && e.message) })
  }
  // ⑪b 三观种子：旧仪表刚重算完，只种一次。空仪表留到下一夜。
  try {
    const { isEnabled } = await import('./sangguan/config.js')
    if (isEnabled(db, aid)) {
      const { seedFromMeters } = await import('./sangguan/seed.js')
      const seeded = seedFromMeters(db, aid, now())
      push('sangguan_seed', { ok: true, seeded: seeded.seeded })
    }
  } catch (e) {
    push('sangguan_seed', { ok: true, skipped: true, error: String(e && e.message) })
  }
  // ⑪c 三观中环（默认关；先过 isEnabled；失败不影响记忆巩固）
  if (wm) {
    push('sangguan', { ok: true, skipped: 'work' })
  } else try {
    const { isEnabled } = await import('./sangguan/config.js')
    if (isEnabled(db, aid)) {
      const { runMid } = await import('./sangguan/night.js')
      const mid = await runMid(db, aid, now(), { day, force: opt.force === true })
      // 把取料/入账的计数一起记下来：账上没记录时，先分得清是没料、没模型，还是没开门。
      push('sangguan', { ok: true, status: mid.status, corpus: mid.corpus ? { ...mid.corpus, reason: mid.corpus.reason || null } : null, laneW: mid.laneW || null, laneL: mid.laneL || null, draft: mid.draft || null })
    }
  } catch (e) {
    push('sangguan', { ok: true, skipped: true, error: String(e && e.message) })
  }

  // ⑪d 模型窄门（记忆时态）：把当天新增里「结构指得出候选」的对判一次。
  //    只写判定缓存与事件，不改任何记忆；真取代是白天门控（memory.judge.gate=on）的事。
  //    没开总闸 / 没模型都算正常跳过，不能让这一夜失败。
  if (wm) {
    push('stale_judge', { ok: true, skipped: 'work' })
  } else try {
    const enabled = String(getParam(db, aid, 'memory.judge.enable') || 'off') === 'on'
    const nightlyOn = String(getParam(db, aid, 'memory.judge.nightly') || 'on') !== 'off'
    const engine = opt.model || model
    let can = false
    try { can = !!(engine.capabilities() || {}).complete } catch { can = false }
    if (!enabled) {
      push('stale_judge', { ok: true, skipped: 'off' })
    } else if (!nightlyOn) {
      push('stale_judge', { ok: true, skipped: 'nightly-off' })
    } else if (!can) {
      push('stale_judge', { ok: true, skipped: 'no-model' })
    } else {
      const r = await judgeDay({
        db, aid, day,
        complete: (req) => engine.complete(req),
        limit: Math.max(1, Math.min(200, Number(getParam(db, aid, 'memory.judge.daily_max')) || 40)),
        timeoutMs: Math.max(200, Number(getParam(db, aid, 'memory.judge.timeout_ms')) || 3000),
        minIntervalMs: Math.max(0, Number(getParam(db, aid, 'memory.judge.min_interval_ms')) || 0),
        via: 'nightly',
      })
      push('stale_judge', { ok: true, ...r })
    }
  } catch (e) {
    push('stale_judge', { ok: true, skipped: 'error', error: String(e && e.message).slice(0, 120) })
  }

  // ⑪f 待判冲突（11-10）：白天没判出结论的，夜里再问一遍；超 7 天作废退场。
  //    不开判官（memory.conflict.judge=off）就整段跳过；没模型也算正常跳过。
  if (wm) {
    push('conflict_pending', { ok: true, skipped: 'work' })
  } else try {
    const judgeOn = String(getParam(db, aid, 'memory.conflict.judge') || 'on') !== 'off'
    const engine = opt.model || model
    let can = false
    try { can = !!(engine.capabilities() || {}).complete } catch { can = false }
    if (!judgeOn) {
      push('conflict_pending', { ok: true, skipped: 'off' })
    } else {
      const r = await rejudgePendingConflicts(db, aid, {
        complete: can ? (req) => engine.complete(req) : null,
        limit: Math.max(1, Math.min(50, Number(getParam(db, aid, 'memory.conflict.retry_max')) || 10)),
      })
      push('conflict_pending', { ok: true, ...r })
    }
  } catch (e) {
    push('conflict_pending', { ok: true, skipped: 'error', error: String(e && e.message).slice(0, 120) })
  }

  // ⑪e 断言状态核对（v3）：对「还没做」的旧条，看之后的记录证明做完了没有。
  //    shadow：只改 memory_claims.state，不动 invalid_at；off 时整段不跑。
  if (wm) {
    push('claim_reconcile', { ok: true, skipped: 'work' })
  } else try {
    const mode = String(getParam(db, aid, 'memory.claim.enable') || 'off')
    const engine = opt.model || model
    let can = false
    try { can = !!(engine.capabilities() || {}).complete } catch { can = false }
    if (mode === 'off') {
      push('claim_reconcile', { ok: true, skipped: 'off' })
    } else if (!can) {
      push('claim_reconcile', { ok: true, skipped: 'no-model' })
    } else {
      const r = await reconcileClaims({
        db, aid,
        complete: (req) => engine.complete(req),
        limit: Math.max(1, Math.min(200, Number(getParam(db, aid, 'memory.claim.daily_max')) || 40)),
        minAgeDays: Math.max(0, Number(getParam(db, aid, 'memory.claim.min_age_days')) || 3),
        timeoutMs: Math.max(200, Number(getParam(db, aid, 'memory.claim.timeout_ms')) || 6000),
        via: 'nightly',
      })
      if (mode === 'on' && (r.doneIds.length || r.staleIds.length)) {
        // 开闸：只有 mode=on 才真的动记忆；shadow 永远只写 claim。
        try {
          const { invalidateMemory } = await import('./timeline.js')
          for (const id of [...r.doneIds, ...r.staleIds]) {
            try { invalidateMemory(db, aid, id, { reason: 'claim_done', actor: 'nightly' }) } catch { /* 单条失败不连累 */ }
          }
        } catch { /* 导入失败就只写 claim */ }
      }
      push('claim_reconcile', { ok: true, ...r })
    }
  } catch (e) {
    push('claim_reconcile', { ok: true, skipped: 'error', error: String(e && e.message).slice(0, 120) })
  }

  // ⑫ 时效索引对账：白天钩子漏写的事件，这里按主表现状补 SYNC（标近似）。
  //    不做的话 as-of 会慢慢漂移，而且漂了没人知道。
  try {
    const tl = auditTimeline(db, aid, { limit: 500 })
    push('timeline_audit', { ok: tl.ok !== false, checked: tl.checked, fixed: tl.fixed, missing: tl.missing })
  } catch (e) {
    push('timeline_audit', { ok: false, error: String(e && e.message) })
  }

  // ⑬ 今天的她：有模型时写三五句「今天是什么状态」，存进 flags，白天注入优先读这份。
  //    为什么放夜里：白天那一轮只该读一份收拾好的东西，不该现拼日记再临时总结——
  //    那既慢又抖，而且模型在对话里同时干「总结」和「回话」很容易写成助手腔。
  //    没有模型就跳过，不拦别的步骤（照 ⑫ 的写法）。
  if (wm) {
    push('self_note', { ok: true, skipped: 'work' })
  } else try {
    const engine = opt.model || model
    let can = false
    try { can = !!(engine.capabilities() || {}).complete } catch { can = false }
    if (!can) {
      push('self_note', { ok: true, skipped: 'no-model' })
    } else {
      const d = db.prepare('SELECT text FROM diaries WHERE agent_id=? AND day=?').get(aid, day)
      const memories = db.prepare("SELECT text FROM memory_items WHERE agent_id=? AND status='active' ORDER BY created_at DESC LIMIT 6").all(aid)
      const source = [
        d && d.text ? '今天的日记：\n' + String(d.text).slice(0, 800) : '',
        memories.length ? '最近记得的事：\n' + memories.map((m) => '- ' + m.text).join('\n') : '',
      ].filter(Boolean).join('\n\n')
      if (!source) {
        push('self_note', { ok: true, skipped: 'empty' })
      } else {
        const text = String(await engine.complete({
          system: '你在替一个意识体写「今天她是什么状态」。用第一人称，三到五句，写状态和感受，不用总结今天做了什么，不要列点，不要对小汐之外的人说话。只写事实和自己的感受，不猜对方的心思、不给对方贴标签（比如「他很敏感」「他其实不在意我」）。只输出正文。',
          text: source,
        }) || '').trim().slice(0, 400)
        if (!text) {
          push('self_note', { ok: true, skipped: 'empty-reply' })
        } else {
          const kept = writeNote(db, aid, day, text)
          push('self_note', { ok: true, chars: text.length, kept })
        }
      }
    }
  } catch (e) {
    // 写不出来不算这一夜失败：白天少一段「今天的她」而已
    push('self_note', { ok: true, skipped: 'error', error: String(e && e.message).slice(0, 120) })
  }

  // ⑭ 反刍：挑一条被反复想起的旧事，再看一眼。只读记忆，不改情绪；没模型就跳过。
  if (wm) {
    push('reappraise', { ok: true, skipped: 'work' })
  } else try {
    const { reappraiseTick } = await import('./reappraise.js')
    const rr = await reappraiseTick(db, aid, { at: Date.now(), model: opt.model || model })
    push('reappraise', rr.ok
      ? { ok: true, memory_id: rr.memory_id, changed: rr.changed }
      : { ok: true, skipped: rr.skipped })
  } catch (e) {
    push('reappraise', { ok: false, error: String(e && e.message).slice(0, 120) })
  }

  // ⑯ 因果判边（W4）：夜间管线的一步；和后台 worker 互斥，一次判一天。
  // 2026-12-08（横审 P1-3）：工作模式按夜巡规矩跳过要模型的步——别让 work 夜照样对一整天叫 14B。
  if (wm) push('causal_link', { ok: true, skipped: 'work' })
  else try { push('causal_link', await causalLinkStep(db, aid, { opt })) } catch (e) { push('causal_link', { ok: false, error: String((e && e.message) || e).slice(0, 120) }) }

  // ⑮ 关系余量结算：默认关；同方向攒够 3 条才小步动一次三轴。
  try {
    const { settleSelfResidue } = await import('./self_residue.js')
    const sr = settleSelfResidue(db, aid, { at: Date.now() })
    push('self_residue', { ok: true, ...sr })
  } catch (e) {
    push('self_residue', { ok: false, error: String(e && e.message).slice(0, 120) })
  }

  // skipped 的步骤不算失败：没材料/没模型/阈值没到，是正常跳过，不是夜巡坏了
  const ok = steps.every((s) => s.ok !== false || !!s.skipped)
  // 2026-12-07（W0-B）：把「真跑了 / 跳过了 / 因工作模式跳过」分开记一笔。
  // 原来 ok=1 看不出整条链空转；_summary 只进 steps，不改天级「已做过」判据。
  const real = steps.filter((s) => s.ok !== false && !s.skipped).length
  const skipped = steps.filter((s) => !!s.skipped).length
  const workSkipped = steps.filter((s) => s.skipped === 'work').length
  steps.push({ step: '_summary', real, skipped, work_skipped: workSkipped })
  const ms = Date.now() - t0
  // 步骤日志别截断：以前这行是 JSON.stringify(steps).slice(0, 2000)，
  // 三十几步里日记、人格扫描那几个对象一大，JSON 就在中间被砍断——
  // 后面 self_* 那些步骤整段消失，而且残缺的 JSON 解析不了，看日志的人只会以为「这轮什么都没跑」。
  // 一天一条、几十 KB，留着完整原文比省这点空间值。
  try {
    db.prepare(`INSERT INTO consolidation_log(id,agent_id,day,at,steps,ok,ms) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(agent_id,day) DO UPDATE SET at=excluded.at, steps=excluded.steps, ok=excluded.ok, ms=excluded.ms`)
      .run(nid('csl_'), aid, day, now(), JSON.stringify(steps), ok ? 1 : 0, ms)
  } catch { /* 记账失败不影响巩固结果 */ }

  return { day, skipped: false, steps, ok, ms, late, diary_day: diary ? diary.day : null }
}

// 日记口吻词表已经随 narrativeEvidence 一起删掉（v2 起并入 persona_scan）。

/**
 * 最近三天日记 → 一条 E/I 低强度证据（每 3 天最多一次）。
 * 理由：低能量 / 退缩的叙事 → 偏内向；有劲 / 期待的叙事 → 偏外向。
 * 这是它对自己的叙述，属于慢漂：强度低、频率低，和单轮聊天证据不同权。
 */
