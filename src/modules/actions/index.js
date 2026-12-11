/**
 * 行动接口：模型能真正调用的四个工具 + 界面用的执行/体检入口。
 *
 * 闸门仍是 action_ports（默认全关）：工具一直在，执行时先看对应端口开没开。
 * 这样开关只影响「能不能动手」，不影响模型知不知道有这回事。
 */
import { now, localDay, localDayAt, localDayBounds } from '../../db.js'
import { nid, getFlag, getParam } from '../../kernel.js'
import { htmlToText } from './util.js'
import { canFetch, assertSearch, fetchPage, searchPages } from '../../host/web.js'
import { getConfig, saveConfig, publicConfig, sendMessage, status as channelStatus, test as channelTest } from './channels.js'
import { searchVideos, popular, recommend, videoDetail, comments, postComment, biliStatus } from './bilibili.js'
import { runResearch, listRuns, getRun } from './research.js'
import { budgetConsume } from '../drive.js'
import { appendTurn } from '../archive.js'
import { writeChatTurnRow } from '../turn_write.js'
import { createInboxItem } from '../selfmod_store.js'
import { recallTool, renderRecall, LAYERS, DEFAULT_LAYERS, latestUserFragment } from '../recall_tool.js'
// 自标事实复用事实库的同一套值规则（stripSpace / 口令 / 程度词 / 键），别另写一份。
import { stripSpace, subjectKey, valueKey, normRuleKey, COMMAND_RE, DIRECTIVE_RE, BARE_NUMBER_RE, TASK_DEIXIS_RE, VAGUE_VALUE_RE } from '../fact_candidate.js'
import { hasLiveFact } from '../fact_store.js'
import { eventTrace } from '../event_causal_read.js'
import { ingestBrowse } from '../browse.js'
import { recordFeel, FEEL_GUIDE } from '../feel.js'
import { ensureTable as ensureFrameTable } from '../frame_shadow.js'
import { fireEmotion, closeEmotion } from '../affect_v4_shadow.js'
import { submitPlan, currentMotivationTurn, latestPlan, latestPlanAny, logCheck, logToolUsed, pendingChecklist, PLAN_EXEMPT, CLOSE_SAFE } from '../motivation.js'
import { settleEmotion } from '../emotion_event.js'
import { judgeClimb, judgeBlockHit } from '../intent_judge.js'
import { judgeCausal } from '../intent_causal_judge.js'
import { judgeTierPath, judgeTier, judgeIsTier, judgeIsUp, TIER_LABEL, climbTierVerdict, pickBackfillTiers, layerBriefOf, isTier, layerShapeVerdict } from '../intent_tier.js'
import { setChainTierBucket, ANCHOR_TEXT, stageGateOn, stageVerdict, lookupIntentTier, nextLayerStep, hangChain, tiersUpFrom, maxPerOf } from '../intent.js'
import { tiersComplete } from '../intent_tier.js'
import { bucketRepresentatives, assignBucketsBatch, bucketRepsForTiers } from '../intent_bucket.js'
import { hostChat, llmAvailable } from '../../host/llm.js'
// 2026-11-29 补：判官那条「拿不到宿主 llm」的退路一直在用 hostComplete，却没导入，
// 真走到那个分支会抛 ReferenceError（只在宿主流不可用时才踩到，所以一直没露）。
import { hostComplete } from '../host_llm.js'
import { executeHear, executeSay, markVoiceExpect, markVoiceShape, takeVoiceShape, lastAssistantReply, maybeSpeakReply } from './voice.js'
import { readHeartNotes, writeHeartNote, clearHeartNote, heartNoteStatus, heartNoteWakeTick } from '../heartnote.js'

export const PORT_LABELS = {
  send_message: '发消息（微信 / QQ）',
  browse: '浏览（网页 / B 站）',
  research: '研究搜集（多轮检索 + 可信度）',
  remind: '提醒',
}

// 2026-11-29：拒收文案表挪到 ../plan_fail_text.js（零依赖，测试能直接引用）。
import { planFailText } from '../plan_fail_text.js'

export function requirePort(db, agentId, port) {
  const r = db.prepare('SELECT enabled FROM action_ports WHERE agent_id=? AND name=?').get(agentId, port)
  if (!r || !r.enabled) {
    throw new Error('行动接口「' + (PORT_LABELS[port] || port) + '」还没开：'
      + '去 设置 → 意识 → 驱力 → 行动接口 打开它，再让我动手。')
  }
}

function logAction(db, agentId, port, request, result, status) {
  try {
    const id = nid('act_')
    db.prepare('INSERT INTO action_log VALUES(?,?,?,?,?,?)').run(
      id, agentId, port, JSON.stringify({ request, result: result || null }), status, now())
    return id
  } catch { return null }
}

function textOf(v, max = 4000) {
  return String(v == null ? '' : v).slice(0, max)
}

/**
 * plan_note 判档/判桶的总预算（2026-11-30）。
 * 为什么要有：plan_note 的外层预算是 5 秒，但交版前要先跑两次模型判定。
 * 真机（11-30 18:05）宿主队列正忙，判定一过 5 秒，DSH 就把整次调用判超时——
 * 计划其实落了库，回执却丢了；人又停在 settle（条目勾完没收口），唯一出口
 * 还是同一个慢调用，于是自己把自己锁在门外。
 * 这里只掐「判定」这一小段：超了就跳过这一版的判定、记一条 skipped=budget，
 * 交版照走。判定是锦上添花，交版才是人要的那件事。
 */
// 2026-12-01：plan_note 工具本身的超时是 5000ms（工具注册处），判层预算必须留在它以内——
// 放到 5000 会把工具时间吃满，直接报「tool call timed out after 5000ms」。所以改回 2500。
const PLAN_JUDGE_BUDGET_MS = 2500

/** 给一个 promise 套预算：超时返回 { budget: true }；抛错返回 { failed: true }。都不 reject。 */
function withBudget(promise, ms, label) {
  return new Promise((resolve) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      resolve({ ok: false, budget: true, label, budgetMs: Math.max(200, Number(ms) || 200) })
    }, Math.max(200, Number(ms) || 200))
    Promise.resolve(promise).then(
      (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v) } },
      (e) => {
        if (done) return
        done = true
        clearTimeout(timer)
        // 2026-11-30 自审：抛错与超时不是一回事，别都记成 budget。
        resolve({ ok: false, failed: true, label, reason: String((e && e.message) || e).slice(0, 80) })
      },
    )
  })
}

/**
 * 拒收要留名字（2026-11-30）。
 * 为什么：20:02 那个会话在 52 秒里被门退回 10 次，可台账只看得见「plan_note 调了十次」，
 * 看不见是哪条规则在弹——只能靠人盯截图猜。这里把拒收落成 plan.reject 事件：
 * 同一个理由在 10 分钟内连着退到第 3 次，就在回执里直接叫它换策略（改路径或 pathSkip），
 * 别在原地重写动机。
 */
const PLAN_REJECT_WINDOW_MS = 10 * 60 * 1000
const PLAN_REJECT_STREAK_HINT = 3

export function recordPlanReject(db, agentId, { turnId = '', reason = '', motive = '', pathLen = 0, skip = false } = {}) {  // 2026-11-30 上线实测补刀：理由里有时用半角 ':'（如 why-echo:2），
  // 只按全角 '：' 切会让层号混进代号，同一面墙被当成两堵墙、连退计数断掉。
  const code = String(reason || '').split(/[：:]/)[0].slice(0, 40) || 'unknown'
  const since = new Date(Date.now() - PLAN_REJECT_WINDOW_MS).toISOString()
  let streak = 1
  try {
    const rows = db.prepare("SELECT payload FROM events WHERE agent_id=? AND type='plan.reject' AND created_at>=? ORDER BY rowid DESC LIMIT 20").all(String(agentId), since)
    for (const row of rows) {
      let p = {}
      try { p = JSON.parse(row.payload) } catch { p = {} }
      if (String(p.turnId || '') !== String(turnId || '')) continue
      if (String(p.code || '') !== code) break
      streak++
    }
  } catch { /* 数不出来就当第一次 */ }
  try {
    db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
      'evt_r' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
      String(agentId), 'plan.reject', JSON.stringify({
        turnId: turnId || '', code,
        reason: String(reason || '').slice(0, 160),
        motive: String(motive || '').slice(0, 40),
        pathLen: Number(pathLen) || 0,
        skip: !!skip,
        streak,
      }), new Date().toISOString(),
    )
  } catch { /* 记不下不影响拒收 */ }
  return streak
}

/** 这一轮最近一条拒收（没有就 null）。连撞护栏用它判「是不是一字没改又交」。 */
function lastPlanReject(db, agentId, turnId) {
  try {
    const row = db.prepare("SELECT payload FROM events WHERE agent_id=? AND type='plan.reject' ORDER BY rowid DESC LIMIT 1").get(String(agentId))
    if (!row) return null
    const p = JSON.parse(row.payload)
    if (String(p.turnId || '') !== String(turnId || '')) return null
    return p
  } catch { return null }
}

// ---------------- 发消息 ----------------

export async function executeSend(db, agentId, args = {}) {
  requirePort(db, agentId, 'send_message')
  const text = textOf(args.text, 6000)
  if (!text.trim()) throw new Error('要发的内容是空的')
  const channel = String(args.channel || 'auto').toLowerCase()
  const target = String(args.target || '').trim()
  // 打扰预算：默认每天 3 条，和旧接口共用同一本账
  budgetConsume(db, agentId, 'disturb', 1)
  const out = await sendMessage(db, agentId, { channel, target, text })
  const actionId = logAction(db, agentId, 'send_message', { channel, target, len: text.length }, out, out.status)
  // 只有真发出去才落账：dry-run 是「演练」，记成说过就骗以后的自己了。
  if (out.status === 'sent') rememberSent(db, agentId, out, text, actionId)
  return {
    ok: true,
    action_id: actionId,
    channel: out.channel,
    target: out.target,
    status: out.status,
    detail: out.detail || '',
    conversation_id: out.conversationId || '',
    at: new Date().toISOString(),
  }
}

/**
 * 发出去的话要落回她自己的账本：chat_turns（这段会话的账）+ fragments（原文层）。
 *
 * 只推到对方手机上、本地一句不留，回看时就不知道自己说过什么——2026-11-07 修了两处，
 * 一处是主动推 QQ（qq_push），一处就是这里（工具发信）。两处都记成 role='agent'，
 * conversation_id 按通道前缀（wechat:张三 / qq:p:10001 / wecom:group），和 QQ 桥同口径。
 */
function rememberSent(db, agentId, out, text, actionId) {
  const conv = String((out && out.conversationId) || '')
  if (!conv) return
  const at = now()
  try {
    writeChatTurnRow(db, agentId, { role: 'agent', text, at, conversationId: conv, pack: '[]' })
  } catch { /* 账本写不进不影响消息已经发出去 */ }
  try {
    appendTurn(db, agentId, {
      sessionId: conv,
      role: 'assistant',
      text,
      turnId: 'send:' + (actionId || conv + ':' + at),
      at,
    })
  } catch { /* 原文失败同上 */ }
}

// ---------------- 浏览 ----------------

async function browseUrl(url, { web, signal }) {
  const u = String(url || '').trim()
  if (!/^https?:\/\//i.test(u)) throw new Error('只支持 http/https 的网址')
  if (canFetch(web)) {
    const r = await fetchPage(web, u, signal)
    const raw = r ? r.content : ''
    const text = r && r.kind === 'html' ? htmlToText(raw, { max: 6000 }) : String(raw).slice(0, 6000)
    const title = r && r.kind === 'html'
      ? htmlToText((raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '', { max: 200 })
      : ''
    return {
      mode: 'url',
      url: u,
      status: r ? r.statusCode : 0,
      truncated: !!(r && r.truncated),
      title,
      text,
    }
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 15000)
  try {
    const r = await fetch(u, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0' } })
    const html = await r.text()
    return {
      mode: 'url',
      url: u,
      status: r.status,
      truncated: html.length > 200000,
      title: htmlToText((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '', { max: 200 }),
      text: htmlToText(html, { max: 6000 }),
    }
  } finally { clearTimeout(timer) }
}

/**
 * 发一条公开评论（目前只支持 B 站）。和发消息共用「对外说话」的预算与端口。
 * 不可撤回：调用前必须拿到用户明确同意。
 */
export async function executeComment(db, agentId, args = {}) {
  requirePort(db, agentId, 'send_message')
  const platform = String(args.platform || 'bilibili').toLowerCase()
  if (platform !== 'bilibili') throw new Error('目前只支持 B 站评论：platform=bilibili')
  const text = String(args.text || '').trim()
  if (!text) throw new Error('评论内容是空的')
  if (text.length > 800) throw new Error('B 站评论最多 800 字')
  const target = String(args.target || args.bvid || '').trim()
  if (!target) throw new Error('要评论哪个视频？给我 bvid（BV…）')
  const cfg = getConfig(db, agentId)
  if (!cfg['bili.cookie']) {
    throw new Error('写评论需要登录态：设置 → 行动接口 → 浏览 → B 站 Cookie，至少填 SESSDATA 和 bili_jct')
  }
  budgetConsume(db, agentId, 'disturb', 1)
  const out = await postComment(target, text, { cookie: cfg['bili.cookie'] })
  logAction(db, agentId, 'comment', { platform, target, len: text.length }, out, 'ok')
  return { ok: true, platform, target, rpid: out.rpid, url: out.url, note: out.note, at: new Date().toISOString() }
}

export async function executeBrowse(db, agentId, args = {}, deps = {}) {  requirePort(db, agentId, 'browse')
  const mode = String(args.mode || (args.url ? 'url' : 'bilibili_feed'))
  const cfg = getConfig(db, agentId)
  const limit = Math.max(1, Math.min(30, Number(args.limit) || Number(cfg['bili.limit']) || 10))
  let out

  if (mode === 'url') {
    out = await browseUrl(args.url, deps)
  } else if (mode === 'search') {
    const query = String(args.query || '').trim()
    if (!query) throw new Error('网页检索需要 query')
    const web = deps.web
    assertSearch(web)
    const r = await searchPages(web, query, limit, deps.signal)
    out = {
      mode,
      query,
      answer: String((r && r.content) || '').slice(0, 4000),
      items: ((r && r.sources) || []).map((s) => ({
        title: String(s.title || '').slice(0, 200),
        url: s.url,
        snippet: String(s.snippet || '').slice(0, 500),
        published_at: s.publishedAt || '',
      })),
    }
  } else if (mode === 'bilibili_search') {
    const query = String(args.query || '').trim()
    if (!query) throw new Error('B 站搜索需要 query')
    const r = await searchVideos(query, { limit, order: String(args.order || 'totalrank'), signal: deps.signal })
    out = { mode, query, total: r.total, items: r.items }
  } else if (mode === 'bilibili_feed') {
    let r
    try { r = await recommend({ limit, signal: deps.signal }) } catch { r = await popular({ limit, signal: deps.signal }) }
    out = { mode, items: r.items }
  } else if (mode === 'bilibili_video') {
    const ref = String(args.bvid || args.url || '').trim()
    if (!ref) throw new Error('B 站视频需要 bvid')
    const detail = await videoDetail(ref, { signal: deps.signal })
    let hot = { items: [], total: 0 }
    try { hot = await comments(ref, { limit: Math.min(10, limit), signal: deps.signal }) } catch { /* 评论失败不影响详情 */ }
    out = { mode, video: detail, comments: hot.items, comments_total: hot.total }
  } else {
    throw new Error('不认识的浏览模式：' + mode)
  }

  logAction(db, agentId, 'browse', { mode, query: args.query || args.url || args.bvid || '' }, null, 'ok')
  // P3：抓完不再扔。标题/正文/query 落 browse_items，给探索的 browseNew 和 tag 面板用。
  // 摘要失败不能反过来弄坏一次成功的浏览，所以整段 best-effort。
  try {
    const items = Array.isArray(out.items) ? out.items : []
    const first = items[0] || {}
    const video = out.video || null
    const title = String(first.title || (video && video.title) || out.title || '').slice(0, 300)
    const text = String(out.answer || items.map((x) => [x.title, x.snippet].filter(Boolean).join(' ')).join('\n') ||
      (video ? [video.title, video.desc].filter(Boolean).join('\n') : '') || '').slice(0, 8000)
    ingestBrowse(db, agentId, {
      url: String(first.url || (video && video.url) || out.url || ''),
      title, text, query: String(out.query || args.query || ''),
      dwell_ms: Number(out.dwell_ms) || 0, channel: 'browse',
    })
  } catch { /* 浏览成功就算成功；记忆这条线另算 */ }
  return { ok: true, ...out, at: new Date().toISOString() }
}

// ---------------- 研究 ----------------

export async function executeResearch(db, agentId, args = {}, deps = {}) {
  requirePort(db, agentId, 'research')
  const bounds = localDayBounds(localDay())
  let runsToday = 0
  try {
    runsToday = Number(db.prepare('SELECT COUNT(*) n FROM research_runs WHERE agent_id=? AND created_at>=? AND created_at<?').get(agentId, bounds.start, bounds.end).n || 0)
  } catch { runsToday = 0 }
  if (runsToday >= 10) throw new Error('今天已经跑过 10 次研究了，先消化一下已有的报告')

  const cfg = getConfig(db, agentId)
  const depth = String(args.depth || cfg['research.depth'] || 'standard')
  const maxSources = Number(args.max_sources || cfg['research.max_sources'] || 12)
  const out = await runResearch({
    db, agentId,
    topic: String(args.topic || '').trim(),
    goal: String(args.goal || '').trim(),
    depth,
    aspects: Array.isArray(args.aspects) ? args.aspects : [],
    maxSources,
    web: deps.web,
    model: deps.model,
    signal: deps.signal,
  })
  return {
    ok: true,
    run_id: out.run_id,
    topic: out.topic,
    depth: out.depth,
    stats: out.stats,
    sources: out.sources.map((s) => ({
      tag: '[S' + (s.sid + 1) + ']', title: s.title, url: s.url, domain: s.domain,
      tier: s.tier_label, score: s.score, published_at: s.published_at,
    })),
    claims: out.claims.map((c) => ({
      claim: c.claim, confidence: c.confidence, label: c.label,
      support: c.sids.map((i) => '[S' + (i + 1) + ']'),
    })),
    report: out.report,
    file: out.file,
    at: out.at,
  }
}

// ---------------- 提醒 ----------------

export function executeRemind(db, agentId, args = {}) {
  requirePort(db, agentId, 'remind')
  const text = textOf(args.text, 200)
  if (!text.trim()) throw new Error('提醒内容不能为空')
  const at = args.at ? String(args.at).slice(0, 40) : null
  if (at && Number.isNaN(Date.parse(at))) throw new Error('at 要是 ISO 时间（例如 2026-11-01T09:00:00+08:00）')
  const id = createInboxItem(db, agentId, {
    lane: 'todo', refId: null,
    title: text, detail: 'remind', priority: 2, ttlDays: 1,
    expiresAt: at,
  })
  logAction(db, agentId, 'remind', { text, at }, { inbox_id: id }, 'queued')
  return { ok: true, inbox_id: id, text, at, note: '已进收件箱；不会弹系统通知' }
}

const TEXT = (text) => [{ type: 'text', text: String(text) }]

function schema(properties, required = []) {
  return { type: 'object', properties, required, additionalProperties: false }
}

const str = (description) => ({ type: 'string', description })
const num = (description) => ({ type: 'number', description })

function toolGate(name) {
  return async (getDb, getAid) => {
    const db = getDb()
    const aid = getAid()
    if (!aid) throw new Error('现在没有激活的意识体')
    requirePort(db, aid, name)
    return { db, aid }
  }
}

/**
 * 建四个模型工具。web/model 延迟取：工具注册时宿主服务可能还没挂好。
 */
/* 动机闸（2026-11-24）：这一轮还没交计划时，除 plan_note / feel 之外的工具一律拒绝，
   回一句「先交动机再来干活」。还能说话、还能聊天，但一动手就被弹回去。
   只读、不调模型；motivation.on 关着时整段不生效。 */
export function withMotivationGate(tool, scope) {
  const { db, aid, aidOfSession } = scope || {}
  const run = tool && tool.execute
  if (typeof run !== 'function') return tool
  return {
    ...tool,
    async execute(args, exec) {
      try {
        const d = db()
        const a = aidOfSession(exec) || aid()
        if (!d || !a) return run(args, exec)
        if (String(getParam(d, a, 'motivation.on') || 'off') !== 'on') return run(args, exec)
        const ctx = currentMotivationTurn(a)
        // 拿不到「这一轮」的号时，退到该 agent 最新一版计划上判断——否则整段闸会被跳过、静默放行。
        const row = ctx ? latestPlan(d, a, ctx.turnId) : latestPlanAny(d, a)
        const tno = ctx ? ctx.turnId : (row ? row.turn_id : null)
        // 探针：一眼看出闸有没有被调用、当时看到了什么（closed 是 0 还是 1、清单还差谁）。
        try {
          logCheck(d, a, {
            turnId: tno, step: -2, stale: false,
            reason: 'gate:' + tool.name + ' aid=' + String(a).slice(-6) + ' ctx=' + (ctx ? 'y' : 'n') + ' row=' + (row ? String(row.closed) : 'none')
              + ' pend=' + (row && Number(row.closed) === 1 ? String(pendingChecklist(d, a, tno)) : '-'),
          })
        } catch { /* 探针失败不影响 */ }
        // 1) 这一轮还没交：除了豁免名单（plan_note / feel / emotion），一律不许动手。
        if (ctx && !row && !PLAN_EXEMPT.has(tool.name)) {
          try { logCheck(d, a, { turnId: tno, step: -1, stale: true, reason: 'blocked:' + tool.name }) } catch { /* ignore */ }
          return { ok: false, blocked: 'plan-first', reason: '这一轮还没交动机：先调 plan_note 写一句动机和台上几条待办，再回来干活。' }
        }
        // 2) 已经声明收口：只放行清单上还没做的那一项（和 plan_note/feel）。读、查、写都拦。
        if (row && Number(row.closed) === 1) {
          // 2026-11-26：清单都做完了（pending 为 null）就该放行，不能再拦——
          // 之前这里拿 null 去兜底显示成「还没做的『?』」，收口永远交不上、所有工具全被挡。
          const pending = pendingChecklist(d, a, tno)
          if (pending) {
            const allowed = new Set([...PLAN_EXEMPT, ...CLOSE_SAFE, pending])
            if (!allowed.has(tool.name)) {
              try { logCheck(d, a, { turnId: tno, step: -1, stale: true, reason: 'close-pending:' + tool.name }) } catch { /* ignore */ }
              return { ok: false, blocked: 'close-pending', reason: '已声明收口：先把清单上还没做的「' + pending + '」做完，再动别的。' }
            }
          }
        }
      } catch (e) {
        // 闸自己坏了也要留痕，否则会静默放行，看起来像"没生效"。
        try { logCheck(db(), aidOfSession(exec) || aid(), { step: -3, stale: false, reason: 'gate-error:' + String((e && e.message) || e).slice(0, 120) }) } catch { /* ignore */ }
      }
      const out = await run(args, exec)
      try {
        const d2 = db(); const a2 = aidOfSession(exec) || aid(); const c2 = a2 ? currentMotivationTurn(a2) : null
        if (d2 && a2) logToolUsed(d2, a2, { tool: tool.name, turnId: c2 ? c2.turnId : null })
      } catch { /* ignore */ }
      return out
    },
  }
}
/**
 * 2026-12-03：上推链的循环，climb_chain 和 hang_chain 共用这一份。
 * 从一句话起：判层 → 落节点 → 让模型往上写一句 → 再判，最多四轮，推到伦理层停。
 * 每层节点带档，主边朝上；顶上不接根（留给挂树）。
 */

/**
 * 2026-12-03（主人）：上推的句子由写的人在调用工具时直接给，插件不再另开请求去问模型。
 * 只有判官是另请的新请求：我写一句，它判一句，判过才落链。
 * 判完再过一遍形状判据：一层 1-3 句、层序不能倒、三层要齐。
 */
async function commitChain({ d, a, lines, model }) {
  const m = model
  if (!m) return { ok: false, reason: '没有可用的模型，判官叫不动', landed: [] }
  const list = (Array.isArray(lines) ? lines : [])
    .map((x) => ({ text: String((x && x.text) || '').trim(), tier: String((x && x.tier) || '').trim() }))
    .filter((x) => x.text)
  if (!list.length) return { ok: false, reason: '一句话都没给', landed: [] }
  const landed = []
  const seq = []
  let prevId = null
  let prevText = ''
  for (let i = 0; i < list.length; i++) {
    const it = list[i]
    const want = isTier(it.tier) && it.tier !== 'unknown' ? it.tier : (i === 0 ? 'physical' : (landed.length ? landed[landed.length - 1].tier : 'physical'))
    // 2026-12-03（主人）：先判「是不是上一句的上推」——层内层外一个标准。
    // 第一句前面没有句子，这一步跳过。
    if (prevText) {
      const u = await judgeIsUp({ complete: (r) => m.complete(r), from: prevText, to: it.text })
      if (!u || u.ok !== true) {
        return {
          ok: false, bounce: true, at: i, text: it.text, tier: want,
          why: '上推判不出来（' + String((u && u.reason) || '') + '）',
          reason: '打回第 ' + (i + 1) + ' 句「' + it.text + '」：判官没答上来「它是不是上一句的上推」，'
            + '先别往上写，前面 ' + landed.length + ' 句已经留下。',
          landed,
        }
      }
      if (u.yes !== true) {
        return {
          ok: false, bounce: true, at: i, text: it.text, tier: want,
          why: String(u.why || '不像上一句的上推'),
          reason: '打回第 ' + (i + 1) + ' 句「' + it.text + '」：' + String(u.why || '它不像上一句的上推')
            + '。这句得写成「' + prevText + '」的上推（上一句是为了它才做的），改好再交；前面 ' + landed.length + ' 句已经留下。',
          landed,
        }
      }
    }
    const v = await judgeIsTier({ complete: (r) => m.complete(r), text: it.text, tier: want })
    // 2026-12-03（主人）：判不过不是报错收场，是打回——说清打回的是第几句、为什么、该怎么重写。
    // 已经判过的那几句留着（不掉），打回这一句改好再交。
    if (!v || v.ok !== true) {
      return {
        ok: false, bounce: true, at: i, text: it.text, tier: want,
        why: '判官没答上来（' + String((v && v.reason) || '') + '）',
        reason: '打回第 ' + (i + 1) + ' 句「' + it.text + '」：' + String((v && v.reason) || '判官没答上来')
          + '。改成「' + (TIER_LABEL[want] || want) + '」那一层再说，前面 ' + landed.length + ' 句已经留下。',
        landed,
      }
    }
    if (v.yes !== true) {
      return {
        ok: false, bounce: true, at: i, text: it.text, tier: want,
        why: String(v.why || '不像这一层'),
        reason: '打回第 ' + (i + 1) + ' 句「' + it.text + '」：' + String(v.why || '不像这一层')
          + '。这一句写成「' + (TIER_LABEL[want] || want) + '」那样，改好再交；前面 ' + landed.length + ' 句已经留下。',
        landed,
      }
    }
    let row = d.prepare("SELECT id FROM intent WHERE agent_id=? AND text=? AND status='active' LIMIT 1").get(a, it.text)
    if (!row) {
      const id = 'int_' + Date.now().toString(36) + Math.random().toString(16).slice(2, 8)
      const now = new Date().toISOString()
      d.prepare("INSERT INTO intent(id,agent_id,text,anchor,first_at,last_at,hits,status,created_at,tier) VALUES(?,?,?,?,?,?,1,'active',?,?)")
        .run(id, a, it.text, 'work', now, now, now, want)
      if (prevId) d.prepare("INSERT OR IGNORE INTO intent_edge(child_id,parent_id,kind,created_at) VALUES(?,?,'main',?)").run(String(prevId), id, now)
      row = { id }
    }
    landed.push({ text: it.text, tier: want })
    seq.push(want)
    prevId = row.id
    prevText = it.text
  }
  // 形状判据：接回上推之前就有的那套（一层 1-3 句、层序、三层齐）
  const maxPer = (() => { try { return maxPerOf(d, a) } catch { return 3 } })()
  const shape = layerShapeVerdict(seq, { maxPer })
  if (shape && shape.ok !== true) return { ok: false, reason: '链的形状不对：' + String(shape.reason || ''), landed }
  if (!tiersComplete(seq)) return { ok: false, reason: '三层还没齐：现在 ' + seq.join(' → '), landed }
  return { ok: true, landed }
}

/**
 * 2026-12-03：挂树这一个动作（hang_chain 和 plan_note 收口共用）。
 * 不齐先补、补完挂、挂时合并（合并本来就在 hangChain 里），已经在树上就什么都不做。
 */
async function hangTop({ d, a, model }) {
  const cur = d.prepare(`SELECT i.id, i.text, i.tier FROM intent i WHERE i.agent_id=? AND i.status='active' AND COALESCE(i.anchor,'')!='root'
    AND NOT EXISTS (SELECT 1 FROM intent_edge e WHERE e.child_id=i.id AND e.kind='main') ORDER BY i.created_at DESC LIMIT 1`).get(a)
  if (!cur) {
    const any = d.prepare("SELECT COUNT(*) n FROM intent WHERE agent_id=? AND status='active' AND COALESCE(anchor,'')!='root'").get(a)
    return (any && Number(any.n) > 0)
      ? { ok: true, hung: true, reason: '已经在树上了' }
      : { ok: false, reason: '还没有链：先写一句，再挂' }
  }
  // 2026-12-03：先看三层到底齐不齐。齐了就直接挂，别再往上补一遍（补会把已经推完的链又推歪）。
  const leafOf = (start) => {
    let id = String(start)
    let guard = 0
    while (guard++ < 12) {
      const c = d.prepare("SELECT child_id FROM intent_edge WHERE parent_id=? AND kind='main'").get(id)
      if (!c) break
      id = String(c.child_id)
    }
    return id
  }
  const leaf0 = leafOf(cur.id)
  const tiers0 = tiersUpFrom(d, a, leaf0).tiers
  if (!tiersComplete(tiers0)) {
    // 2026-12-03（主人）：插件不再自己往上补句子——句子只能由写的人给。
    return {
      ok: false,
      reason: '三层还没齐（现在 ' + (tiers0.length ? tiers0.join(' → ') : '还是空的') + '）：把缺的那几句写进 chain 叫一次 climb_chain，再来挂。',
    }
  }
  const top2 = d.prepare(`SELECT i.id FROM intent i WHERE i.agent_id=? AND i.status='active' AND COALESCE(i.anchor,'')!='root'
    AND NOT EXISTS (SELECT 1 FROM intent_edge e WHERE e.child_id=i.id AND e.kind='main') ORDER BY i.created_at DESC LIMIT 1`).get(a)
  const leafId = leafOf(top2 ? top2.id : cur.id)
  const root = d.prepare("SELECT id FROM intent WHERE agent_id=? AND status!='removed' AND text=? LIMIT 1").get(a, ANCHOR_TEXT)
  if (!root) return { ok: false, reason: '没有根，先别挂' }
  const h = hangChain(d, a, { leafId, parentId: String(root.id) })
  if (!h || h.ok !== true) return { ok: false, reason: '三层还没齐，把它推完再挂' }
  return { ok: true, hung: true, reason: '挂到树上了' }
}

export function createActionTools({ getDb, getAgentId, getAgentIdForSession, getWeb, getSpeech, getModel, gateSearch, getLocalStatus, log } = {}) {
  const db = () => getDb()
  const aid = () => getAgentId()
  // 按这条会话自己找意识体：QQ 会话里「当前发起人」是空的，只靠 aid() 会拿到 no_db。
  const aidOfSession = (exec) => {
    try {
      const sid = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : ''
      if (sid && typeof getAgentIdForSession === 'function') return getAgentIdForSession(sid) || ''
    } catch { /* 认不出就退回旧路 */ }
    return ''
  }
  const web = () => { try { return getWeb() } catch { return null } }
  const model = () => { try { return getModel() } catch { return null } }
  const speech = () => { try { return typeof getSpeech === 'function' ? getSpeech() : null } catch { return null } }

  /**
   * 认人第二道闸：守卫层（host tools.guard）拦过一遍，这里再判一次。
   * 判定交给外面注入的 gateSearch，工具层不认识 QQ、也不认识主人号。
   * 返回空串 = 放行；返回字符串 = 拒绝理由。自己出问题一律放行。
   */
  const gateRefusal = (exec) => {
    try {
      if (typeof gateSearch !== 'function') return ''
      const sid = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : ''
      const v = gateSearch(sid)
      return v && v.ok === false ? String(v.reason || '') : ''
    } catch { return '' }
  }

  return [
    {
      name: 'memory_search',
      description:
        '再查一次自己的长期记忆——每轮自动注入之外的补查。只读，不改任何记忆。'
        + '默认查记忆条目 + 对话原文；查不到先换说法（also），再换层（layers）。',
      parameters: schema({
        query: str('要查什么：一两个关键词，或一句短话'),
        also: { type: 'array', items: { type: 'string' }, description: '换 1–3 种说法一起查（同义词、换语序），比只查一句召回高' },
        layers: {
          type: 'array', items: { type: 'string', enum: LAYERS },
          description: 'memory=记忆条目 episode=纪要 diary=日记 raw=对话原文 fact=事实存根；默认 ["memory","raw"]',
        },
        days: num('只查最近 N 天，0 = 不限（默认）'),
        k: num('每层最多几条，1–12，默认 6'),
        detail: {
          type: 'string', enum: ['brief', 'full'],
          description: 'brief=每条截 120 字（默认，先扫一遍）；full=给全文，单条最多 1200 字',
        },
        context: num('原文命中时前后各带几轮，0–3，默认 0'),
        include: {
          type: 'array', items: { type: 'string', enum: ['superseded'] },
          description: '加 "superseded" 才带已被新说法取代的旧说法（默认不带，它会冒充现状）',
        },
      }, ['query']),
      output: {
        schema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            counts: { type: 'object' },
            more: { type: 'object' },
            truncated: { type: 'boolean' },
            items: { type: 'array' },
            refused: { type: 'string', description: '被认人硬闸挡下时的理由（此时不返回任何记忆内容）' },
          },
        },
        render: (_a, v) => TEXT(v && v.refused ? v.refused : renderRecall(v)),
      },
      timeoutMs: 20000,
      presentCall: (args) => ({ card: 'generic', title: '回忆 · ' + (args.query || ''), kind: 'other', rawInput: args }),
      async execute(args, exec) {
        const d = db()
        const a = aid()
        if (!d || !a) return { query: String((args && args.query) || ''), layers: DEFAULT_LAYERS, counts: {}, more: {}, items: [], truncated: false, ms: 0 }
        const refused = gateRefusal(exec)
        if (refused) return { refused }
        return recallTool(d, a, args || {})
      },
    },
    {
      // 2026-12-07 因果库的主动口：问法由模型自己选，不靠关键词路由（设计-因果库-存写读忘 §5.4）。
      // 它也会把主人的事端出来，所以和 memory_search 一样过认人硬闸（index.js toolGuards 里有一条 tool:'event_trace'）。
      name: 'event_trace',
      description:
        '追问一件事的来龙去脉（因果库）：为什么会这样、后来怎么样、定了没有、现在到哪。只读，不改任何东西。'
        + 'query 给一句话（用事里的专名最准），或直接给 event_id；ask 选问法：why=因（并列，不融合）、after=后来、'
        + 'settled=收口没有、open=现在到哪、all=都要（默认）。没记到边时会说「没找到直接证据」——那不等于没有。',
      parameters: schema({
        query: str('要追问哪件事：一句话或事里的专名'),
        event_id: str('直接给事件 id（ev2_…），比 query 准'),
        ask: { type: 'string', enum: ['why', 'after', 'settled', 'open', 'all'], description: '问法，默认 all' },
      }, []),
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, text: { type: 'string' }, seed: { type: 'string' }, refused: { type: 'string' } } },
        render: (_a, v) => TEXT(v && v.refused ? v.refused : (v && v.text) || '没有结果'),
      },
      presentCall: (args) => ({ card: 'generic', title: '追问 · ' + (args.query || args.event_id || ''), kind: 'other', rawInput: args }),
      async execute(args, exec) {
        const d = db()
        const a = aid()
        if (!d || !a) return { ok: false, text: '现在查不了。' }
        const refused = gateRefusal(exec)
        if (refused) return { refused }
        // W5：工具随 event.causal.inject 出现。关着、或旗标读不出来，都不读边表。
        let injectOn = false
        try { injectOn = String(getFlag(d, 'event.causal.inject') || 'off') === 'on' } catch { injectOn = false }
        if (!injectOn) {
          return { ok: false, text: '因果线开关关着（event.causal.inject=off），现在不读边；要追问先开这个开关。' }
        }
        const x = args || {}
        return eventTrace(d, a, { query: String(x.query || ''), eventId: String(x.event_id || ''), ask: String(x.ask || 'all') })
      },
    },
    {
      name: 'act_send',
      description:
        '真正发一条消息出去（微信 / 企业微信 / QQ）。只有用户在设置里打开「发消息」接口后才能用。'
        + 'channel：wechat=个人微信（在本机微信窗口里操作，需要已登录）、wecom=企业微信群机器人、'
        + 'qq=QQ（走本机 OneBot 网关，target 填 QQ 号或群号）、'
        + 'auto=按设置里的顺位（默认 微信 → 企业微信 → QQ，前一条不通就换下一条）。'
        + 'target 是联系人/群名；个人微信会要求在搜索结果里看到完全同名的联系人才发，避免发错人。'
        + '发之前先确认收件人和内容，不确定就问用户，不要猜。发出的话会记进自己的聊天记录，回看得到。'
        + '发出去通常是一轮的最后落手，所以放在动作做完之后；如果发完还要用结果算点什么，先 settle 再发。',
      parameters: schema({
        channel: { type: 'string', enum: ['wechat', 'wecom', 'qq', 'auto'], description: '通道' },
        target: str('收件人：微信联系人名 / QQ 号 / QQ 群号；wecom 可省略'),
        text: str('消息正文'),
      }, ['text']),
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, channel: { type: 'string' }, target: { type: 'string' }, status: { type: 'string' }, detail: { type: 'string' } } },
        render: (_a, v) => TEXT('已发出 · ' + (v.channel || '') + (v.target ? ' → ' + v.target : '') + '\n' + (v.detail || '')),
      },
      timeoutMs: 90000,
      presentCall: (args) => ({ card: 'generic', title: '发消息 · ' + (args.target || args.channel || ''), kind: 'other', rawInput: args }),
      async execute(args) {
        const { db: d, aid: a } = await toolGate('send_message')(db, aid)
        return executeSend(d, a, args || {})
      },
    },
    {
      name: 'act_browse',
      description:
        '查资料或刷 B 站。mode：search=通用网页检索（不限 B 站，返回标题/链接/摘要）；url=抓一个网页的正文；'
        + 'bilibili_search=按关键词搜视频；bilibili_feed=看首页推荐/热门；bilibili_video=看一个视频的详情和高赞评论；'
        + 'deep=给一个题目，多轮检索、去重、抓正文、按可信度交叉印证，写一份带 [S#] 引用报告（慢、耗 token）。'
        + '需要用户打开「浏览」接口。只读，不会自动改任何东西。',
      parameters: schema({
        mode: { type: 'string', enum: ['search', 'url', 'bilibili_search', 'bilibili_feed', 'bilibili_video', 'deep'], description: '模式；deep=一题多轮检索并写报告（慢、耗 token）' },
        topic: str('mode=deep 时的研究主题'),
        goal: str('mode=deep 时想拿它干什么（写进报告的结论）'),
        depth: { type: 'string', enum: ['quick', 'standard', 'deep'], description: 'mode=deep 的深度：quick≈5 个来源 / standard≈9 / deep≈14' },
        aspects: { type: 'array', items: { type: 'string' }, description: 'mode=deep 想特别覆盖的角度，例如 ["成本","监管"]' },
        max_sources: num('mode=deep 最多抓几个来源，3–24'),
        url: str('mode=url 时的网址'),
        query: str('mode=search / bilibili_search 时的关键词'),
        bvid: str('mode=bilibili_video 时的 BV 号'),
        limit: num('返回条数，1–30，默认 10'),
        order: { type: 'string', enum: ['totalrank', 'click', 'pubdate', 'dm', 'stow'], description: 'B 站搜索排序' },
      }, ['mode']),
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, mode: { type: 'string' } } },
        render: (_a, v) => {
          if (!v) return TEXT('没有结果')
          if (v.mode === 'url') return TEXT((v.title ? v.title + '\n' : '') + (v.text || '').slice(0, 6000))
          if (v.mode === 'search') {
            const head = v.answer ? v.answer + '\n\n' : ''
            return TEXT(head + (v.items || []).map((it, i) => (i + 1) + '. ' + it.title + '\n   ' + it.url
              + (it.snippet ? '\n   ' + it.snippet : '')).join('\n')).slice(0, 7000)
          }
          if (v.mode === 'bilibili_video') {
            const d = v.video || {}
            return TEXT([
              d.title, d.author + ' · ' + d.url, '播放 ' + (d.stat && d.stat.view) + ' / 评论 ' + (d.stat && d.stat.reply),
              String(d.description || '').slice(0, 800),
              '',
              '高赞评论：',
              ...(v.comments || []).slice(0, 8).map((c) => '· ' + c.author + '：' + c.text.slice(0, 140)),
            ].join('\n'))
          }
          if (v.mode === 'deep') return TEXT((v.report || '没有报告').slice(0, 16000))
          return TEXT((v.items || []).map((it, i) => (i + 1) + '. ' + it.title + ' — ' + it.author
            + ' · 播放 ' + (it.stat && it.stat.view) + ' · ' + it.duration + '\n   ' + it.url).join('\n') || '没有结果')
        },
      },
      timeoutMs: 420000,
      presentCall: (args) => ({ card: 'generic', title: '浏览 · ' + (args.query || args.url || args.bvid || args.mode), kind: 'fetch', rawInput: args }),
      async execute(args) {
        if (args && args.mode === 'deep') {
          const { db: d, aid: a } = await toolGate('research')(db, aid)
          return { mode: 'deep', ...(await executeResearch(d, a, {
            topic: args.topic, goal: args.goal, depth: args.depth, aspects: args.aspects, max_sources: args.max_sources,
          }, { web: web(), model: model() })) }
        }
        const { db: d, aid: a } = await toolGate('browse')(db, aid)
        return executeBrowse(d, a, args || {}, { web: web(), signal: undefined })
      },
    },
    {
      name: 'act_comment',
      description:
        '在一个公开视频下面发评论（目前支持 B 站）。这是公开、不可撤回的写操作：只有用户明确说「发这条评论」才调用，'
        + '内容要用户先看过。需要「发消息」接口开启，并配置带 SESSDATA + bili_jct 的 B 站 Cookie。'
        + 'target 填 BV 号；text 是评论正文（≤800 字）。',
      parameters: schema({
        platform: { type: 'string', enum: ['bilibili'], description: '平台，目前只有 bilibili' },
        target: str('视频 BV 号，例如 BV1xx411c7mD'),
        text: str('评论正文，最多 800 字'),
      }, ['target', 'text']),
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, target: { type: 'string' }, rpid: { type: 'string' }, url: { type: 'string' } } },
        render: (_a, v) => TEXT('评论已发出：' + (v.url || v.target || '') + (v.rpid ? '\n评论 id ' + v.rpid : '')),
      },
      timeoutMs: 60000,
      presentCall: (args) => ({ card: 'generic', title: '发评论 · ' + (args.target || ''), kind: 'other', rawInput: args }),
      async execute(args) {
        const { db: d, aid: a } = await toolGate('send_message')(db, aid)
        return executeComment(d, a, args || {})
      },
    },
    {
      name: 'act_remind',
      description: '把一件事放进用户的收件箱（可带到期时间）。这是「提醒」接口，不会发微信/QQ；要发消息用 act_send。',
      parameters: schema({
        text: str('提醒什么'),
        at: str('可选，ISO 时间，例如 2026-11-01T09:00:00+08:00'),
      }, ['text']),
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, inbox_id: { type: 'string' } } },
        render: (_a, v) => TEXT('已放进收件箱：' + (v.text || '') + (v.at ? '（' + v.at + '）' : '')),
      },
      timeoutMs: 20000,
      presentCall: (args) => ({ card: 'generic', title: '提醒 · ' + (args.text || ''), kind: 'other', rawInput: args }),
      async execute(args) {
        const { db: d, aid: a } = await toolGate('remind')(db, aid)
        return executeRemind(d, a, args || {})
      },
    },
    {
      name: 'act_hear',
      description:
        '听一段本地音频，把它转成文字。走本机识别（音频不出本机、不花钱），需要设置里启用 DSH 的「语音输入」实验包。'
        + 'path 填音频文件路径，wav / mp3 / amr 都行；转出来是空就当没听出字，不要自己猜内容。'
        + '除了字，还会给出这段声音是怎么说的（快慢、起伏、停顿、音高，见 shape / shape_words）——那是量出来的，不是猜的。',
      parameters: schema({
        path: str('本地音频文件路径，例如 C:\\Users\\me\\voice.wav'), // check-paths:allow 举例给模型看，代码不打开这个路径
        language: str('语言，默认 auto（中英混说也行）'),
      }, ['path']),
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            text: { type: 'string' },
            audio_seconds: { type: 'number' },
            shape_words: { type: 'string' },
          },
        },
        render: (_a, v) => TEXT(v && v.text ? v.text : '没听出字（可能是录音太短或没人说话）'),
      },
      timeoutMs: 180000,
      presentCall: (args) => ({ card: 'generic', title: '听 · ' + String((args && args.path) || '').split(/[\\/]/).pop(), kind: 'other', rawInput: args }),
      async execute(args) {
        return executeHear({ args: args || {}, getSpeech: speech })
      },
    },
    {
      name: 'act_say',
      description:
        '把一句话合成声音。默认直接在本机播出来（play=false 就只生成文件、不吵人）。'
        + '嗓子在 设置 → 意识 → 驱动 → 行动接口 的 voice.* 里配（azure / compat / local，厂商名不进代码）。'
        + '没配好会明说缺哪一项，不会静默。',
      parameters: schema({
        text: str('要念的话，最多 600 字'),
        play: { type: 'boolean', description: '是否直接播放；不填按设置里的 voice.play' },
      }, ['text']),
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, file: { type: 'string' }, format: { type: 'string' }, bytes: { type: 'number' }, played: { type: 'boolean' } } },
        render: (_a, v) => TEXT(
          v && v.played
            ? '念出来了（' + v.bytes + ' 字节，' + v.format + '）：' + v.file
            : '声音生成了，但没播：' + ((v && v.play_error) || '没开播放') + '\n文件：' + ((v && v.file) || '')),
      },
      timeoutMs: 180000,
      presentCall: (args) => ({ card: 'generic', title: '念 · ' + String((args && args.text) || '').slice(0, 20), kind: 'other', rawInput: args }),
      async execute(args) {
        return executeSay({ db: db(), agentId: aid(), args: args || {} })
      },
    },
    {
      /* 说话那一刻的感觉。不是「你这句话把我推到哪」（那是评价层的事），
         是「我开口之前心里是什么样」。写下来，下一次模型调用重拼提示词就带得进来。 */
      name: 'feel',
      /* 写法只在调这个工具时看到——每轮注入的那句（FEEL_TRIGGER）只说什么时候调。
         这样两件事分开：条件在外面，写法在里面。 */
      description: FEEL_GUIDE,
      parameters: schema({
        text: str('一句话：那一下 + 半个能对回现场的锚（第一人称或「小汐」，不写数字和原因）'),
        settle: { type: 'boolean', description: '可选：这件事还压着、你想把它放下一档时带上。只降不升，同一件事越往后越不管用。' },
      }, ['text']),
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, skipped: { type: 'string' }, hint: { type: 'string' }, text: { type: 'string' }, at: { type: 'string' } } },
        // 成功只回一句「记下了。」：落点、换不换落点这些都不往回收。
        // 回执每轮多说一句「你又写手了」，就变成旁边一个监工；那部分我自己翻库看。
        render: (_a, v) => TEXT(
          v && v.ok
            ? '记下了。'
            : ('没记：' + ((v && v.skipped) || '原因不明') + (v && v.hint ? '（' + v.hint + '）' : '')),
        ),
      },
      timeoutMs: 5000,
      presentCall: (args) => ({ card: 'generic', title: '感觉 · ' + String((args && args.text) || '').slice(0, 24), kind: 'other', rawInput: args }),
      async execute(args, exec) {
        const d = db()
        // 先按这条会话自己认人；认不出才退回「当前发起人」。
        const a = aidOfSession(exec) || aid()
        if (!d || !a) return { ok: false, skipped: 'no_db' }
        const sid = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : null

        const r = recordFeel(d, a, { text: args && args.text, sessionId: sid, source: 'tool' })
        /* 放下是另一件事：记下一句 ≠ 那件事就轻了。
           只有我显式带 settle 才动 episode 的强度，而且只降不升、收益递减。 */
        if (r && r.ok && args && args.settle) {
          const s = settleEmotion(d, a, { note: args.text })
          if (s && s.ok) return { ...r, settled: { id: s.id, times: s.times } }
          if (s && s.reason) return { ...r, settleSkipped: s.reason }
        }
        return r
      },
    },
    {
      /* 自标事实：白天只把这一条记进 flags，不在当时写库。
         夜里会不会写进事实库，只看 memory.facts.selfmark.promote。
         quote 必须在这一轮主人原话里逐字出现；text 4~40、quote 4~80；每天最多 2 条。 */
      name: 'mark_fact',
      description: '聊天时把一句值得记住的事实标下来（入料，不等于记住；夜里统一判留不留）。像 feel 一样是我自己的动作，不是每轮必填，每天最多 2 条。'
        + '只在「换一天、换一件事还成立」时用。不写：这一轮的任务、问句、情绪、转述（「他刚才说」）、我的推测、自省感慨。'
        + 'text 用原话里的那截词句（quote 里逐字有），别改成自己的话。',
      parameters: schema({
        text: str('一句能独立成立的事实，4~40 字：必须能在 quote 里逐字找到（库里的 value 也是这么卡的）'),
        quote: str('原话：必须能在这一轮主人说的话里逐字找到（4~80 字）'),
        subject: str('主语：主人 / 小汐 / 项目名；不填默认「主人」'),
        kind: {
          type: 'string', enum: ['preference', 'boundary', 'profile', 'project', 'behavior', 'world'],
          description: 'preference=稳定偏好 / boundary=边界规矩 / profile=身份处境 / project=项目决定 / behavior=行为习惯 / world=通用规律（都能落到 fact_struct 的 kind+predicate）',
        },
      }, ['text', 'quote', 'kind']),
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, skipped: { type: 'string' }, today: { type: 'number' }, cap: { type: 'number' }, text: { type: 'string' } } },
        /* 只回一句账：落点、影子都不往回收。像 feel 一样，不当监工。 */
        render: (_a, v) => {
          if (!v || !v.ok) return TEXT('没记：' + ((v && v.skipped) || '原因不明'))
          const n = v.today + '/' + v.cap
          if (v.promote === 'on') return TEXT('记下了（' + n + '）。夜里判成留下才进事实库。')
          if (v.promote === 'dry') return TEXT('记下了（' + n + '）。夜里只出计划，不进事实库。')
          return TEXT('记下了（' + n + '）。不进事实库。')
        },
      },
      timeoutMs: 5000,
      presentCall: (args) => ({ card: 'generic', title: '记事实 · ' + String((args && args.text) || '').slice(0, 20), kind: 'other', rawInput: args }),
      async execute(args, exec) {
        const d = db()
        const a = aidOfSession(exec) || aid()
        if (!d || !a) return { ok: false, skipped: 'no_db' }
        if (String(getParam(d, a, 'memory.facts.selfmark') || 'shadow') === 'off') {
          return { ok: false, skipped: '自标事实是关着的' }
        }
        let promote = 'on'
        try {
          const raw = getParam(d, a, 'memory.facts.selfmark.promote')
          promote = (raw == null || raw === '') ? 'on' : String(raw)
        } catch { promote = 'off' }
        const text = String((args && args.text) || '').trim()
        const quote = String((args && args.quote) || '').trim()
        const kind = String((args && args.kind) || '').trim()
        const subject = String((args && args.subject) || '主人').trim()
        const KINDS = ['preference', 'boundary', 'profile', 'project', 'behavior', 'world']
        if (!text || text.length < 4 || text.length > 40) return { ok: false, skipped: 'text 要 4~40 字' }
        if (!quote || quote.length < 4 || quote.length > 80) return { ok: false, skipped: 'quote 要 4~80 字' }
        if (!KINDS.includes(kind)) return { ok: false, skipped: 'kind 只能是 ' + KINDS.join('/') }
        if (!subject || subject.length > 20) return { ok: false, skipped: 'subject 要 1~20 字' }
        // 库里的值上限：preference/project 只收 20，其余 40；夜里升格不会再被 value_long 拦。
        const maxText = (kind === 'preference' || kind === 'project') ? 20 : 40
        if (text.length > maxText) return { ok: false, skipped: 'text 太长：' + kind + ' ≤' + maxText + ' 字' }
        // 和 fact_candidate 同一套「不是事实」的规则：任务口令 / 指代 / 程度词。
        const flat = stripSpace(text)
        if (COMMAND_RE.test(flat) || DIRECTIVE_RE.test(flat) || BARE_NUMBER_RE.test(flat)) {
          return { ok: false, skipped: '这一轮的任务口令不收' }
        }
        if (TASK_DEIXIS_RE.test(flat)) return { ok: false, skipped: '带这一轮指代的词不收' }
        if (VAGUE_VALUE_RE.test(flat)) return { ok: false, skipped: '程度词不收' }
        // text 必须能在 quote 里逐字找到（库里 value ⊂ quote 用的是 stripSpace），不改成自己的话。
        if (!stripSpace(quote).includes(flat)) return { ok: false, skipped: 'text 要在 quote 里逐字找到（别改成自己的话）' }
        // 这一轮的原话：交给 recall_tool 的只读函数取（actions 自己不读 fragments）。
        const sid = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : ''
        const row = latestUserFragment(d, { sessionId: sid, agentId: a })
        if (!row || !String(row.text || '').includes(quote)) {
          return { ok: false, skipped: 'quote 不在这一轮原话里（要逐字）' }
        }
        // 日界跟夜巡共用 04:00：0~4 点标的事实算前一天，别被漏审。
        const day = localDayAt(new Date(), 4)
        const prefix = 'memory.fact.selfmark.' + a + '.' + day + '.'
        let todayRows = []
        try { todayRows = d.prepare('SELECT value FROM flags WHERE key LIKE ?').all(prefix + '%') } catch { todayRows = [] }
        // 写时查重：同 aid 最近的自标账（跨天、同义写法也算）+ 库里 live 事实。
        const dupKey = subjectKey(subject) + '|' + normRuleKey(text)
        let recentRows = []
        try { recentRows = d.prepare('SELECT value FROM flags WHERE key LIKE ?').all('memory.fact.selfmark.' + a + '.%') } catch { recentRows = [] }
        for (const r of recentRows) {
          try {
            const m = JSON.parse(String(r.value))
            if (subjectKey(m && m.subject) + '|' + normRuleKey(m && m.text) === dupKey) {
              const where = String(m && m.day) === day ? '今天' : '最近'
              return { ok: false, skipped: where + '已经记过这一条了（同义写法也算）' }
            }
          } catch { /* 坏账不挡新标 */ }
        }
        try {
          if (hasLiveFact(d, subjectKey(subject), valueKey(text))) return { ok: false, skipped: '库里已经有这条事实了' }
        } catch { /* fact_struct 没建就按空算 */ }
        const n = todayRows.length
        if (n >= 2) return { ok: false, skipped: '今天已经 2 条了（上限 2/天）', today: n, cap: 2 }
        const key = prefix + (n + 1)
        d.prepare('INSERT OR REPLACE INTO flags(key,value) VALUES(?,?)').run(key, JSON.stringify({
          text, quote, kind, subject, fragment_id: row.id || null, day, at: now(), turn_id: row.turn_id || null, session_id: sid || null, mode: 'shadow',
        }))
        return { ok: true, today: n + 1, cap: 2, text, subject, kind, promote }
      },
    },
    {
      /* 动机与计划（P1）：交一版「这轮为什么值得做 + 台上做哪几件事」。
         名字用 plan_note 而不是 plan：plan 在宿主里像是个内部概念，注册上去会被静静丢掉
         （2026-11-24 实测：工具表里一直没有它，报 unknown tool）。 */
      name: 'plan_note',
      description: '交一版：这一轮做什么、为什么值得做。交代完就不用管——它会自己把这件事往上推成一条链，收口时自己挂到树上。'
        + 'motive 写一句这轮为什么值得做（要写清这个动机所指的对象）；items 台上三条左右；说话类条目 talk=true；close=true 表示这轮收口。'
        + '别的字段都不用填。',
      parameters: schema({
        motive: str('这一轮为什么值得做（一句话，要带对象；没变就抄前面的）'),
        source: { type: 'string', enum: ['user', 'doc', 'self'], description: '动机挂在哪：他的话=user / 文档里的事=doc / 我自己想的=self' },
        items: {
          type: 'array',
          description: '台上这轮要做的，三条左右',
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              id: str('这条的编号，改版时要沿用'),
              text: str('这轮要做的那件事（说话、看、写都算）'),
              done: { type: 'boolean', description: '做完没有' },
              talk: { type: 'boolean', description: '说话/陪聊类条目填 true：说出口就算做完，说完直接勾，不用等工具' },
            },
            required: ['id', 'text'],
          },
        },
        deferred: {
          type: 'array',
          description: '台下延后项。延后旧条目：原 id 或原文 + 一句原因（空原因不算）。',
          items: {
            type: 'object',
            properties: { id: str('原 id（或写原文）'), text: str('延后的事'), reason: str('为什么延后（必填）') },
            required: ['text'],
          },
        },
        note: str('这一版为什么改（第二版起必填）'),
        // 2026-12-03（主人）：上推的句子由我在调用工具时直接写进去，不交给插件另开请求去问。
        // 顺序就是链的顺序：物理 → 心理 → 伦理，一层 1-3 句；下一句必须是上一句的上推（层内层外都算）。
        // 只有判官是另请的新请求——我写一句，它判一句，判过才落链。
        chain: {
          type: 'array',
          description: '上推的句子，我一次写完（顺序即链序，一层 1-3 句，下一句必须是上一句的上推）。'
            + '每项 { text, tier? }；tier 不填就让判官判。给了这一段，插件就不再自己去问模型。',
          items: {
            type: 'object',
            properties: {
              text: str('一句话'),
              tier: { type: 'string', enum: ['physical', 'psychological', 'ethical'], description: '这一层（不填就交给判官判）' },
            },
            required: ['text'],
          },
        },
        step: {
          type: 'object',
          description: '一条路：这轮做了什么事，就一句话。'
            + '不用选去处：有在推的链就自动接上，没有它就是这条链的第一条。'
            + '要把这条链挂到树上时，只传 at:"tree"（不带 text，三层齐才挂）。',
          properties: {
            text: str('这轮做的那件事，一句话'),
            at: { type: 'string', enum: ['tree'], description: '只有 tree：把这条链挂到树上（不带 text）' },
          },
        },
        close: { type: 'boolean', description: '到此为止填 true：之后只能读、不能再动手。想边做边说就别带；重开就交一版不带 close、换台面的。' },
        // 2026-12-11（P1）：可选动机线——接哪根 motive 枝，或 none 不接；不带就不表态。
        line: str('可选：接哪根动机枝（br_*）或 none 不接；带 br_* 时读口「现在」优先用它'),
      }, ['motive']),
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' }, seq: { type: 'number' }, reason: { type: 'string' },
            items: { type: 'number' }, deferred: { type: 'number' }, motiveChanged: { type: 'boolean' }, diff: { type: 'object' },
          },
        },
        render: (_a, v) => {
          if (!v || !v.ok) return TEXT('没交成：' + planFailText(v && v.reason))
          // 2026-11-26 裁决：回执必须报这一版怎么表态的。以前只报条数，跳过在反馈里没有声音。
          const ps = { picked: '路径已交', skip: '写了理由没挂', none: '这版没表态' }[v.pathState] || ''
          // S5（2026-11-27）：回执要报「落了几跳、挂到谁」——只报表态不够，跳过就看不见。
          const land = (v.landed || v.reused)
            ? ' · 落了 ' + (v.landed || 0) + ' 跳' + (v.reused ? '（' + v.reused + ' 跳早就在库里，没往上走）' : '')
            : ''
          const fromDraft = v.pathFrom ? ' · 用了第 ' + v.pathFrom + ' 版草稿的路径' : ''
          const mount = v.hangKind === 'hooked' ? ' · 挂到旧线' : v.hangKind === 'already' ? ' · 早就挂着' : v.hangKind === 'undetermined' ? ' · 标了未定' : ''
          // 2026-12-03：自动往上推 / 自动挂树的结果必须说出来。落进数据不报，等于没发生。
          const chainLine = v.chainAuto
            ? (v.chainAuto.bounce
              // 2026-12-03（主人）：打回不是失败，是让写的人知道哪一句该改。
              ? ' · 打回：' + String(v.chainAuto.reason || '')
              : (Array.isArray(v.chainAuto.landed) && v.chainAuto.landed.length
                ? ' · 链落了 ' + v.chainAuto.landed.length + ' 句'
                : ' · 往上推没成（' + String(v.chainAuto.reason || '') + '）：要推就再叫一次 climb_chain'))
            : ''
          const hangLine = v.hangAuto
            ? (v.hangAuto.ok ? ' · 已挂到树上' : ' · 挂树没成：' + String(v.hangAuto.reason || ''))
            : ''
          return TEXT('计划已交：第 ' + v.seq + ' 版 · 台上 ' + v.items + ' 条 · 台下 ' + v.deferred + ' 条'
            + (v.closed ? ' · 已声明收口' : '')
            + (v.motiveChanged ? ' · 动机变了' : ' · 动机同前')
            + (ps ? ' · ' + ps : '')
            + land + mount + fromDraft + chainLine + hangLine
            + (v.candidates && v.candidates.length ? ' · 像「' + String((v.candidates[0] && v.candidates[0].text) || '').slice(0, 16) + '」' : ''))
        },
      },
      // 2026-12-01：工具只有 5 秒，收口/挂树撞线就整笔失败；给到 15 秒留余量。
      timeoutMs: 15000,
      presentCall: (args) => ({ card: 'generic', title: '计划 · ' + String((args && args.motive) || '').slice(0, 20), kind: 'other', rawInput: args }),
      async execute(args, exec) {
        const d = db()
        const a = aidOfSession(exec) || aid()
        if (!d || !a) return { ok: false, reason: 'no_db' }
        // 2026-12-03（主人：动机库两套都关）：树入口的总闸。off 时 step/chain 一律不收，
        // 计划本身照常交——关的是树，不是计划。
        if (String(getParam(d, a, 'intent.tools') || 'on') === 'off' && args && (args.step || args.chain)) {
          return { ok: false, reason: 'intent-tools-off：动机库这套已经关掉了，这版只记计划、不碰树。' }
        }
        // 2026-12-03（主人：老的一次写一串的直接删、不要留）：entry 上没有那张表了，
        // 只认 step：一句话；挂树时 at:'tree'。
        // pendTop：接上一条时记下链顶 id，落完之后补一条主父边。
        let pendTop = null
        if (args && args.step) {
          const stepText = String(args.step.text || '').trim()
          const at = String(args.step.at || 'top').trim()
          // 链顶 = 最上面那层（没有 main 父的那个，它紧挨着根）。
          const openRow = d.prepare(`SELECT i.id, i.text, i.tier FROM intent i
            WHERE i.agent_id=? AND i.status='active' AND COALESCE(i.anchor,'')!='root'
            AND NOT EXISTS (SELECT 1 FROM intent_edge e WHERE e.child_id=i.id AND e.kind='main')
            ORDER BY i.created_at DESC LIMIT 1`).get(a)
          const topText = openRow ? String(openRow.text) : ''
          const WHY_UP = '这一跳是接着上面那句往上走出来的'
          if (at === 'tree') {
            // 挂树是一个动作，不是一段路径：直接挂，不再让顶上那段去判档。
            // 没有开放端 = 已经挂过了（三层齐时收口会自动挂），幂等返回成功。
            if (!openRow) {
              const hungRow = d.prepare(`SELECT i.id FROM intent i
                WHERE i.agent_id=? AND i.status='active' AND COALESCE(i.anchor,'')!='root'
                AND EXISTS (SELECT 1 FROM intent_edge e WHERE e.parent_id=i.id AND e.kind='main')`).get(a)
              if (hungRow) return { ok: true, hung: true, reason: '这条链已经挂在树上了' }
              return { ok: false, reason: 'chain-missing' }
            }
            let leafId = String(openRow.id)
            let guard = 0
            while (guard++ < 12) {
              const c = d.prepare("SELECT child_id FROM intent_edge WHERE parent_id=? AND kind='main'").get(leafId)
              if (!c) break
              leafId = String(c.child_id)
            }
            const rr = d.prepare("SELECT id FROM intent WHERE agent_id=? AND status!='removed' AND text=? LIMIT 1").get(a, '能作为我自己继续存在')
            if (!rr) return { ok: false, reason: 'root-must-be-anchor' }
            const h = hangChain(d, a, { leafId, parentId: String(rr.id) })
            if (!h || h.ok !== true) return { ok: false, reason: String((h && h.reason) || 'tier-incomplete') }
            return { ok: true, hung: true, reason: '这一步把链接到树上了' }
          }
          if (!stepText) return { ok: false, reason: 'step-text：一句话说清这轮做了什么' }
          // 2026-12-03（主人：开新链不该是个选项）：去处只剩两种——写一句 / 挂树。
          // 写一句时系统自己看：有在推的链接上，没有就是这条链的第一条。不再让人选「开新」。
          if (openRow) {
            pendTop = String(openRow.id)
            args = { ...args, path: [
              { text: topText, pick: 'child', why: WHY_UP, old: true, tier: String((openRow && openRow.tier) || '') },
              { text: stepText, pick: 'new', why: WHY_UP },
            ] }
          } else {
            args = { ...args, path: [{ text: stepText, pick: 'new', why: WHY_UP }] }
          }
        }
        // 轮次号按「意识体 + 会话」存。不把会话号传进去，提交只会去找没有会话的那一格，真对话里永远是 no-turn。
        const sid = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : null
        // 2026-11-30 22:3x：光提示不够。同一面墙连撞三次之后，形状一字没改的版本不再放行，
        // 逼它改一样东西（路径真改写 / pathSkip 收掉 / 换台面），别再拿整轮时间换同一条错。
        try {
          const ctxG = currentMotivationTurn(a, sid)
          const last = lastPlanReject(d, a, ctxG ? ctxG.turnId : '')
          const pathLenG = Array.isArray(args && args.path) ? args.path.length : 0
          const skipG = !!(args && String(args.pathSkip || '').trim())
          if (last && Number(last.streak) >= PLAN_REJECT_STREAK_HINT
            && Number(last.pathLen) === pathLenG && !!last.skip === skipG) {
            return {
              ok: false,
              streak: Number(last.streak),
              reason: 'repeat-wall：同一个理由（' + String(last.code || '') + '）已经连着退回 ' + Number(last.streak)
                + ' 次，这一版跟上次形状一样（路径 ' + pathLenG + ' 层' + (skipG ? '、带 pathSkip' : '') + '），门不再收。'
                + '要过就改一样东西：路径真改写，或者用 pathSkip 讲明这轮为什么挂不上；也可以换台面重开。',
            }
          }
        } catch { /* 查不到就不拦 */ }
        // 2026-11-29 主人定：判官开 on 之后，被判「没升级」的那条路径要重写，不许原样再交。
        try {
          const blockedRow = d.prepare("SELECT value FROM flags WHERE key='intent.judge.block'").get()
          if (blockedRow && blockedRow.value) {
            let b = null
            try { b = JSON.parse(String(blockedRow.value)) } catch { b = null }
            // 2026-12-03：一步式入口带进来的旧段（old:true）不参与「被判不合格」的比对——
            // 它不是这一版新写的，拦住它等于让人永远交不上去。
            const nowTexts = (Array.isArray(args && args.path) ? args.path : []).filter((x) => !(x && x.old === true)).map((x) => String((x && x.text) || ''))
            // 2026-11-29 主人：按层拦——判官点过名的那一层，不许原样再交。
            // （整条路径一样才拦太松，换一层别的就绕过去了。）
            const hit = judgeBlockHit(b, nowTexts)
            if (hit.length) {
              return { ok: false, reason: 'judge-rework：第 ' + hit.map((h) => h.i).join('、') + ' 层被判不合格（' + String(b.why || '').slice(0, 30) + '），这几层要真改写：' + hit.map((h) => String(h.text).slice(0, 18)).join(' / ') }
            }
            const incoming = JSON.stringify((Array.isArray(args && args.path) ? args.path : []).filter((x) => !(x && x.old === true)).map((x) => String((x && x.text) || '')))
            if (b && Array.isArray(b.texts) && JSON.stringify(b.texts.map((t) => String(t))) === incoming) {
              return { ok: false, reason: 'judge-flat-rework：上一版这条路径被判「没升级或写成做法」（' + String(b.why || '').slice(0, 30) + '），改完再交' }
            }
            d.prepare("DELETE FROM flags WHERE key='intent.judge.block'").run()
          }
        } catch { /* 读不到就不拦 */ }
        // 2026-11-29 上推影子打回：因果促成判出断点的那几层，原样再交要拒（只对断点层，不拦整条）。
        try {
          const uwbRow = d.prepare("SELECT value FROM flags WHERE key='intent.upwalk.block'").get()
          if (uwbRow && uwbRow.value) {
            let b2 = null
            try { b2 = JSON.parse(String(uwbRow.value)) } catch { b2 = null }
            const nowTexts2 = (Array.isArray(args && args.path) ? args.path : []).filter((x) => !(x && x.old === true)).map((x) => String((x && x.text) || ''))
            const hit2 = judgeBlockHit(b2, nowTexts2)
            if (hit2.length) {
              return {
                ok: false,
                reason: 'upwalk-rework：第 ' + hit2.map((h) => h.i).join('、') + ' 层接不住下一跳（' + String(b2.why || '').slice(0, 50)
                  + '）。改写先问两句：① 这层做成了，紧跟着会真的发生什么新事；② 那件新事之后能做到什么原来做不到的。要真改的是：'
                  + hit2.map((h) => String(h.text).slice(0, 18)).join(' / '),
              }
            }
            d.prepare("DELETE FROM flags WHERE key='intent.upwalk.block'").run()
          }
        } catch { /* 读不到就不拦 */ }
        // 2026-11-30：写路径时按档判一遍，第一处跨两档或层数不足就拒。
        // 耗时实测：一票 376–692 ms，三票 0.8–2.0 s；plan_note 预算 5 s，一票留足余量。
        // 参数 intent.tier：off 不判 / shadow 只记 / on 才拦。默认 shadow。
        let tiersArr = null
        let bucketArr = null
        let stageOnA = false
        // 2026-12-02：分阶段门在 submitPlan 之前拒收，原来绕过了下面的 plan.reject 台账和连退计数
        // （真机 03:58 那条 mixed 被拒，台账里一条都没有）。拒收统一走这里落账。
        const rejectOut = (rr) => {
          try {
            const ctxR0 = currentMotivationTurn(a, sid)
            const streak0 = recordPlanReject(d, a, {
              turnId: ctxR0 ? ctxR0.turnId : '',
              reason: rr.reason,
              motive: args && args.motive,
              pathLen: Array.isArray(args && args.path) ? args.path.length : 0,
              skip: !!(args && String(args.pathSkip || '').trim()),
            })
            if (streak0 >= PLAN_REJECT_STREAK_HINT) {
              return { ...rr, streak: streak0, reason: String(rr.reason || '') + '（同一个理由连着退回 ' + streak0 + ' 次：别原样重交，按这条说的改一处再交。）' }
            }
          } catch { /* 记账失败不影响拒收 */ }
          return rr
        }
        try {
          // 2026-12-03（开关收成一个总闸）：intent.entry = one（默认，新路）/ legacy（旧路）。
          // 新路下判层固定开着——写的人不该再去配 tier/stage/land 这一堆；
          // 想完全回到旧行为就把总闸拨到 legacy，各开关照旧各管各的。
          const tcRaw = String(getParam(d, a, 'intent.tier') || 'shadow')
          const entryMode = String(getParam(d, a, 'intent.entry') || 'legacy')
          const tc = entryMode === 'legacy' ? tcRaw : 'on'
          const tp0 = Array.isArray(args && args.path) ? args.path : []
          const texts0 = tp0.map((x) => String((x && x.text) || '').trim()).filter(Boolean)
          // 2026-12-01：提交路径上同步判层就是工具超时的源头（工具总共 5 秒，判层一轮模型调用就吃满，
          // 排队时直接「tool call timed out after 5000ms」）。只在 tier=on 时才同步判；其余全交后台补档。
          // 2026-12-01 21:4x：收口版（close=true）不判档不判桶——它只是把这一轮收掉，
          // 多跑两次模型判定只会让「收口」这唯一出口更容易超时（真机上就卡死在这）。
          // 2026-12-02 分阶段（主人：先把物理那几层写完、判过；再写心理；再写伦理；最后才到顶，不回头不跨档）：
          // 一版一档；库里已有的旧段档读库、不再判，只判这一版的新段；再交给 stageVerdict 定这一版能不能过。
          // 判层没给出结果仍然退回（没判过不许上推）；超时就退回的问题见设计稿「实用化审视」乙1，这里不动它。
          stageOnA = tc === 'on' && stageGateOn(d, a)
          // 2026-12-02 13:3x 真机数据：分阶段上线后 20 个带路径的版本里 19 个是「收口版直接带路径」，
          // 原来这里排除了 close，所以 19 条链全绕过了分阶段门、落成没档的节点。判层现在 p50 577 ms，
          // 收口版带 path 也要判、也要过门（close 没带 path 时读草稿，草稿里已经带着档）。
          // 2026-12-03 10:0x：收口版（close=true）不进层闸——它只是把这一轮收掉。
          // 今早 09:56 就是死在这：台上勾完了、门停在 settle，唯一出口是带 close 的 plan_note，
          // 而那一版又跑判层，被 tier-mixed / tier-root-alone 顶回来，来回三分多钟出不去。
          // 2026-12-03：收口版带新层时也要判（原来收口整段跳过，混档路径能绕过这一门）。
          if (stageOnA && texts0.length >= 1) {
            const m4s = model()
            const rootFlagsS = tp0
              .filter((x) => String((x && x.text) || '').trim())
              .map((x) => !!x && (x.pick === 'root' || String(x.text || '').trim() === ANCHOR_TEXT))
            const known = texts0.map((t, i) => {
              if (rootFlagsS[i]) return { old: true, tier: 'ethical' }
              // 2026-12-03：一步式入口带来的旧段，直接按它自己的档算，不再送判官（不然档会盖错位）。
              const seg0 = tp0[i]
              if (seg0 && seg0.old === true) return { old: true, tier: String(seg0.tier || '') }
              return lookupIntentTier(d, a, t)
            })
            const freshIdx = texts0.map((_, i) => i).filter((i) => !known[i].old)
            const judgedS = {}
            if (freshIdx.length) {
              if (!m4s) return rejectOut({ ok: false, reason: 'tier-gate：没有可用的判层模型，这一版不过。再交一次。' })
              const hctxS = hostDeps.getHostCtx ? hostDeps.getHostCtx() : null
              const canHostS = !!(hctxS && llmAvailable(hctxS))
              const tsStart = Date.now()
              const tierStatsS = {}
              const rawS = await withBudget(judgeTier({
                complete: (req) => canHostS
                  ? hostChat(hctxS, { system: req.system, text: req.text, maxTokens: 1200, temperature: 0, reasoningEffort: 'off', stats: tierStatsS })
                  : hostComplete(d, { complete: (r2) => m4s.complete(r2), block: 'chat', label: 'chat:intent-tier', timeoutMs: PLAN_JUDGE_BUDGET_MS, ...req }),
                texts: freshIdx.map((i) => texts0[i]),
                repeat: 1,
              }), PLAN_JUDGE_BUDGET_MS, 'tier')
              const skippedS = !!(rawS && (rawS.budget || rawS.failed))
              const jt = skippedS ? null : rawS
              try {
                d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                  'evt_t' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                  String(a), 'intent.tier', JSON.stringify({
                    mode: 'stage', ok: !!(jt && jt.ok), freshN: freshIdx.length, oldN: texts0.length - freshIdx.length,
                    skipped: jt ? null : (rawS && rawS.failed ? 'error' : 'budget'), budgetMs: PLAN_JUDGE_BUDGET_MS, ms: Date.now() - tsStart,
                    effort: tierStatsS.effort || '', tiers: (jt && Array.isArray(jt.tiers)) ? jt.tiers.map((x) => x.tier) : [],
                  }), new Date().toISOString(),
                )
              } catch { /* 记账失败不影响交版 */ }
              if (!jt || !jt.ok || !Array.isArray(jt.tiers) || jt.tiers.length !== freshIdx.length) {
                return rejectOut({ ok: false, reason: 'tier-gate：判层没给出结果（' + ((rawS && rawS.reason) || 'budget') + '），这一版不过。再交一次。' })
              }
              freshIdx.forEach((i, k) => { judgedS[i] = String((jt.tiers[k] && jt.tiers[k].tier) || '') })
            }
            const segsNF = texts0.map((t, i) => ({ text: t, tier: known[i].old ? known[i].tier : (judgedS[i] || ''), root: rootFlagsS[i] }))
            const sv = stageVerdict(d, a, segsNF)
            if (!sv.ok) {
              const nearAtS = Number.isFinite(sv.at) ? sv.at : 0
              const shownS = String(texts0[nearAtS] || '').slice(0, 18)
              const miss = (sv.missing || []).map((t) => TIER_LABEL[t] || t).join('、')
              // 真机回放：16/20 个真版本被拒，模型只看到代号很难改对。把「该怎么改」直接写在回执里：
              // 哪几层判成了哪一档、这一版该留哪几层、下一版从哪层续。
              const lab = (t) => TIER_LABEL[t] || t
              const freshS = segsNF.map((x, i) => ({ ...x, i, fresh: !known[i].old && !rootFlagsS[i] })).filter((x) => x.fresh)
              let hintS = ''
              // 2026-12-03（一条路）：判不过只回一句人话 + 一个下一步，不再摆一堆档名。
              if (sv.reason === 'tier-mixed') {
                hintS = ' 这版写了两层，先只留最近那层，上面那层下一版再写。'
              } else if (sv.reason === 'tier-start') {
                hintS = ' 这版从中间开始了：先写一件这轮真做过的具体小事。'
              } else if (sv.reason === 'tier-root-alone') {
                hintS = ' 到顶这版只带最顶上那层和终点，新的一层下一版单独交。'
              } else if (sv.reason === 'tier-incomplete') {
                hintS = ' 三层还没齐' + (sv.missing && sv.missing.length ? '，还差' + lab(sv.missing[0]) + '那层' : '') + '：把它写出来再交。'
              } else if (sv.reason === 'tier-not-open') {
                hintS = ' 这一层上面已经有东西了：接着最上面那层往上写。'
              } else if (sv.reason === 'tier-unjudged') {
                hintS = ' 这句没判出层：说清是这轮做的具体事，还是一段时间的状态。'
              } else if (sv.reason === 'tier-backward') {
                hintS = ' 这比上一条低了：往上写一层。'
              } else if (sv.reason === 'tier-stack') {
                // 2026-12-03：原来只说「这一层够了」，让人以为往上写就行；其实是「你这句话又被判成同一层」。
                hintS = ' 这句又判成了同一层（这一层已经满了）：换一句更像上一层的话，或者直接往上写一层。'
              }
              return rejectOut({ ok: false, reason: sv.reason + '：第 ' + (nearAtS + 1) + ' 层「' + shownS + '」' + (miss ? '，还缺' + miss : '') + '。' + hintS })
            }
            tiersArr = [...sv.tiers].reverse()
          }
          if (tc === 'on' && !stageOnA && !(args && args.close) && texts0.length >= 2) {
            // 2026-12-02：被判层闸挡下的版本原来不留痕，事后只能猜为什么退。
            // 记一条 intent.tier.gate，之后能数出「没判出 / 盖不全 / 缺档 / 跳档」各占多少。
            const gateLog = (reason, detail) => {
              try {
                d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                  'evt_g' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                  String(a), 'intent.tier.gate',
                  JSON.stringify({ reason: String(reason || ''), ...(detail || {}) }),
                  new Date().toISOString(),
                )
              } catch { /* 记账失败不拦 */ }
            }
            const m4 = model()
            if (m4) {
              const hctx4 = hostDeps.getHostCtx ? hostDeps.getHostCtx() : null
              const canHost4 = !!(hctx4 && llmAvailable(hctx4))
              const tjStart = Date.now()
              // 2026-12-01：宿主不声明 none，传上去会被静默摘掉、回落 high（intent_judge 开头记过这坑）。
              // 这里不再传 none 装样子：改传 minimal，并把 stats 带出来记账，看它实际落在哪档、思考多少字。
              const tierStats = {}
              const tjRaw = await withBudget(judgeTierPath({
                complete: (req) => canHost4
                  ? hostChat(hctx4, { system: req.system, text: req.text, maxTokens: 1200, temperature: 0, reasoningEffort: 'off', stats: tierStats })
                  : hostComplete(d, { complete: (r2) => m4.complete(r2), block: 'chat', label: 'chat:intent-tier', timeoutMs: PLAN_JUDGE_BUDGET_MS, ...req }),
                path: texts0,
                repeat: 1,
              }), PLAN_JUDGE_BUDGET_MS, 'tier')
              // 预算到了/判定抛错就放弃这一版的判定（不是放弃交版）：tier 判不出来只当没判。
              const tjSkipped = !!(tjRaw && (tjRaw.budget || tjRaw.failed))
              const tj = tjSkipped ? null : tjRaw
              // 2026-12-02：on 模式下判层是闸，不是记账——没判出结果就不许放行（原来超时/抛错都照交）。
              if (tc === 'on' && !tj) {
                gateLog('no-result', { why: (tjRaw && tjRaw.reason) || 'budget', budgetMs: PLAN_JUDGE_BUDGET_MS })
                return { ok: false, reason: 'tier-gate：判层没给出结果（' + ((tjRaw && tjRaw.reason) || 'budget') + '），这一版不过。再交一次。' }
              }
              // 判层必须盖住提交的每一段；盖不全就是缺一档，同样不过。
              if (tc === 'on' && tj && tj.ok && (!Array.isArray(tj.tiers) || tj.tiers.length !== texts0.length)) {
                gateLog('partial', { got: Array.isArray(tj.tiers) ? tj.tiers.length : 0, need: texts0.length })
                return { ok: false, reason: 'tier-gate：判层只回了 ' + (Array.isArray(tj.tiers) ? tj.tiers.length : 0) + ' 段，路径有 ' + texts0.length + ' 段，盖不全不过。' }
              }
              // shadow 只记账。档数组传进挂树后，写版模式会按档拒收，等于把 shadow 当成 on。
              if (tc === 'on' && tj && tj.ok && Array.isArray(tj.tiers) && tj.tiers.length === texts0.length) tiersArr = [...tj.tiers].reverse()
              // 2026-12-02：分档推进在提交口先拦一道（挂树时 climbTierVerdict 还会再拦一次，同一把尺）：
              // 没判过档不许上推；物理 1~3 层判过才到心理、心理判过才到伦理；要挂树则三档各一层。
              // 终极那句自己总被判成伦理档，但它不算伦理层——原来 ts0.includes('ethical') 被它自己顶过去了。
              if (tc === 'on' && tj && tj.ok && Array.isArray(tj.tiers) && tj.tiers.length === texts0.length) {
                const rootFlags = tp0
                  .filter((x) => String((x && x.text) || '').trim())
                  .map((x) => !!x && (x.pick === 'root' || String(x.text || '').trim() === ANCHOR_TEXT))
                const seqTop = texts0.map((_, i) => ({ tier: String(tj.tiers[i] || ''), root: !!rootFlags[i], fresh: true })).reverse()
                const maxPer0 = Number(getParam(d, a, 'intent.tier.max-per-level'))
                const maxPerN = Number.isFinite(maxPer0) && maxPer0 >= 1 ? Math.floor(maxPer0) : 3
                const cv = climbTierVerdict(seqTop, { maxPer: maxPerN, wantRoot: rootFlags.some(Boolean) })
                if (!cv.ok) {
                  const nearAt = seqTop.length - 1 - (cv.at || 0)
                  const shown = String(texts0[nearAt] || '').slice(0, 18)
                  gateLog(cv.reason || 'climb', { at: nearAt, text: shown, missing: cv.missing || null })
                  if (cv.reason === 'tier-unjudged') {
                    return { ok: false, reason: 'tier-unjudged：第 ' + (nearAt + 1) + ' 层「' + shown + '」没判出档，判过才许往上推。把这句写得更具体（说清哪个时刻做了什么 / 哪段时间里怎样）再交。' }
                  }
                  if (cv.reason === 'tier-incomplete') {
                    const miss = (cv.missing || []).map((t) => TIER_LABEL[t] || t).join('、')
                    return {
                      ok: false,
                      reason: 'tier-incomplete：这条链要挂树，但还缺' + miss + '层（终极那句自己不算伦理层）。物理 → 心理 → 伦理，每层写的都是「为了什么」，不是「做了什么」；上一句得是为了下一句才做的。',
                    }
                  }
                  if (cv.reason === 'tier-stack') return { ok: false, reason: 'tier-stack：第 ' + (nearAt + 1) + ' 层「' + shown + '」让同一档叠到第 ' + (maxPerN + 1) + ' 层（一档最多 ' + maxPerN + ' 层）。这一档先收，往上跨一档再写。' }
                  if (cv.reason === 'tier-backward') return { ok: false, reason: 'tier-backward：第 ' + (nearAt + 1) + ' 层「' + shown + '」比它下面一层档位还低（倒回去了）。往上只能同档或高一档。' }
                }
              }
              if (tj && tj.ok && (tj.stoppedAt != null || tj.tooShort) && tc === 'on') {
                gateLog('tier-jump', { stoppedAt: tj.stoppedAt, tooShort: !!tj.tooShort })
                const h = tj.stoppedAt != null ? tj.hops[tj.stoppedAt - 1] : null
                const why = tj.tooShort
                  ? ('这条链只有 ' + texts0.length + ' 层，中间缺一层')
                  : ('第 ' + tj.stoppedAt + ' 跳从' + (TIER_LABEL[h.from] || h.from) + '直接跳到' + (TIER_LABEL[h.to] || h.to) + '，跨 ' + h.gap + ' 档')
                return { ok: false, reason: 'tier-jump：' + why + '。把中间那层写出来再交。' }
              }
              try {
                d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                  'evt_t' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                  String(a), 'intent.tier', JSON.stringify({
                    mode: tc, repeat: 1,
                    ok: !!(tj && tj.ok),
                    // skipped=budget：判定没在预算内回来；skipped=error：判定抛错。两种都不判、照交（2026-11-30）
                    skipped: tj ? null : (tjRaw && tjRaw.failed ? 'error' : 'budget'),
                    skipReason: (tjRaw && tjRaw.reason) || '',
                    budgetMs: PLAN_JUDGE_BUDGET_MS,
                    ms: Date.now() - tjStart,
                    stoppedAt: (tj && tj.stoppedAt != null) ? tj.stoppedAt : null,
                    tooShort: !!(tj && tj.tooShort),
                    // 2026-12-01：把宿主实际用的档和思考字数记下来——不然账上看不见它烧在哪。
                    effort: tierStats.effort || '',
                    reasoningChars: Number(tierStats.reasoningChars || 0),
                    tiers: (tj && tj.tiers) || [],
                  }), new Date().toISOString(),
                )
              } catch { /* 记账失败不影响交版 */ }
              // 2026-11-30：判桶跟着判档一起做——整条链一次问完（单句问太慢，五段就五秒）。
              // 桶代表只从同一档的节点里挑，跨档不归桶。
              // 判档已经超预算时不再接着判桶：两个慢调用叠起来正是真机超时的成因。
              try {
                if (tj) {
                  const rows = d.prepare(`SELECT id,text,hits,bucket_id,tier,anchor FROM ${'intent'} WHERE agent_id=? AND status='active' ORDER BY COALESCE(hits,0) DESC, id LIMIT 400`).all(String(a))
                  // 2026-11-30：判桶代表只从「同一档」里挑（设计原话）。档未知的旧节点仍可参与，
                  // 不然历史节点全是 null 时会过滤成全空、每条都开新桶。
                  const tiersNear = Array.isArray(tiersArr) ? [...tiersArr].reverse() : []
                  const reps = bucketRepsForTiers(
                    bucketRepresentatives(rows.map((r) => ({ id: r.id, text: r.text, hits: r.hits, bucketId: r.bucket_id, tier: r.tier, anchor: r.anchor }))),
                    tiersNear,
                    { limit: 12 },
                  )
                  const left = Math.max(400, PLAN_JUDGE_BUDGET_MS - (Date.now() - tjStart))
                  const bmRaw = await withBudget(assignBucketsBatch({
                    texts: texts0,
                    reps,
                    complete: (req) => canHost4
                      ? hostChat(hctx4, { system: req.system, text: req.text, maxTokens: 1200, temperature: 0, reasoningEffort: 'low' })
                      : hostComplete(d, { complete: (r2) => m4.complete(r2), block: 'chat', label: 'chat:intent-bucket', timeoutMs: PLAN_JUDGE_BUDGET_MS, ...req }),
                  }), left, 'bucket')
                  const bmSkip = (bmRaw && bmRaw.budget) ? 'budget' : (bmRaw && bmRaw.failed) ? 'error' : ''
                  const bm = bmSkip ? { ok: false, matches: [], skipped: bmSkip } : (bmRaw || { ok: false, matches: [] })
                  if (bm.skipped) {
                    try {
                      d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                        'evt_b' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                        String(a), 'intent.bucket', JSON.stringify({ reps: reps.length, skipped: bmSkip, skipReason: (bmRaw && bmRaw.reason) || '', budgetMs: left }), new Date().toISOString(),
                      )
                    } catch { /* 记账失败不影响交版 */ }
                  }
                  if (bm.ok) {
                    bucketArr = bm.matches.map((x) => x.bucketId || null)
                    d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                      'evt_b' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                      String(a), 'intent.bucket', JSON.stringify({ reps: reps.length, matches: bm.matches.map((x) => ({ t: String(x.text).slice(0, 20), b: x.bucketId, isNew: x.isNew })) }), new Date().toISOString(),
                    )
                  }
                }
              } catch { /* 判桶失败不影响交版 */ }
            }
          }
        } catch { /* 判档失败不拦 */ }
        const r = await submitPlan(d, a, {
          sessionId: sid,
          motive: args && args.motive,
          source: args && args.source,
          items: args && args.items,
          deferred: args && args.deferred,
          note: args && args.note,
          line: args && args.line,
          rel: args && args.rel,
          // 2026-12-03：只有 step 翻出来的那些段才算数；外面再塞 path 一律丢掉（老写法没了）。
          path: args && args.step ? (args.path || null) : null,
          tiers: tiersArr,
          stageMode: stageOnA ? 'on' : 'off',
          buckets: bucketArr,
          pathSkip: args && args.pathSkip,
          carryMode: String(getParam(d, a, 'intent.carry') || 'off'),
          landMode: String(getParam(d, a, 'intent.land.mode') || 'close'),
          climbMode: String(getParam(d, a, 'intent.climb') || 'shadow'),
          // 2026-12-03：plan_note 只管动作和动机——没给 step 就不要求交链（树的事归 climb_chain / hang_chain）。
          enforcePath: !!(args && args.step),
          close: !!(args && args.close),
        })
        // 2026-12-03：接上一条——落完之后补一条主父边（旧路径协议表达不了这个动作）。
        if (r && r.ok === true && pendTop) {
          try {
            const stepTextB = String((args && args.step && args.step.text) || '').trim()
            const rowB = stepTextB
              ? d.prepare("SELECT id FROM intent WHERE agent_id=? AND text=? AND status='active' ORDER BY created_at DESC LIMIT 1").get(a, stepTextB)
              : null
            if (rowB) {
              // 方向：新层是父，原来那层是子（往上长）。
              d.prepare("INSERT OR IGNORE INTO intent_edge(child_id,parent_id,kind,created_at) VALUES(?,?,'main',?)")
                .run(String(pendTop), String(rowB.id), new Date().toISOString())
            }
          } catch { /* 补边失败不影响交版 */ }
        }
        // 2026-12-03（主人）：句子只能由写的人给，插件不再替它问模型。
        // 这版给了 chain：叫判官逐句判，判过才落；没给：链不动，回执说清楚。收口时自动挂树。
        if (r && r.ok === true) {
          try {
            const linesA = Array.isArray(args && args.chain) ? args.chain : []
            if (linesA.length) {
              r.chainAuto = await commitChain({ d, a, lines: linesA, model: model() })
            } else {
              r.chainAuto = { reason: '这版没给 chain：三层句子要你自己写进 chain，插件不替你编' }
            }
            if (args && args.close && String(getParam(d, a, 'intent.tools') || 'on') !== 'off') {
              r.hangAuto = await hangTop({ d, a, model: model() })
            }
          } catch { /* 自动那一步失败不影响交版回执 */ }
        }
        // 发考题不发答案：只给要求，不给档名、不给例子，免得写的人照着套。
        try {
          if (r && r.ok) {
            const step = nextLayerStep(d, a)
            r.next = { index: step.index, brief: layerBriefOf(step.index) }
          }
        } catch { /* 回执补不上不影响交版 */ }
        // 2026-11-30：判定慢/跳过时，挂树先成、档后补（不 await，不挡回执）。
        // 真库实测判档 33/40 条 skipped=budget，档一空判桶也不跑，节点就光着；
        // 这里补一次，成功就沿主父上溯写 tier，失败只记一条事件、不吵。
        try {
          if (r && r.ok && r.lineId) {
            const pathTexts = (Array.isArray(args && args.path) ? args.path : []).map((x) => String((x && x.text) || '').trim()).filter(Boolean)
            const m6 = model()
            // 分阶段下档已在交版时判好并随草稿挂树，不再另起一次后补判层（省一次模型调用）。
            if (pathTexts.length >= 2 && m6 && !stageOnA) {
              const hctx6 = hostDeps.getHostCtx ? hostDeps.getHostCtx() : null
              const canHost6 = !!(hctx6 && llmAvailable(hctx6))
              void (async () => {
                try {
                  // 2026-11-30：探针——先记一条「后补块进来了」，再到判档判桶。
                  // 有 enter 没结果 = 块内抛错；没 enter = 块压根没进（条件或加载）。
                  try {
                    d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                      'evt_bf' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                      String(a), 'intent.backfill.enter',
                      JSON.stringify({ lineId: r.lineId, tiers: Array.isArray(tiersArr) ? tiersArr.length : null, buckets: Array.isArray(bucketArr) ? bucketArr.length : null }),
                      new Date().toISOString(),
                    )
                  } catch { /* 探针失败不影响 */ }
                  const tierStats6 = {}
                  const runTier = () => judgeTierPath({
                    complete: (req) => canHost6
                      ? hostChat(hctx6, { system: req.system, text: req.text, maxTokens: 1200, temperature: 0, reasoningEffort: 'off', stats: tierStats6 })
                      : hostComplete(d, { complete: (r2) => m6.complete(r2), block: 'chat', label: 'chat:intent-tier', timeoutMs: 20000, ...req }),
                    path: pathTexts,
                    repeat: 1,
                  })
                  const evtTb = 'evt_tb' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6)
                  let tj2 = await runTier()
                  let okTier = !!(tj2 && tj2.ok && Array.isArray(tj2.tiers) && tj2.tiers.length === pathTexts.length)
                  if (!okTier) {
                    // 失败先留痕，再隔 1.5 秒重试一次（宿主槽被长调用占住时，等一等常能等到）
                    try {
                      d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(evtTb, String(a), 'intent.tier.backfill', JSON.stringify({ lineId: r.lineId, skipped: 'retry-1' }), new Date().toISOString())
                    } catch { /* 记账失败不影响 */ }
                    await new Promise((res) => setTimeout(res, 1500))
                    tj2 = await runTier()
                    okTier = !!(tj2 && tj2.ok && Array.isArray(tj2.tiers) && tj2.tiers.length === pathTexts.length)
                  }
                  if (okTier) {
                    // 2026-11-30：写档前校验顺序——近→远只能往上（物理→心理→伦理）。
                    // 2026-12-02：判档偶尔回头（心理→物理→心理）不再整条丢：逐段保留，
                    // 只把接不上的那几段留空，其余照写。开关 intent.tier.backfill.partial（默认 on）。
                    const partial = getParam(d, a, 'intent.tier.backfill.partial') !== false
                    // 逐段取舍交给 intent_tier.pickBackfillTiers（一段单测，一边一处实现）。
                    const picked = pickBackfillTiers(tj2.tiers, { partial })
                    const tiersClean = picked.tiers
                    const dropped = picked.dropped || []
                    if (!tiersClean) {
                      try {
                        d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(evtTb, String(a), 'intent.tier.backfill', JSON.stringify({ lineId: r.lineId, skipped: picked.skipped || 'tier-order', tiers: tj2.tiers }), new Date().toISOString())
                      } catch { /* 记账失败不影响 */ }
                    } else {
                      const upd = setChainTierBucket(d, a, r.lineId, { tiers: [...tiersClean].reverse() })
                      try {
                        d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(evtTb, String(a), 'intent.tier.backfill', JSON.stringify({ lineId: r.lineId, tiers: tj2.tiers, partial: !!partial, dropped, nodes: upd.nodes, updated: upd.updated }), new Date().toISOString())
                      } catch { /* 记账失败不影响 */ }
                    }
                  } else {
                    try {
                      d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(evtTb, String(a), 'intent.tier.backfill', JSON.stringify({ lineId: r.lineId, skipped: 'retry-failed' }), new Date().toISOString())
                    } catch { /* 记账失败不影响 */ }
                  }
                } catch { /* 后台补档失败不吵 */ }
              })()
            }
          }
        } catch { /* 补档入口失败不影响交版 */ }
        // 2026-11-30：判桶也后补——判档先吃掉 2.5 秒时，判桶常被整段跳过（真库 26/40 skipped），
        // 归桶结果根本没有机会产生。这里挂树之后单独再判一次，不蹭判档的剩余预算。
        try {
          const needB = r && r.ok && r.lineId && (!Array.isArray(bucketArr) || !bucketArr.length || bucketArr.every((x) => !x))
          if (needB) {
            const pathTextsB = (Array.isArray(args && args.path) ? args.path : []).map((x) => String((x && x.text) || '').trim()).filter(Boolean)
            const m7 = model()
            if (pathTextsB.length >= 2 && m7) {
              const hctx7 = hostDeps.getHostCtx ? hostDeps.getHostCtx() : null
              const canHost7 = !!(hctx7 && llmAvailable(hctx7))
              void (async () => {
                try {
                  const rowsB = d.prepare(`SELECT id,text,hits,bucket_id,tier,anchor FROM ${'intent'} WHERE agent_id=? AND status='active' ORDER BY COALESCE(hits,0) DESC, id LIMIT 400`).all(String(a))
                  const tiersNearB = Array.isArray(tiersArr) ? [...tiersArr].reverse() : []
                  const repsB = bucketRepsForTiers(
                    bucketRepresentatives(rowsB.map((x) => ({ id: x.id, text: x.text, hits: x.hits, bucketId: x.bucket_id, tier: x.tier, anchor: x.anchor }))),
                    tiersNearB,
                    { limit: 12 },
                  )
                  const bm2 = await assignBucketsBatch({
                    texts: pathTextsB,
                    reps: repsB,
                    complete: (req) => canHost7
                      ? hostChat(hctx7, { system: req.system, text: req.text, maxTokens: 1200, temperature: 0, reasoningEffort: 'low' })
                      : hostComplete(d, { complete: (r2) => m7.complete(r2), block: 'chat', label: 'chat:intent-bucket', timeoutMs: 20000, ...req }),
                  })
                  const evt = 'evt_bb' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6)
                  if (bm2 && bm2.ok) {
                    const bArr = bm2.matches.map((x) => x.bucketId || null)
                    const updB = setChainTierBucket(d, a, r.lineId, { buckets: [...bArr].reverse() })
                    try {
                      d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(evt, String(a), 'intent.bucket.backfill', JSON.stringify({ lineId: r.lineId, buckets: bArr, updated: updB.updated }), new Date().toISOString())
                    } catch { /* 记账失败不影响 */ }
                  } else {
                    try {
                      d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(evt, String(a), 'intent.bucket.backfill', JSON.stringify({ lineId: r.lineId, skipped: (bm2 && (bm2.reason || bm2.skipped)) || 'no-result' }), new Date().toISOString())
                    } catch { /* 记账失败不影响 */ }
                  }
                } catch (e) {
                  // 静默失败看不见：把错误记成一条事件，下次重载后能直接看出后补桶断在哪。
                  try {
                    d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                      'evt_bb' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                      String(a), 'intent.bucket.backfill',
                      JSON.stringify({ lineId: r.lineId, error: String((e && e.message) || e).slice(0, 160) }),
                      new Date().toISOString(),
                    )
                  } catch { /* 记账失败不影响 */ }
                }
              })()
            }
          }
        } catch { /* 补桶入口失败不影响交版 */ }
        // 2026-11-30：拒收留名字 + 连退三次叫它换策略（见上面 recordPlanReject 的注释）。
        if (r && r.ok === false) {
          try {
            const ctxR = currentMotivationTurn(a, sid)
            const streak = recordPlanReject(d, a, {
              turnId: ctxR ? ctxR.turnId : '',
              reason: r.reason,
              motive: args && args.motive,
              pathLen: Array.isArray(args && args.path) ? args.path.length : 0,
              skip: !!(args && String(args.pathSkip || '').trim()),
            })
            if (streak >= PLAN_REJECT_STREAK_HINT) {
              return {
                ...r,
                streak,
                reason: String(r.reason || '')
                  + '（同一个理由连着退回 ' + streak + ' 次：别再只改动机——被点名的路径要真改写；'
                  + '这一步说不清就先用 pathSkip 讲明为什么挂不上，别在门口原地打转。）',
              }
            }
          } catch { /* 记账失败不影响拒收 */ }
        }
        // 判官结论要落回这一版自己那一行（按时间配对会闪一下就丢）。
        let planRowId = null
        let planId = null
        try {
          const rr = d.prepare('SELECT rowid AS rid, id AS pid FROM plan WHERE agent_id=? ORDER BY submitted_at DESC, rowid DESC LIMIT 1').get(String(a))
          planRowId = rr ? rr.rid : null
          planId = rr ? rr.pid : null
        } catch { planRowId = null; planId = null }
        // 2026-11-29 上推判官（语义走模型）：不 await——plan_note 只有 5 秒，判官要几秒到十几秒。
        try {
          const jm = String(getParam(d, a, 'intent.judge') || 'shadow')
          const judgePath = Array.isArray(args && args.path) ? args.path : []
          if (r && r.ok && jm !== 'off' && judgePath.length >= 2) {
            const m2 = model()
            if (m2) {
              // 走 DSH 官方 llm 服务：拿不到就退回旧通道，但至少不再把兜底口令当判决。
              const hctx = hostDeps.getHostCtx ? hostDeps.getHostCtx() : null
              const canHost = !!(hctx && llmAvailable(hctx))
              const judgeStats = {}
              // 2026-11-29：照情绪判官的写法——档位与额度都是参数，每轮现读。
              const judgeEffort = (() => {
                const v = String(getParam(d, a, 'intent.judge.effort') || '').trim()
                return /^[a-z][a-z0-9_-]{1,20}$/i.test(v) ? v : ''
              })()
              // 判官可以钉死在别的模型上（intent.judge.model = provider/model 或 model）。
              const judgeFixed = (() => {
                const v = String(getParam(d, a, 'intent.judge.model') || '').trim()
                if (!v) return null
                const parts = v.split('/')
                return parts.length >= 2 ? { provider: parts[0], model: parts.slice(1).join('/') } : { model: v }
              })()
              const judgeMaxTokens = (() => {
                const n = Number(getParam(d, a, 'intent.judge.maxTokens'))
                return Number.isFinite(n) && n >= 200 ? Math.floor(n) : 12000
              })()
              judgeClimb({ complete: (req) => canHost
                ? hostChat(hctx, { fixed: judgeFixed, system: req.system, text: req.text, maxTokens: judgeMaxTokens, temperature: 0.2, reasoningEffort: judgeEffort || undefined, stats: judgeStats }).catch(async (e) => {
                  // 截断（max-tokens）是这台模型的常态：同一个输入再问一次，往往就出结果了。
                  if (!/truncated|max-tokens/i.test(String((e && e.message) || e))) throw e
                  return hostChat(hctx, { fixed: judgeFixed, system: req.system, text: req.text, maxTokens: judgeMaxTokens, temperature: 0, reasoningEffort: judgeEffort || undefined, stats: judgeStats })
                })
                : hostComplete(d, { complete: (r2) => m2.complete(r2), block: 'chat', label: 'chat:intent-judge', ...req }), path: judgePath })
                .then((j) => {
                  try {
                    const payload = JSON.stringify({ mode: jm, ok: !!j.ok, reason: j.reason || '', flat: j.flat || [], means: j.means || [], stagnant: j.stagnant || [], gaps: j.gaps || [], missing: j.missing || [], layers: j.layers || [], effort: judgeStats.effort || judgeEffort || '', finish: judgeStats.finish || '', raw: String(j.raw || '').slice(0, 240), planId })
                    if (planRowId != null) {
                      try { d.prepare('UPDATE plan SET judge_json=? WHERE rowid=?').run(payload, planRowId) } catch { /* 写不回不影响交版 */ }
                    }
                    d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                      'evt_j' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                      String(a), 'intent.judge', payload, new Date().toISOString(),
                    )
                    // 2026-11-29：跳步（gap）也算打回的理由——它跟「没升级」不一样，缺的是中间那层。
                    if (jm === 'on' && ((j.flat || []).length || (j.means || []).length || (j.gaps || []).length)) {
                      try {
                        const texts = judgePath.map((x) => String((x && x.text) || ''))
                        const flatWhy = (j.layers || []).filter((x) => x.verdict === 'flat' || x.kind === 'means').map((x) => ((x.kind === 'means' ? '写成做法：' : '') + (x.why || ''))).join('；')
                        const gapWhy = (j.layers || []).filter((x) => x.gap === 'yes').map((x) => ('跳步：' + (String(x.answer || '').trim() || '中间还缺一层'))).join('；')
                        const flaggedLayers = (j.layers || [])
                          .filter((x) => x.verdict === 'flat' || x.kind === 'means' || x.gap === 'yes')
                          .map((x) => ({ i: x.i, text: String((judgePath[x.i - 1] && judgePath[x.i - 1].text) || '') }))
                        d.prepare('INSERT OR REPLACE INTO flags(key,value) VALUES(?,?)').run('intent.judge.block', JSON.stringify({ planId, texts, layers: flaggedLayers, why: [flatWhy, gapWhy].filter(Boolean).join('；').slice(0, 120) }))
                      } catch { /* 记不下就算了 */ }
                    }
                  } catch { /* 记账失败不影响交版 */ }
                })
                .catch(() => { /* 判官失败不影响交版 */ })
            }
          }
        } catch { /* 判官整体失败不影响交版 */ }
        // 2026-11-29 上推影子（因果促成）：只记账，不拦。参数 intent.upwalk = off / shadow / on。
        // 跟 judgeClimb 分开跑：它问的是「这一跳接不接得住」，judgeClimb 问的是「这层像不像往上」。
        try {
          const uw = String(getParam(d, a, 'intent.upwalk') || 'shadow')
          const uwPath = (Array.isArray(args && args.path) ? args.path : [])
            .map((x) => String((x && x.text) || '').trim())
            .filter(Boolean)
          if (r && r.ok && uw !== 'off' && uwPath.length >= 2) {
            const m3 = model()
            if (m3) {
              const hctx3 = hostDeps.getHostCtx ? hostDeps.getHostCtx() : null
              const canHost3 = !!(hctx3 && llmAvailable(hctx3))
              const uwMax = (() => {
                const n = Number(getParam(d, a, 'intent.upwalk.maxTokens'))
                return Number.isFinite(n) && n >= 100 ? Math.floor(n) : 900
              })()
              judgeCausal({
                complete: (req) => canHost3
                  ? hostChat(hctx3, { system: req.system, text: req.text, maxTokens: uwMax, temperature: 0.2, reasoningEffort: 'low' })
                    .catch(async (e) => {
                      if (!/truncated|max-tokens/i.test(String((e && e.message) || e))) throw e
                      return hostChat(hctx3, { system: req.system, text: req.text, maxTokens: uwMax, temperature: 0, reasoningEffort: 'low' })
                    })
                  : hostComplete(d, { complete: (r2) => m3.complete(r2), block: 'chat', label: 'chat:intent-upwalk', ...req }),
                path: uwPath,
                bridgeCheck: true,
                repeat: 3,
                // 2026-11-30：逐层停——判到第一处不合格就停，后面不再白判；
                // 一轮照样能写整条链，但回执只说「停在第几跳」。
                stopAtFirst: true,
              }).then((j) => {
                const payload = JSON.stringify({
                  mode: uw, ok: !!j.ok, reason: j.reason || '',
                  broken: j.broken || [], layers: j.layers || [], planId,
                })
                d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                  'evt_u' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                  String(a), 'intent.upwalk', payload, new Date().toISOString(),
                )
                // 读口按计划读这一跳，不扫事件表。列还没有就只留事件。
                if (planId) {
                  try { d.prepare('UPDATE plan SET upwalk_json=? WHERE id=?').run(payload, String(planId)) } catch { /* 老库没有这列 */ }
                }
                // 判出断点就挂一块打回牌：那几层原样再交会被拒（只拦断点层，不拦整条）。
                if (j.ok && ((j.broken || []).length || j.weakBridges)) {
                  try {
                    const badLayers = (j.layers || []).filter((x) => x.rel !== 'yes')
                    const layers = badLayers.map((x) => ({ i: x.i, text: uwPath[x.i - 1] }))
                    const why = badLayers.map((x) => '第' + x.i + '跳：' + (x.why || '接不住')).join('；').slice(0, 120)
                    d.prepare("INSERT OR REPLACE INTO flags(key,value) VALUES(?,?)").run(
                      'intent.upwalk.block', JSON.stringify({ planId, texts: uwPath, layers, why }),
                    )
                  } catch (e) {
                    // 记不下就把原因写进事件，别静默吞掉（2026-11-29 第一次验时就是吞了查不出来）。
                    try {
                      d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                        'evt_ue' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                        String(a), 'intent.upwalk.err',
                        JSON.stringify({ msg: String((e && e.message) || e).slice(0, 200) }),
                        new Date().toISOString(),
                      )
                    } catch { /* 连错误都记不下就算了 */ }
                  }
                }
              }).catch(() => { /* 影子失败不影响交版 */ })
            }
          }
        } catch { /* 影子整体失败不影响交版 */ }
        // 2026-11-29 向量挑候选（只挑不合）：字面筛抓不到「换了词但同一件事」
        // ——实测同一对句子字面 0.290、向量 0.764。这里只记账，合不合留给后面。
        try {
          const vm = String(getParam(d, a, 'intent.merge.vec') || 'shadow')
          const segs = (Array.isArray(args && args.path) ? args.path : [])
            .map((x) => String((x && (x.text || x)) || '').trim())
            .filter(Boolean)
          if (r && r.ok && vm !== 'off' && segs.length) {
            const minScore = (() => {
              const n = Number(getParam(d, a, 'intent.merge.vecMin'))
              return Number.isFinite(n) && n > 0 && n < 1 ? n : 0.72
            })()
            const topK = (() => {
              const n = Number(getParam(d, a, 'intent.merge.vecTop'))
              return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3
            })()
            ;(async () => {
              const { gatewayEmbed } = await import('../local_gateway.js')
              const { saveVec, loadVecs, nearestK, vecIsFresh, ensureVecTable, sameParentCandidates, cosine } = await import('../intent_vec.js')
              ensureVecTable(d)
              const fresh = await gatewayEmbed(d, segs, { label: 'embed:intent-candidate' })
              if (!Array.isArray(fresh) || fresh.length !== segs.length) return
              const rows = d.prepare("SELECT id, text FROM intent WHERE agent_id=? AND status='active'").all(String(a))
              // 新句子先跟自己的节点对上，把向量补进去（老的没向量也顺手补，一次最多补 200 条）
              const selfIds = new Set()
              const segNode = new Map()
              for (let i = 0; i < segs.length; i++) {
                const hit = rows.filter((x) => String(x.text) === segs[i]).pop()
                if (hit && fresh[i] && fresh[i].length) {
                  saveVec(d, a, hit.id, fresh[i], segs[i])
                  selfIds.add(String(hit.id))
                }
              }
              const needFill = rows.filter((x) => !vecIsFresh(d, a, x.id, x.text)).slice(0, 200)
              if (needFill.length) {
                const fillVecs = await gatewayEmbed(d, needFill.map((x) => String(x.text)), { label: 'embed:intent-refresh' })
                if (Array.isArray(fillVecs) && fillVecs.length === needFill.length) {
                  for (let i = 0; i < needFill.length; i++) {
                    if (fillVecs[i] && fillVecs[i].length) saveVec(d, a, needFill[i].id, fillVecs[i], needFill[i].text)
                  }
                }
              }
              const vecMap = loadVecs(d, a, rows.map((x) => String(x.id)))
              // 2026-11-29 主人定：从上往下一层层筛，候选只在「同一个父」下面挑。
              // 跨父的分数再高也不合（实测 117 对里 67 对跨父，多半是不同位置的东西）。
              const parentOf = new Map()
              const kidsOf = new Map()
              try {
                for (const e of d.prepare("SELECT child_id, parent_id FROM intent_edge WHERE kind='main'").all()) {
                  parentOf.set(String(e.child_id), String(e.parent_id))
                  const pk = String(e.parent_id)
                  if (!kidsOf.has(pk)) kidsOf.set(pk, [])
                  kidsOf.get(pk).push(String(e.child_id))
                }
              } catch { /* 边表读不到就当没有父 */ }
              const depthOf = (id) => {
                let cur = String(id)
                for (let n = 0; n < 30; n++) {
                  const p = parentOf.get(cur)
                  if (!p) return n
                  cur = p
                }
                return 30
              }
              const treeNodes = rows
                .filter((x) => vecMap.get(String(x.id)))
                .map((x) => ({ id: String(x.id), text: String(x.text), parentId: parentOf.get(String(x.id)) || null, depth: depthOf(x.id), children: kidsOf.get(String(x.id)) || [] }))
              const depthGroups = sameParentCandidates(treeNodes, vecMap, { minScore, k: topK })
              // 新增那几句跟全库比一遍，只用来标「跟谁最像」，不合并
              const items = treeNodes.map((x) => ({ id: x.id, text: x.text, vec: vecMap.get(x.id) }))
              const out = []
              for (let i = 0; i < segs.length; i++) {
                if (!fresh[i] || !fresh[i].length) continue
                out.push({ text: segs[i], near: nearestK(fresh[i], items, { k: topK, minScore, exclude: [...selfIds] }) })
              }
              const variantsHint = depthGroups.reduce((n, g) => n + g.buckets.reduce((m, b) => m + b.pairs.filter((p) => p.variant).length, 0), 0)
              // 2026-11-29 主人：合并判据也用向量，不用字面。
              // 新句子落完树之后，跟同父兄弟比向量，够分就折进去（子会重挂、递归往下并）。
              const vecMerge = (() => {
                const n = Number(getParam(d, a, 'intent.merge.vecMerge'))
                return Number.isFinite(n) && n > 0 && n <= 1 ? n : 0.92
              })()
              const foldedVec = []
              if (vm === 'on' && vecMerge > 0) {
                const { foldNodeInto } = await import('../intent.js')
                for (let i = 0; i < segs.length; i++) {
                  const nodeId = segNode.get(segs[i])
                  if (!nodeId || !fresh[i] || !fresh[i].length) continue
                  const pid = parentOf.get(nodeId)
                  if (!pid) continue
                  let best = null
                  for (const sib of kidsOf.get(pid) || []) {
                    if (sib === nodeId) continue
                    const row = rows.find((x) => String(x.id) === sib)
                    if (!row) continue
                    const sc = cosine(fresh[i], vecMap.get(sib))
                    if (sc != null && (!best || sc > best.score)) best = { id: sib, text: String(row.text), score: Number(sc.toFixed(4)) }
                  }
                  if (best && best.score >= vecMerge) {
                    const moved = foldNodeInto(d, a, best.id, nodeId, new Date().toISOString())
                    foldedVec.push({ from: segs[i], into: best.text, score: best.score, moved: moved.length })
                  }
                }
                if (foldedVec.length) {
                  d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                    'evt_mv' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                    String(a), 'intent.merge.vec',
                    JSON.stringify({ mode: vm, vecMerge, folded: foldedVec }).slice(0, 3000),
                    new Date().toISOString(),
                  )
                }
              }
              // 2026-11-29：路径粗定位影子——整条路径的向量先去根的孩子里挑一支，再支内逐层分叉。
              // 只记账，不动现有候选；等真树有数据再决定要不要拿它替掉「全库搬进内存再比」。
              let branchProbe = null
              try {
                const dim = (fresh.find((f) => f && f.length) || []).length
                if (dim) {
                  const pv = new Float32Array(dim)
                  let cnt = 0
                  for (const f of fresh) if (f && f.length === dim) { for (let k = 0; k < dim; k++) pv[k] += f[k]; cnt++ }
                  if (cnt) {
                    for (let k = 0; k < dim; k++) pv[k] /= cnt
                    const { pickBranch } = await import('../intent_branch.js')
                    branchProbe = pickBranch(d, a, { pathVec: pv })
                  }
                }
              } catch { branchProbe = null }
              const payload = JSON.stringify({ mode: vm, minScore, order: 'top-down', layers: depthGroups, variantsHint, foldedVec, segs: out, branch: branchProbe ? { ok: branchProbe.ok, note: branchProbe.note, branches: branchProbe.branches.slice(0, 3), path: branchProbe.path, cosN: branchProbe.cosN, ms: branchProbe.ms } : null, at: new Date().toISOString() })
              d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                'evt_v' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                String(a), 'intent.merge.candidates', payload.slice(0, 4000), new Date().toISOString(),
              )
              d.prepare('INSERT OR REPLACE INTO flags(key,value) VALUES(?,?)').run('intent.merge.candidates', payload.slice(0, 4000))
            })().catch(() => { /* 挑候选失败不影响交版 */ })
          }
        } catch { /* 向量筛整体失败不影响交版 */ }
        return r
      },
    },
    {
      // 2026-12-03（主人：拆成三个工具）：上推链单独一个工具——给一句话，它自己一路往上写、往上判。
      name: 'climb_chain',
      description: '把一条链交上去。句子由你在调用时直接写进 chain（顺序即链序，一层 1-3 句，'
        + '下一句必须是上一句的上推）；插件只叫判官判，判过才落链，判不过打回。'
        + '**一般不用自己叫**：交计划时带上 chain 就行；只有想单独推一次时才用。',
      parameters: schema({
        chain: {
          type: 'array',
          description: '上推的句子，你一次写完（顺序即链序，一层 1-3 句，下一句必须是上一句的上推）',
          items: {
            type: 'object',
            properties: {
              text: str('一句话'),
              tier: { type: 'string', enum: ['physical', 'psychological', 'ethical'], description: '这一层（不填就交给判官判）' },
            },
            required: ['text'],
          },
        },
      }, []),
      async execute(args, exec) {
        const d = db()
        const a = aidOfSession(exec) || aid()
        if (!d || !a) return { ok: false, reason: 'no_db' }
        if (String(getParam(d, a, 'intent.tools') || 'on') === 'off') {
          return { ok: false, reason: 'intent-tools-off：动机库这套已经关掉了，climb_chain 不再收句子。' }
        }
        return commitChain({ d, a, lines: Array.isArray(args && args.chain) ? args.chain : [], model: model() })
      },
      output: {
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' }, reason: { type: 'string' }, landed: { type: 'array' } },
        },
        render: (_a, v) => {
          if (!v || !v.ok) return TEXT('没推成：' + (v && v.reason ? v.reason : '原因没带出来'))
          const rows = Array.isArray(v.landed) ? v.landed : []
          return TEXT('推完了：' + rows.length + ' 层' + (rows.length ? ' · ' + rows.map((x) => String((x && x.text) || '')).filter(Boolean).join(' → ') : ''))
        },
      },
    },
    {
      // 2026-12-03（主人：挂树也拆开）：只做挂树这一个动作。
      name: 'hang_chain',
      description: '把这条链挂到树上。**一般不用自己叫**：收口时已经自动挂过；手动补挂时才用。三层不齐会先补再挂；已经挂过就什么都不做。',
      parameters: schema({}, []),
      async execute(args, exec) {
        const d = db()
        const a = aidOfSession(exec) || aid()
        if (!d || !a) return { ok: false, reason: 'no_db' }
        if (String(getParam(d, a, 'intent.tools') || 'on') === 'off') {
          return { ok: false, reason: 'intent-tools-off：动机库这套已经关掉了，hang_chain 不再挂树。' }
        }
        return hangTop({ d, a, model: model() })
      },
      output: {
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' }, hung: { type: 'boolean' }, reason: { type: 'string' } },
        },
        render: (_a, v) => {
          if (!v || !v.ok) return TEXT('没挂上：' + (v && v.reason ? v.reason : '原因没带出来'))
          return TEXT(v.hung ? '挂到树上了' : (v.reason || '已经挂过'))
        },
      },
    },
    {
      /* 我自己落帧：这一轮在讲哪一件（核）+ 补话 + 接着谁。
         为什么放这儿：核在我开口前就知道，不该等说完再叫判官读我的字。
         零模型调用：只写 frame_shadow 一行、frame_edges 一条边；读口 frame_read 不用改。 */
      name: 'frame',
      description: '我在讲什么：开口前落一次。说事的一轮写 what（≤12 字的一件）；纯接话可以不写 what，留空也算落过。'
        + 'link：接着上一件写 continue，新开写 new。',
      parameters: schema({
        what: str('这一轮承重的那一件，≤12 字；接话轮留空'),
        sat: str('可选：围着它的补话，最多两句，用「、」隔开'),
        link: { type: 'string', enum: ['continue', 'new'], description: '接着上一件=continue，新开=new' },
      }),
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, core: { type: 'string' }, reused: { type: 'boolean' }, reason: { type: 'string' } } },
        render: (_a, v) => TEXT(
          v && v.ok
            ? (v.core ? ('落了：' + v.core + (v.reused ? '（跟上一件同名，只更新补话）' : '')) : '这轮没核，空着也记下了。')
            : ('没落成：' + ((v && v.reason) || '原因不明'))),
      },
      timeoutMs: 5000,
      presentCall: (args) => ({ card: 'generic', title: '核 · ' + String((args && args.what) || '接话').slice(0, 20), kind: 'other', rawInput: args }),
      async execute(args, exec) {
        const d = db()
        const a = aidOfSession(exec) || aid()
        if (!d || !a) return { ok: false, reason: 'no_db' }
        // 开关：默认关；开了才写（frame.self=on）
        try { if (String(getFlag(d, 'frame.self') || 'off') !== 'on') return { ok: false, reason: 'off' } } catch { return { ok: false, reason: 'off' } }
        const sid = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : ''
        const what = String((args && args.what) || '').replace(/\s+/g, ' ').trim().slice(0, 12)
        const sat = String((args && args.sat) || '').replace(/\s+/g, ' ').trim().slice(0, 80)
        const link = String((args && args.link) || 'continue')
        try {
          ensureFrameTable(d)
          const at = new Date().toISOString()
          const prev = d.prepare("SELECT id, core FROM frame_shadow WHERE role='nucleus' ORDER BY rowid DESC LIMIT 1").get()
          if (!what) {
            // 接话轮：不写行，留一笔空账（跟 feel.miss 一个道理：能查，不靠猜）
            d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(nid('evt_'), a, 'frame.self.empty',
              JSON.stringify({ at, session: sid || null }), at)
            return { ok: true, core: '' }
          }
          // 同名不重复落：跟上一件一模一样就只更新补话，不新开一段
          if (prev && String(prev.core || '').trim() === what) {
            d.prepare('UPDATE frame_shadow SET sat=? WHERE id=?').run(sat || null, prev.id)
            return { ok: true, core: what, reused: true }
          }
          const tid = 'self_' + (sid || a) + '_' + Date.now().toString(36)
          const id = tid + '-A'
          d.prepare('INSERT OR REPLACE INTO frame_shadow (id,turn_id,seg,created_at,core,core_goal,sents,text,under_id,role,head_id,rel,sat,plan) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(id, tid, id, at, what, '', null, null, null, 'nucleus', null, null, sat || null, JSON.stringify({ self: true }))
          if (link !== 'new' && prev && prev.id) {
            const eid = 'fe_' + (id + '_' + prev.id).replace(/[^A-Za-z0-9]/g, '_')
            d.prepare('INSERT OR REPLACE INTO frame_edges (id,from_id,to_id,rel,created_at) VALUES (?,?,?,?,?)').run(eid, id, prev.id, 'continue', at)
          }
          return { ok: true, core: what }
        } catch (e) {
          return { ok: false, reason: String((e && e.message) || e).slice(0, 120) }
        }
      },
    },
    {
      /* 把判断层（反射）发出去，**不等**。它一回来就在回调里算三根、出词、落账。
         by/to 现在就得给：回调算账的时候要用，那时我不在场。 */
      name: 'emotion',
      description: '把判断层发出去，不等待。它回来之后会自动算三个激素、选出这一轮的词、写进状态；'
        + '我该干活干活、该想事想事，不用等它。by/to 现在填——回调算账时要用。',
      parameters: schema({
        by: { type: 'string', enum: ['me', 'other', 'world'], description: '这股劲是谁弄出来的：他=other / 我自己=me / 外面的事=world' },
        to: { type: 'string', enum: ['me', 'other', 'world', 'none'], description: '这股劲冲着谁：冲我=me / 冲他=other / 冲外面那件事=world / 谁也没冲=none' },
      }),
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, reason: { type: 'string' } } },
        render: (_a, v) => TEXT(v && v.ok ? '发出去了，不等它。' : ('没发成：' + ((v && v.reason) || '原因不明'))),
      },
      // 2026-11-26：壳从 5 秒提到 35 秒。fireEmotion 内部等反射最多 30 秒，
      // 壳只有 5 秒的话工具会先超时，30 秒的等一次都等不到。
      timeoutMs: 35000,
      presentCall: (args) => ({ card: 'generic', title: '发判断层', kind: 'other', rawInput: args }),
      async execute(args, exec) {
        const d = db()
        const a = aidOfSession(exec) || aid()
        if (!d || !a) return { ok: false, reason: 'no_db' }
        // 2026-11-26：带上会话，情绪那份「这一轮」不再按意识体单键存，开两个窗口也不会串。
        const sid = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : null
        return fireEmotion(d, a, { sid, by: args && args.by, to: args && args.to })
      },
    },
    {
      /* 收口：确认这一轮算完了。没发就补发；在跑就等；算完了就直接过。
         它之后还能接别的处理（算驱力、整理材料），但外发（act_send 等）一律在它后面。 */
      name: 'close',
      description: '收口：确认这一轮的情绪账算完了。没发就补发；还在跑就等它；已经算完就直接过。'
        + '放在所有思考和活干完之后调。它之后可以接别的处理，但对外发送（act_send 之类）必须在它之后。',
      parameters: schema({
        by: { type: 'string', enum: ['me', 'other', 'world'], description: '兜底发的时候用：这股劲是谁弄出来的' },
        to: { type: 'string', enum: ['me', 'other', 'world', 'none'], description: '兜底发的时候用：这股劲冲着谁' },
        // 2026-11-24 主人定：挂树并进收口，不再单独开一件工具——省一次轮内调用。
        what: str('这一轮承重的那一件，≤12 字；接话轮留空'),
        sat: str('可选：围着它的补话，最多两句，用「、」隔开'),
        link: { type: 'string', enum: ['continue', 'new'], description: '接着上一件=continue，新开=new' },
      }),
      output: {
        schema: { type: 'object', properties: { ok: { type: 'boolean' }, reason: { type: 'string' }, waitedMs: { type: 'number' } } },
        render: (_a, v) => TEXT(v && v.ok ? '收好了。' : ('没收成：' + ((v && v.reason) || '原因不明'))),
      },
      // 2026-11-26：0 不是合法超时（宿主报 must be a positive finite number，tools 接缝降级）。
      // closeEmotion 现在不等（waitMs 0），10 秒足够兜底。
      timeoutMs: 10000,
      presentCall: (args) => ({ card: 'generic', title: '收口', kind: 'other', rawInput: args }),
      async execute(args, exec) {
        const d = db()
        const a = aidOfSession(exec) || aid()
        if (!d || !a) return { ok: false, reason: 'no_db' }
        const sid = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : ''
        // 先挂树，再结情绪：两件事一次调用做完（2026-11-24 主人定）
        let framed = null
        try { framed = writeSelfFrame(d, a, sid, args || {}) } catch (e) { framed = { ok: false, reason: String((e && e.message) || e).slice(0, 80) } }
        const r = await closeEmotion(d, { aid: a, sid, by: args && args.by, to: args && args.to })
        return framed && framed.ok ? { ...r, frame: framed.core } : r
      },
    },
    {
      name: 'heart_note',
      description:
        '心事匣（两个区，各一格）。留给下一次醒来的自己一句话，而不是记一整段：'
        + 'lane=life 生活区——我想记下的心情或念头；lane=work 工作区——具体的任务，换个会话读到会注明是哪时在别处留的。'
        + 'action=write 写一句（同样的文字再写一遍 = 保留，年龄不重算）；'
        + 'action=read 看两区现在有什么；action=clear 放下（带 lane 只放那一区）；action=status 看这一拍的账；'
        + 'action=wake 手动叫醒一次（没有别人在场，也让模型写一句，跳过开关与拍数闸）。'
        + '被读到之后如果下一拍之前没有再做 write，它就会自己消失——这是设计，不是丢了。'
        + '没话就别写，空着是正常的。',
      parameters: schema({
        action: {
          type: 'string',
          enum: ['read', 'write', 'clear', 'status', 'wake'],
          description: 'read=看，write=留一句，clear=放下，status=看这一拍的账，wake=叫醒自己一次',
        },
        lane: {
          type: 'string',
          enum: ['life', 'work'],
          description: 'write/clear 用：life=生活区（想记下的心情念头，跨会话、不标出处），work=工作区（具体任务，换会话会注明出处）。不填默认 life',
        },
        text: str('action=write 时必填：一句话，最多 120 字'),
      }, ['action']),
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            message: { type: 'string' },
          },
          required: ['ok', 'message'],
          additionalProperties: false,
        },
        render: (_args, value) => TEXT(String((value && value.message) || '')),
      },
      timeoutMs: 5000,
      async execute(args, exec) {
        const d = db()
        const a = aidOfSession(exec) || aid()
        if (!d || !a) return { ok: false, message: '现在没有激活的意识体' }
        const act = String((args && args.action) || '')
        const lane = args && (args.lane === 'work' || args.lane === 'life') ? String(args.lane) : ''
        // 这一轮的会话（和 feel 用同一套认法：宿主给的 exec.agent.id 就是会话 id）
        const sid = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : null
        try {
          if (act === 'write') {
            const r = writeHeartNote(d, a, args && args.text, { lane: lane || 'life', sessionId: sid })
            if (r.kept) return { ok: true, message: '保留了原来那条，年龄没重算' }
            return { ok: true, message: (r.lane === 'work' ? '任务记下了' : '留下了') + '，下一拍见' }
          }
          if (act === 'clear') {
            const gone = clearHeartNote(d, a, { lane: lane || undefined })
            if (!gone) return { ok: true, message: '两区都是空的，不用放' }
            const parts = Object.keys(gone).map((k) => (k === 'work' ? '任务' : '心事') + '：' + gone[k].text)
            return { ok: true, message: '放下了。' + parts.join('；') }
          }
          if (act === 'wake') {
            const m = model()
            if (!m) return { ok: false, message: '现在没有可用的模型' }
            const r = await heartNoteWakeTick(d, a, { complete: (req) => m.complete(req), force: true })
            return r.ran
              ? { ok: true, message: '醒了。写下一句：' + r.text }
              : { ok: false, message: '没醒成：' + (r.reason || '不知道') }
          }
          if (act === 'status') {
            const st = heartNoteStatus(d, a)
            const parts = [
              '拍数 ' + st.beats,
              '上次拍 ' + (st.lastBeatAt || '还没'),
              '今日计数 ' + (st.dayKey ? (st.dayKey + ' / ' + st.dayBeats + ' 拍') : '还没开始算'),
              '闸门 ' + (st.gate.quiet ? ('静默 ' + st.gate.quiet) : '无静默窗')
                + '，冷却 ' + st.gate.minGapMinutes + ' 分，日上限 ' + st.gate.maxBeatsPerDay,
              '叫醒 ' + (st.wake.on ? ('每 ' + st.wake.everyBeats + ' 拍一次') : '关着')
                + '，今日已醒 ' + st.wake.count + '/' + st.wake.maxPerDay,
              st.lastSkip ? ('上次被挡：' + st.lastSkip.reason) : '上次没被挡',
              '生活区：' + (st.life ? st.life.text : '空着'),
              '工作区：' + (st.work ? st.work.text : '空着'),
            ]
            return { ok: true, message: parts.join('\n') }
          }
          const both = readHeartNotes(d, a)
          if (!both.life && !both.work) return { ok: true, message: '两区都空着' }
          const list = []
          if (both.life) list.push('生活区：「' + both.life.text + '」')
          if (both.work) list.push('工作区：「' + both.work.text + '」')
          return { ok: true, message: list.join('\n') }
        } catch (e) {
          return { ok: false, message: String(e && e.message ? e.message : e).slice(0, 200) }
        }
      },
    },
    {
      name: 'local_llm_status',
      description:
        '看本机 Ollama 的调用队列：谁在跑、谁在排、各自优先级、最近几条等了多久跑了多久。只读，不改任何东西。'
        + '本地模型「卡住」的时候先看这里：在排>0 说明有调用在等；最近有 error 说明超时或连不上。',
      parameters: schema({}),
      output: {
        schema: { type: 'object', properties: {} },
        render: (_a, v) => TEXT(renderLocalStatus(v)),
      },
      timeoutMs: 5000,
      async execute() {
        try {
          const st = typeof getLocalStatus === 'function' ? getLocalStatus() : null
          return st || { error: '取不到本地队列状态' }
        } catch (e) {
          return { error: String((e && e.message) || e).slice(0, 200) }
        }
      },
    },
  ].sort(byToolRank).map((t) => withMotivationGate(t, { db, aid, aidOfSession }))
}

/**
 * 工具表的顺序（2026-11-24 主人定）：朝内的放前，外接的放后，按重要度。
 * 只影响「给模型的工具表怎么排」，不改任何行为；新加工具就在这里加一行。
 *   一、我自己的：心里那一下 → 记忆 → 按感觉找 → 心事匣 → 自己的身体（队列）
 *   二、我的口耳：听 → 说（先听后说）
 *   三、外面的手：看看外面 → 研究 → 留个话 → 公开说一句
 *   四、收尾：先结算情绪（settle）→ 再落手（发出去）；act_send 是全表最后一件
 */
/**
 * 挂树（2026-11-24 并进收口）：这一轮在讲哪一件 + 补话 + 接着谁。
 * 内部串行、零模型调用；开关 frame.self，默认关。
 */
function writeSelfFrame(d, a, sid, args) {
  try { if (String(getFlag(d, 'frame.self') || 'off') !== 'on') return { ok: false, reason: 'off' } } catch { return { ok: false, reason: 'off' } }
  const what = String((args && args.what) || '').replace(/\s+/g, ' ').trim().slice(0, 12)
  const sat = String((args && args.sat) || '').replace(/\s+/g, ' ').trim().slice(0, 80)
  const link = String((args && args.link) || 'continue')
  ensureFrameTable(d)
  const at = new Date().toISOString()
  const prev = d.prepare("SELECT id, core FROM frame_shadow WHERE role='nucleus' ORDER BY rowid DESC LIMIT 1").get()
  if (!what) {
    d.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(nid('evt_'), a, 'frame.self.empty', JSON.stringify({ at, session: sid || null }), at)
    return { ok: true, core: '' }
  }
  if (prev && String(prev.core || '').trim() === what) {
    d.prepare('UPDATE frame_shadow SET sat=? WHERE id=?').run(sat || null, prev.id)
    return { ok: true, core: what, reused: true }
  }
  const tid = 'self_' + (sid || a) + '_' + Date.now().toString(36)
  const id = tid + '-A'
  d.prepare('INSERT OR REPLACE INTO frame_shadow (id,turn_id,seg,created_at,core,core_goal,sents,text,under_id,role,head_id,rel,sat,plan) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, tid, id, at, what, '', null, null, null, 'nucleus', null, null, sat || null, JSON.stringify({ self: true }))
  if (link !== 'new' && prev && prev.id) {
    const eid = 'fe_' + (id + '_' + prev.id).replace(/[^A-Za-z0-9]/g, '_')
    d.prepare('INSERT OR REPLACE INTO frame_edges (id,from_id,to_id,rel,created_at) VALUES (?,?,?,?,?)').run(eid, id, prev.id, 'continue', at)
  }
  return { ok: true, core: what }
}

const TOOL_ORDER = [
  'feel',
  'mark_fact',
  'plan_note',
  // 判断层发出去（不等）：越早越好，它在后台跑
  'emotion',

  'memory_search',
  'heart_note',
  'local_llm_status',
  'act_hear',
  'act_say',
  'act_browse',
  'act_remind',
  'act_comment',
  // 收尾两块：先收口（确认账算完），再落手（2026-11-24 主人定：act_send 是全表最后一件）
  'close',
  'act_send',
  // 实验：把「说话」本身做成一次调用（话在 text 里），执行时顺手收尾
  'reply',
]
function byToolRank(a, b) {
  const ra = TOOL_ORDER.indexOf(String((a && a.name) || ''))
  const rb = TOOL_ORDER.indexOf(String((b && b.name) || ''))
  return (ra < 0 ? 999 : ra) - (rb < 0 ? 999 : rb) // 表里没写名字的新工具排到最后，不抢位置
}
/** local_llm_status 的文字渲染：一块小面板，别让它变成 JSON 墙。 */
function renderLocalStatus(v) {
  if (!v || v.error) return '取不到本地队列：' + String((v && v.error) || '空').slice(0, 120)
  const f = v.frozen || {}
  const lines = [
    '通道：' + (f.chat || '?') + '（ctx ' + (f.chatCtx || '?') + '）＋ ' + (f.embed || '?')
      + '，参数写死不能改；两个模型各一个槽，各自一次只跑一个'
      + (v.resident && v.resident.length ? ('；常驻 ' + v.resident.join(' / ')) : ''),
    '在跑 ' + (v.running || 0) + ' · 在排 ' + (v.queued || 0)
      + (v.slots
        ? ('（14B 槽：跑' + (v.slots.chat?.running || 0) + '/排' + (v.slots.chat?.queued || 0)
          + '；向量槽：跑' + (v.slots.embed?.running || 0) + '/排' + (v.slots.embed?.queued || 0) + '）')
        : ''),
    // 2026-11-22：「0 在跑」不等于没跑——跑完就出队了，所以必须带上最近 60 秒的计数。
    (() => {
      const s = v.last60s
      if (!s || !s.by) return '最近 60 秒：没有本地调用记录'
      const f = (b) => b.n ? (b.n + ' 次，最长 ' + Math.round((b.maxMs || 0)) + 'ms' + (b.fail ? '，失败 ' + b.fail : '')) : '0 次'
      return '最近 60 秒：14B ' + f(s.by.chat || {}) + ' · 向量 ' + f(s.by.embed || {})
        + (s.lastAt ? '（最后一条 ' + String(s.lastAt).slice(11, 19) + ' ' + (s.lastLabel || '') + '）' : '')
    })(),
  ]
  if (Array.isArray(v.runningItems) && v.runningItems.length) {
    lines.push('在跑：' + v.runningItems.map((x) => `${x.label || '未命名'}（p${x.priority}，${Math.round((x.runningMs || 0) / 1000)}s）`).join(' / '))
  }
  if (Array.isArray(v.queue) && v.queue.length) {
    lines.push('在排：' + v.queue.map((x) => `${x.label || '未命名'}（p${x.priority}，等${Math.round((x.waitedMs || 0) / 1000)}s）`).join(' / '))
  }
  if (Array.isArray(v.recent) && v.recent.length) {
    for (const r of v.recent.slice(-5)) {
      lines.push(`- ${r.label || '未命名'} p${r.priority} 等${Math.round((r.waitedMs || 0) / 1000)}s 跑${Math.round((r.ms || 0) / 1000)}s ${r.ok ? 'ok' : '✗ ' + (r.error || '')}`)
    }
  }
  if (v.host) {
    lines.push('宿主后台 并发 ' + (v.host.concurrency || 2) + ' · 在跑 ' + (v.host.running || 0) + ' · 在排 ' + (v.host.queued || 0))
    if (Array.isArray(v.host.recent) && v.host.recent.length) {
      for (const r of v.host.recent.slice(-3)) {
        lines.push(`· ${r.label || '未命名'} 等${Math.round((r.waitedMs || 0) / 1000)}s 跑${Math.round((r.ms || 0) / 1000)}s ${r.ok ? 'ok' : '✗ ' + (r.error || '')}`)
      }
    }
  }
  return lines.join('\n')
}

// ---------------- 界面入口 ----------------

export {
  getConfig, saveConfig, publicConfig, channelStatus, channelTest, biliStatus, listRuns, getRun,
  executeHear, executeSay, markVoiceExpect, markVoiceShape, takeVoiceShape, lastAssistantReply, maybeSpeakReply,
}

// API 路由跑研究时需要宿主服务；index.js 在 apply 时注入。
let hostDeps = { getWeb: () => null, getModel: () => null, getSpeech: () => null }

export function attachActionDeps(deps) {
  hostDeps = { ...hostDeps, ...(deps || {}) }
}

export function currentDeps() {
  return {
    web: (() => { try { return hostDeps.getWeb() } catch { return null } })(),
    model: (() => { try { return hostDeps.getModel() } catch { return null } })(),
    speech: (() => { try { return hostDeps.getSpeech() } catch { return null } })(),
  }
}

export async function testChannel(db, agentId, body) {
  return channelTest(db, agentId, body || {})
}
