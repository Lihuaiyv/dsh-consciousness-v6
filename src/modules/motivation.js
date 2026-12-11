/**
 * 动机与计划（plan）：P0 只做"能看见"的那一半。
 *
 * 现在这里只有三样东西：建表、两个写事件的函数。没有任何检查、没有强制、不改行为。
 * 这样后面接上工具和判定时，记账的地方已经在了，比先写逻辑再补观测可靠。
 *
 * 一张表 plan，只追加不改写；每轮可有多版，seq 递增：
 *   motive        这一版为什么值得做（未变写「同前」）
 *   source        动机挂在哪：user / doc / self
 *   items_json    台上待办（最多 3 条）：[{ id, text, done }]
 *   deferred_json 台下延后池（不限条数）：[{ id, text, reason }]
 *   note          这版改了什么、为什么（一句话）
 *   diff_json     代码算的改动明细，不是我填的
 *
 * 两个事件（只记账，给后面判定用）：
 *   plan.submit   交了一版：谁、第几版、几条待办、动机变没变
 *   plan.check    查了一次：查了什么、判定落后没有
 */

// 不引 kernel：db.js 会引本模块，kernel 又经 algo 引回 db，引进 kernel 就成环。
import { touchIntent, touchPath, verifyPath, suggestPathCandidates, landPathCore, hangChain, climbUnlocked } from './intent.js'
const now = () => new Date().toISOString()
// 编号：时间 + 自增序号 + 随机尾。光靠 Date.now()+随机，同一毫秒里两条事件有概率撞号，
// 而 events.id 是主键、写失败又被吞掉，表现成「少记一笔」——P1 验收脚本 5 跑 2 挂就是这么来的。
let _seq = 0
const nid = (prefix) => prefix + Date.now().toString(36) + (_seq++).toString(36) + Math.random().toString(16).slice(2, 6)

const TABLE = 'plan'

/** 建表（幂等）。挂在 openDb 里，和别的模块一样开库就补。 */
export function ensureMotivationSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE}(
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    motive TEXT,
    source TEXT,
    items_json TEXT NOT NULL DEFAULT '[]',
    deferred_json TEXT NOT NULL DEFAULT '[]',
    note TEXT,
    diff_json TEXT,
    step INTEGER NOT NULL DEFAULT 0,
    closed INTEGER NOT NULL DEFAULT 0,
    source_text TEXT,
    conversation_id TEXT,
    submitted_at TEXT NOT NULL
  )`)
  try { db.exec('ALTER TABLE plan ADD COLUMN step INTEGER NOT NULL DEFAULT 0') } catch { /* 已有 */ }
  try { db.exec('ALTER TABLE plan ADD COLUMN closed INTEGER NOT NULL DEFAULT 0') } catch { /* 已有 */ }
  try { db.exec('ALTER TABLE plan ADD COLUMN source_text TEXT') } catch { /* 已有 */ }
  try { db.exec('ALTER TABLE plan ADD COLUMN conversation_id TEXT') } catch { /* 已有 */ }
  // 2026-11-25：动机库 P0——这一版计划接哪条线。放这里而不是只放 intent.js：
  // 测试和旧库都可能只建 plan 表、不经过 openDb 的完整流程，漏了这列提交会直接报错。
  try { db.exec('ALTER TABLE plan ADD COLUMN line_id TEXT') } catch { /* 已有 */ }
  // 2026-11-25：动机库 P1.5——路径认亲的原始路径（页面回显用）。
  try { db.exec('ALTER TABLE plan ADD COLUMN path_json TEXT') } catch { /* 已有 */ }
  // 2026-11-26：第一版不挂路径时留一句「为什么这轮不挂」，让「不写」也要付交代。
  try { db.exec('ALTER TABLE plan ADD COLUMN path_skip TEXT') } catch { /* 已有 */ }
  // 2026-11-27：收口用了第几版的草稿路径。之前收口把草稿抄进 path_json，
  // 页面每张收口卡都像「这版又交了同一句」；现在只记来源，不再冒充本版路径。
  try { db.exec('ALTER TABLE plan ADD COLUMN path_from INTEGER') } catch { /* 已有 */ }
  // 2026-11-27：写版落的那条链（leaf / open / pendingParentId）。
  // 设计要求有这列，之前没建——于是「写版只记、收口挂」里那句「本来要挂谁」一出门就丢了，
  // carry 的承接永远挂不上，树只能一层。
  try { db.exec('ALTER TABLE plan ADD COLUMN chain_json TEXT') } catch { /* 已有 */ }
  // 2026-11-30：读口要看「这一跳核过没有」，不能每轮去扫 events。
  // 上推判完把同一份 JSON 写在这列；老判官的 judge_json 在 db.js 里补。
  try { db.exec('ALTER TABLE plan ADD COLUMN upwalk_json TEXT') } catch { /* 已有 */ }
  try { db.exec('ALTER TABLE plan ADD COLUMN judge_json TEXT') } catch { /* 已有 */ }
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_plan_conv ON plan(agent_id, conversation_id, submitted_at)') } catch { /* 表还没建 */ }
  // 旧计划按 turn_id 回查会话；加个索引，页面不用每次全表扫。
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_chat_turn_id ON chat_turns(turn_id)') } catch { /* 表还没建 */ }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_plan_turn ON ${TABLE}(agent_id, turn_id, seq)`)
}

function writeEvent(db, agentId, type, payload) {
  try {
    db.prepare('INSERT INTO events VALUES(?,?,?,?,?)')
      .run(nid('evt_'), agentId, type, JSON.stringify(payload), now())
  } catch { /* 记账失败不影响主流程 */ }
}

/** 记一版提交。P0 里没人调它；接上工具后由工具在写表后顺手调。 */
export function logSubmit(db, agentId, { turnId = null, seq = 1, motive = '', items = [], deferred = [], motiveChanged = false } = {}) {
  writeEvent(db, agentId, 'plan.submit', {
    turnId,
    seq: Number(seq) || 1,
    items: Array.isArray(items) ? items.length : 0,
    deferred: Array.isArray(deferred) ? deferred.length : 0,
    motiveChanged: !!motiveChanged,
    motiveLen: String(motive || '').length,
    at: now(),
  })
}

/** 记一次检查。P0 里也没人调它；接上判定后每步调用一次。 */
export function logCheck(db, agentId, { turnId = null, step = null, stale = false, reason = '', wouldForce = false, tool = '', wouldReject = false, conversationId = null } = {}) {
  writeEvent(db, agentId, 'plan.check', {
    turnId, step, stale: !!stale, reason: String(reason || '').slice(0, 120),
    // 页面按会话分卡时要用；旧事件没有就回 chat_turns 查。
    conversationId: conversationId ? String(conversationId) : null,
    // P3 影子：这一拍如果开了强制，本该锁哪个工具。只记录，不插手请求。
    wouldForce: !!wouldForce, tool: String(tool || '').slice(0, 40),
    // P4 影子：这一拍本该被拒绝（不让我回话），实际还没开。
    wouldReject: !!wouldReject, at: now(),
  })
}

/**
 * 散场快照：这一轮结束时，计划到底交没交、几条、勾几条、收没收。
 * 页面靠它分清「交过但没勾/没收口」和「根本没交」。
 */
export function logTurnEnd(db, agentId, { turnId = null, hasPlan = false, total = 0, done = 0, closed = false, seq = 0, stage = '' } = {}) {
  const n = Number(total) || 0
  const d = Number(done) || 0
  writeEvent(db, agentId, 'plan.turn_end', {
    turnId,
    hasPlan: !!hasPlan,
    total: n,
    done: d,
    open: Math.max(0, n - d),
    closed: !!closed,
    seq: Number(seq) || 0,
    stage: String(stage || ''),
    at: now(),
  })
}

// 2026-11-25 主人：动机只由我自己写。这以前有个 logLifePlan() 会在纯聊天轮自动补一版
// 「这轮想接住他这一句：…」/「陪他说会儿话」——那是模板，已删；每轮我自己写一条在做什么。

/** 上一轮还挂着没做完的条目（同会话、当前轮之前的最新一版）。 */
export function prevOpenItems(db, agentId, conversationId, turnId) {
  try {
    if (!db || !agentId || !conversationId) return []
    const row = latestPlanForConversation(db, agentId, conversationId, turnId)
    if (!row) return []
    return readList(row.items_json)
      .filter((x) => x && !x.done)
      .map((x) => ({ id: String(x.id), text: String(x.text || '') }))
  } catch { return [] }
}

/** 提示词里的「上轮没做完」段：只标出来，去留由我自己定。 */
export function prevOpenLine(items) {
  if (!items || !items.length) return ''
  const lines = items.slice(0, 3).map((x) => '- ' + x.id + '：' + x.text)
  return '\n\n## 上轮没做完\n' + lines.join('\n')
    + '\n（想接着做就同 id 带进这一版；不做了就放 deferred 写原因，或者这版干脆不带它。）'
}

/** 这一轮有没有真的动过手（不含 plan_note / feel）；聊天轮兜底用它判断。 */
export function turnHasWork(db, agentId, turnId) {
  return turnWorked(db, agentId, turnId)
}

/** 读这一轮最新一版（后面判定/页面要用）。没有就返回 null。 */
/** 该 agent 最近的一版计划（不看轮次）：拿不到本轮号时的退路。 */
export function latestPlanAny(db, agentId) {
  try {
    return db.prepare(`SELECT * FROM ${TABLE} WHERE agent_id=? ORDER BY submitted_at DESC LIMIT 1`).get(String(agentId)) || null
  } catch { return null }
}

export function latestPlan(db, agentId, turnId) {
  try {
    return db.prepare(`SELECT * FROM ${TABLE} WHERE agent_id=? AND turn_id=? ORDER BY seq DESC LIMIT 1`)
      .get(String(agentId), String(turnId)) || null
  } catch { return null }
}

/** 同一段会话里、当前轮之前的最新一版；跨轮许可证用它当 prev。 */
export function latestPlanForConversation(db, agentId, conversationId, beforeTurnId = null) {
  try {
    const conv = String(conversationId || '')
    if (!conv) return null
    if (beforeTurnId) {
      return db.prepare(`SELECT * FROM ${TABLE} WHERE agent_id=? AND conversation_id=? AND turn_id<>? ORDER BY submitted_at DESC, rowid DESC LIMIT 1`)
        .get(String(agentId), conv, String(beforeTurnId)) || null
    }
    return db.prepare(`SELECT * FROM ${TABLE} WHERE agent_id=? AND conversation_id=? ORDER BY submitted_at DESC, rowid DESC LIMIT 1`)
      .get(String(agentId), conv) || null
  } catch { return null }
}

/** 这一版还算没交：没有行，或动机仍是自动占位「待补」。 */
export function planNeedsMotive(row) {
  if (!row) return true
  return String(row.motive || '').trim() === '待补'
}

/** 只读参数：不引 kernel（会成环），直接读 agent_params。 */
function paramOf(db, agentId, key, fallback) {
  try {
    const row = db.prepare('SELECT value FROM agent_params WHERE agent_id=? AND key=?').get(String(agentId), key)
    if (!row) return fallback
    let v = row.value
    try { v = JSON.parse(String(v)) } catch { /* 原样用 */ }
    return v == null || v === '' ? fallback : v
  } catch { return fallback }
}

// 2026-11-26：emotion 也放进来。收口清单默认就是 ['emotion']，它不在豁免里，
// 等于「先 emotion → plan_note(close) → close」这条路线第一步就调不动。
// close 仍不放：它是「勾完才允许收口」那道规矩，放进来就没规矩了。
// 2026-12-11：mark_fact 是「入料」，不是干活——像 feel 一样随手就能标，不该先交计划。
export const PLAN_EXEMPT = new Set(['plan_note', 'feel', 'emotion', 'mark_fact'])
// 2026-11-26 主人定：收口之后「催已经在跑的子代理」算收尾，不算开新活。
// 只放 send_message——它只能对已经在的子代理说话，开不出新活；
// 拉新子代理走 subagent / subagent_fork，那两个照旧拦着；act_send（对外发消息）是另一件事，也不放。
export const CLOSE_SAFE = new Set(['send_message'])
// 2026-11-25 验收：宿主不同版本/不同插件对同一个工具叫法可能不同（read_file vs read）。
// 名字先归一，再判白名单——否则「名字不认识」会被当成「这件事要动手」。
const TOOL_ALIAS = { read_file: 'read', write_file: 'write', patch_file: 'edit', run_command: 'pwsh', shell: 'pwsh' }
// 少数不改变工作面的元工具：问用户、交付、记待办清单；其余都算“看/搜/改/写/跑”。
const META_TOOLS = new Set(['ask_user_question', 'present', 'todo_write'])
// 2026-11-25：收口（closed）之后只拦动手；这些只读/无副作用工具放行——收尾要确认清单、回看数据，
// 拦读只会把自己关在门外（上午就被自己的闸锁过一回）。
const READ_SAFE = new Set(['read', 'grep', 'glob', 'read_image', 'web_fetch', 'web_search', 'memory_search', 'list_agents', 'job_list', 'job_output', 'job_kill', 'act_browse', 'act_hear', 'todo_write', 'ask_user_question', 'present', 'skill', 'local_llm_status', 'cordis_inspect_list', 'cordis_inspect_query'])
const WRITE_TOOLS = new Set(['edit', 'write', 'pwsh'])

function openIdsOf(row) {
  try {
    const items = readList(row && row.items_json)
    return items.filter((x) => x && !x.done).map((x) => String(x.id))
  } catch { return [] }
}

/** 这一轮（某个 turnId）有没有真的动过手：看 plan.tool 和插件工具账。 */
function turnWorked(db, agentId, turnId) {
  try {
    const rows = db.prepare("SELECT payload FROM events WHERE agent_id=? AND type IN ('plan.tool','tool.used') ORDER BY created_at DESC LIMIT 300").all(String(agentId))
    for (const r of rows) {
      let p = {}
      try { p = JSON.parse(r.payload || '{}') } catch { p = {} }
      if (String(p.turnId || '') !== String(turnId || '')) continue
      const t = String(p.tool || '')
      if (t && !PLAN_EXEMPT.has(t)) return true
    }
  } catch { /* ignore */ }
  return false
}

/**
 * 一处判定，三个地方用：全局守卫、工具自带闸、测试。
 * 门：1 没许可证（没交 / 待补）不许看也不许改；
 *     3 上一轮动过手、还有没了断的编号，这一轮没继承就不许看/改；
 *     4 都勾完了还没收口，不许再动。
 */
export function motivationVerdict(db, agentId, toolName, sessionId = null) {
  // 2026-11-25：名字先归一（read_file→read、write_file→write），再判白名单。
  toolName = TOOL_ALIAS[String(toolName || '')] || toolName
  const name = String(toolName || '')
  if (!name) return { block: false, stage: '', reason: '' }
  if (PLAN_EXEMPT.has(name) || META_TOOLS.has(name)) return { block: false, stage: '', reason: '' }
  const ctx = currentMotivationTurn(agentId, sessionId) || motivationTurnFallback(db, agentId)
  if (!ctx || !ctx.turnId) {
    // 没轮次号：保守版只拦写/改/跑，读放行；有心跳轮/子代理，先别把它彻底卡死。
    if (WRITE_TOOLS.has(name)) {
      return { block: true, stage: 'no-turn', reason: '拿不到这一轮的号：先交计划再动手（no-turn）。' }
    }
    return { block: false, stage: '', reason: '' }
  }
  const row = latestPlan(db, agentId, ctx.turnId)
  const stage = planStage(row)
  const prevConv = ctx.conversationId ? latestPlanForConversation(db, agentId, ctx.conversationId, ctx.turnId) : null
  const prevOpen = prevConv ? openIdsOf(prevConv) : []
  // 门 3：上一轮动过手、还有没勾完的，这一轮没把它们勾掉/延后/接着做，就先别动。
  // 2026-11-25：不看「上一轮动没动手」了——只要上一轮台上还开着，这一轮就得先了断；
  // 否则同一批活会挂在两张卡上（h65 那样：上一轮交了三件未做就结束，下一轮用新编号勾掉，旧卡永远进行中）。
  if (prevOpen.length && prevConv) {
    const cur = new Set([
      ...readList(row && row.items_json).map((x) => String(x.id)),
      ...readList(row && row.deferred_json).map((x) => String(x.id)),
    ])
    if (prevOpen.some((id) => !cur.has(String(id)))) {
      return { block: true, stage: 'carry-over', reason: '上一轮还有没了断的条目（' + prevOpen.slice(0, 3).join('、') + '）：先勾掉、延后，或在台上接着做，再动手。' }
    }
  }
  if (stage === 'missing') {
    // 2026-11-25 验收发现：没交时连 read 也被拦——读没有副作用，不该关在门外。
    if (READ_SAFE.has(name)) return { block: false, stage, reason: '' }
    return { block: true, stage, reason: '还没有许可证：只调 plan_note，一句动机，台上三条左右。' }
  }
  if (stage === 'idle') {
    // 2026-11-25：不办事的空台已自动收口——拦动手，但放读，并指路怎么翻案。
    if (READ_SAFE.has(name)) return { block: false, stage, reason: '' }
    return { block: true, stage, reason: '这轮空台（没上台面）：要动手，先交一版带台面条目的新计划（plan_note）。' }
  }
  if (stage === 'settle') {
    return { block: true, stage, reason: '都勾完了，先交最后一版：plan_note 带 close true。' }
  }
  if (stage === 'closed') {
    if (name === 'close') return { block: false, stage, reason: '' }
    // 2026-11-25：收口之后拦「动手」（写/改/跑/对外发），不拦读。
    if (READ_SAFE.has(name)) return { block: false, stage, reason: '' }
    // 2026-11-26：催已在跑的子代理算收尾（只能说话，开不出新活）。
    if (CLOSE_SAFE.has(name)) return { block: false, stage, reason: '' }
    const pending = pendingChecklist(db, agentId, ctx.turnId)
    if (pending && name === pending) return { block: false, stage, reason: '' }
    return {
      block: true, stage,
      reason: pending
        ? '已收口：先把清单上还没做的「' + pending + '」做完，再动别的。'
        : '已收口：这一轮不再动手了（看代码、查数据可以）。要动手，交一版不带 close、台面换成本轮要做的活的新计划（plan_note），这一轮就重新开起来。',
    }
  }
  if (name === 'close') return { block: true, stage: 'open', reason: '计划还开着：先把台上的条目勾完或延后，再收口。' }
  return { block: false, stage, reason: '' }
}

/**
 * 挂到宿主 tools.guard 的全局闸：write/edit/pwsh 这些外面的手也看得见。
 * 只拦“动手”；read/grep/glob 和 plan_note/feel 放行，不然连看代码都要先交计划。
 * mode：block=真拒 / record=只记账 / remind=只在提示词里提醒。
 */
export function motivationGuard({ getDb, getAid, getAidForSession, isSubagent } = {}) {
  return function motivationGuardFn(execution) {
    try {
      if (typeof isSubagent === 'function' && isSubagent(execution)) return undefined
      const rawName = String((execution && execution.name) || '')
      const name = TOOL_ALIAS[rawName] || rawName
      if (!name) return undefined
      const db = typeof getDb === 'function' ? getDb() : null
      if (!db) return undefined
      const sid = execution.agent && execution.agent.id ? String(execution.agent.id) : ''
      let aid = ''
      try {
        aid = (sid && typeof getAidForSession === 'function' ? String(getAidForSession(sid) || '') : '')
          || (typeof getAid === 'function' ? String(getAid() || '') : '')
      } catch { aid = '' }
      if (!aid) return undefined
      if (String(paramOf(db, aid, 'motivation.on', 'off')) !== 'on') return undefined
      const mode = String(paramOf(db, aid, 'motivation.mode', 'block') || 'block')
      if (mode === 'remind') return undefined
      const ctx = currentMotivationTurn(aid, sid)
      const v = motivationVerdict(db, aid, name, sid)
      const work = !PLAN_EXEMPT.has(name) && !META_TOOLS.has(name)
      if (!v.block) {
        if (work) {
          try { logPlanTool(db, aid, { sessionId: sid, turnId: ctx ? ctx.turnId : null, tool: name }) } catch { /* ignore */ }
        }
        return undefined
      }
      logCheck(db, aid, {
        turnId: ctx ? ctx.turnId : null, step: -1, stale: true,
        reason: 'would-block:' + v.stage + ':' + name, wouldReject: true,
      })
      if (mode === 'record') {
        if (work) {
          try { logPlanTool(db, aid, { sessionId: sid, turnId: ctx ? ctx.turnId : null, tool: name }) } catch { /* ignore */ }
        }
        return undefined
      }
      return v.reason
    } catch { return undefined }
  }
}

function readList(raw) {
  try {
    const v = JSON.parse(raw || '[]')
    return Array.isArray(v) ? v : []
  } catch { return [] }
}

/**
 * 这一版处在哪一步。
 * missing 没交（含待补、台上一条都没有——「空台」已不存在）
 * idle    旧数据遗留（以前写「不办事」的空台），只为兼容
 * open    台上还有没勾的
 * settle  都勾完或延后了，还没 close
 * closed  已交最后一版
 */
export function planStage(row) {
  if (!row || String(row.motive || '').trim() === '待补') return 'missing'
  const items = readList(row.items_json)
  const deferred = readList(row.deferred_json)
  if (!items.length && !deferred.length) return 'missing'
  if (items.some((it) => !it || !it.done)) return 'open'
  if (Number(row.closed) === 1) return 'closed'
  return 'settle'
}

/** 这一步该不该拦。空串=放行。plan_note / feel / 少数元工具始终放行。 */
export function motivationBlock(stage, toolName) {
  const name = String(toolName || '')
  if (PLAN_EXEMPT.has(name) || META_TOOLS.has(name)) return ''
  if (stage === 'missing') return '这一轮还没交动机：只调 plan_note，一句动机，台上三条左右。待补不算交。'
  if (stage === 'idle') return '这轮空台（已自动收口）：要动手，先交一版带台面条目的新计划。'
  if (stage === 'settle') return '交最后一版：plan_note 带 close true，动机写同前或一句新的。'
  if (stage === 'closed' && name !== 'close') return '已声明收口：先把清单上还没做的做完，再动别的。'
  if (stage === 'open' && name === 'close') return '计划还开着：先把台上的条目勾完或延后，再收口。'
  return ''
}

function deferredCovers(arr, item) {
  const id = String((item && item.id) || '')
  const text = String((item && item.text) || '')
  return arr.some((d) => String((d && d.reason) || '').trim() && (String(d.id) === id || (text && String(d.text) === text)))
}

/** 这一版交上之后，有没有动过别的工具（不含 plan_note / feel）。 */
export function workedSincePlan(db, agentId, row) {
  if (!row) return false
  try {
    const rows = db.prepare("SELECT payload, created_at FROM events WHERE agent_id=? AND type='tool.used' ORDER BY created_at DESC LIMIT 40").all(String(agentId))
    for (const r of rows) {
      if (String(r.created_at || '') < String(row.submitted_at || '')) break
      let p = {}
      try { p = JSON.parse(r.payload || '{}') } catch { p = {} }
      if (p.turnId && String(p.turnId) !== String(row.turn_id)) continue
      const tool = String(p.tool || '')
      if (tool && !PLAN_EXEMPT.has(tool)) return true
    }
  } catch { return false }
  return false
}

export function openItemsNudge(row) {
  const open = readList(row && row.items_json).filter((it) => it && !it.done)
  if (!open.length) return ''
  return '\n\n## 先勾再收口\n台上还开着：' + open.map((it) => String(it.id) + ' ' + String(it.text || '')).join('；')
    + '。勾法：plan_note，动机写同前，做完的 id 把 done 设为 true；不做的放 deferred 并写原因。'
}

/** 页面要用：最近几版计划（跨轮、跨 agent），新的在上。 */
export function recentPlanRows(db, limit = 30) {
  try {
    return db.prepare(`SELECT * FROM ${TABLE} ORDER BY submitted_at DESC LIMIT ?`).all(Math.max(1, Number(limit) || 30))
  } catch { return [] }
}

/** 页面要用：最近 plan.* 事件，新的在上。 */
export function recentPlanEvents(db, limit = 40) {
  try {
    return db.prepare("SELECT * FROM events WHERE type LIKE 'plan.%' ORDER BY created_at DESC LIMIT ?").all(Math.max(1, Number(limit) || 40))
  } catch { return [] }
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

/** 页上的钟。库存的是 UTC，这里固定换成北京时间，不跟机器时区走。 */
export function formatPlanTime(t) {
  const raw = String(t || '').trim()
  if (!raw) return ''
  const d = new Date(raw)
  if (Number.isNaN(+d)) return raw.replace('T', ' ').slice(0, 16)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d)
  const g = (type) => parts.find((p) => p.type === type)?.value || ''
  return g('year') + '-' + g('month') + '-' + g('day') + ' ' + g('hour') + ':' + g('minute')
}

export function renderPlanPage(db, opts = {}) {
  const conv = String((opts && opts.conv) || '')
  const shelfOpen = !!(opts && opts.shelf)
  // 台下默认收起：只留一行「N 条（点开看）」；点开时用 ?shelf=1，2 秒自刷也保持。
  const pageHref = (withShelf) => {
    const p = new URLSearchParams()
    if (conv) p.set('conv', conv)
    if (withShelf) p.set('shelf', '1')
    const q = p.toString()
    return q ? '?' + q : '?'
  }
  const rows = recentPlanRows(db, 200)
  const evs = recentPlanEvents(db, 400)
  const fmt = formatPlanTime
  const esc = (x) => String(x == null ? '' : x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  // 只认新行自己写的 conversation_id；旧行一律进「旧数据」，不硬往某段会话上挂。
  // 旧行是会话隔离前写的，「你说的」和「动机」可能本来就不是同一段，挂过去只会更乱。
  const convOf = (t, r) => (r && r.conversation_id ? String(r.conversation_id) : '')
  const convShort = (c) => c ? String(c).replace(/^web[:_-]?/i, '').slice(-8) : '旧数据'
  const convHref = (c) => c ? '?conv=' + encodeURIComponent(c) : '?conv=__none'

  // 1) 每轮的提交（最新一版代表这一轮）
  const byTurn = new Map()
  for (const r of rows) {
    const cur = byTurn.get(r.turn_id)
    if (!cur || Number(r.seq) > Number(cur.seq)) byTurn.set(r.turn_id, r)
  }
  // 2) 每轮的检查次数与最后一步（用来给「没交」的轮次也画一格）
  const chk = new Map()
  for (const e of evs) {
    if (e.type !== 'plan.check') continue
    let p = {}
    try { p = JSON.parse(e.payload || '{}') } catch { p = {} }
    const t = p.turnId || '?'
    const g = chk.get(t) || { n: 0, lastStep: 0, lastAt: '', stale: 0, conv: '', steered: 0 }
    g.n++; g.lastStep = Math.max(g.lastStep, Number(p.step) || 0); g.lastAt = e.created_at; if (p.stale) g.stale++
    if (String(p.reason || '').startsWith('steer:')) g.steered++
    if (p.conversationId) g.conv = String(p.conversationId)
    chk.set(t, g)
  }
  // 没交的轮也要落回它那段会话：check 自带 conversationId 的优先；旧事件回 chat_turns 查。
  const turnConv = new Map()
  for (const [turn, r] of byTurn) if (r.conversation_id) turnConv.set(String(turn), String(r.conversation_id))
  for (const [turn, g] of chk) if (g.conv) turnConv.set(String(turn), String(g.conv))
  const needConv = [...new Set([...byTurn.keys(), ...chk.keys()].map(String))].filter((t) => !turnConv.has(t))
  if (needConv.length) {
    try {
      const q = db.prepare(`SELECT turn_id, conversation_id FROM chat_turns WHERE turn_id IN (${needConv.map(() => '?').join(',')})`).all(...needConv)
      for (const x of q) if (x.conversation_id) turnConv.set(String(x.turn_id), String(x.conversation_id))
    } catch { /* 老库没有 chat_turns 就算了 */ }
  }
  const convOfTurn = (t) => turnConv.get(String(t)) || ''
  // 3) 合并成时间线（按时间倒序）
  const endByTurn = new Map()
  for (const e of evs) {
    if (e.type !== 'plan.turn_end') continue
    let p = {}
    try { p = JSON.parse(e.payload || '{}') } catch { p = {} }
    const t = String(p.turnId || '')
    if (t && !endByTurn.has(t)) endByTurn.set(t, p)
  }
  const items = []
  for (const [turn, r] of byTurn) {
    let list = []; let shelf = []
    try { list = JSON.parse(r.items_json || '[]') } catch { list = [] }
    try { shelf = JSON.parse(r.deferred_json || '[]') } catch { shelf = [] }
    const doneN = list.filter((x) => x.done).length
    items.push({ at: r.submitted_at, kind: 'plan', turn, r, list, shelf, doneN, conv: convOf(turn, r), legacy: !r.conversation_id, end: endByTurn.get(turn) || null })
  }
  for (const [turn, g] of chk) {
    if (byTurn.has(turn)) continue
    items.push({ at: g.lastAt, kind: 'miss', turn, g, conv: convOfTurn(turn), end: endByTurn.get(turn) || null })
  }
  items.sort((x, y) => String(y.at).localeCompare(String(x.at)))
  // 继承（2026-11-25）：同一段会话里，这一轮的最新版和「上一轮的最新版」比编号——
  // 编号沿用 = 继承；这一版才出现的 = 新加。页面据此在每条旁边标「继承 / 新」。
  const prevByTurn = new Map()
  {
    const groups = new Map()
    for (const it of items) {
      if (it.kind !== 'plan') continue
      const c = it.conv || ''
      const g = groups.get(c) || []
      g.push(it)
      groups.set(c, g)
    }
    for (const g of groups.values()) {
      g.sort((a, b) => String(a.at).localeCompare(String(b.at)))
      let prevItems = null
      for (const it of g) {
        if (prevItems) prevByTurn.set(it.turn, prevItems)
        prevItems = new Map(it.list.map((x) => [String(x.id), String(x.text || '')]))
      }
    }
  }
  // 没交的轮：按 turn_id 显示你这一轮真正说的原话（2026-11-25）。
  // 查不到就明写「没留下」，不拿别轮的话顶上——挂错比空着更糟。
  const turnText = new Map()
  {
    const isSteerText = (t) => /轮尾提醒，不是主人说的/.test(t) || /^先调 plan_note[：:]/.test(t)
    const need = items.filter((it) => it.kind === 'miss').map((it) => String(it.turn)).filter(Boolean)
    if (need.length) {
      try {
        const q = db.prepare(
          `SELECT turn_id, created_at, text FROM chat_turns WHERE role='user' AND turn_id IN (${need.map(() => '?').join(',')}) ORDER BY created_at`,
        ).all(...need)
        for (const x of q) {
          const k = String(x.turn_id)
          const t = String(x.text || '').replace(/\s+/g, ' ').trim()
          if (!t || isSteerText(t)) continue
          if (!turnText.has(k)) turnText.set(k, t.slice(0, 160))
        }
      } catch { /* 老库没这列就算了 */ }
    }
  }
  // 顶上的会话条：全部 + 最近出现过的会话；点一个只看那一段。
  const seen = new Map()
  for (const it of items) {
    const c = it.conv || ''
    const g = seen.get(c) || { c, n: 0, at: '' }
    g.n++
    if (String(it.at) > String(g.at)) g.at = String(it.at)
    seen.set(c, g)
  }
  const tabs = [...seen.values()].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 10)
  // 会话名用 DSH 侧边栏的标题（调用方传 titleOf）；拿不到才退回短号。
  const titleOf = typeof (opts && opts.titleOf) === 'function' ? opts.titleOf : () => ''
  const labelOf = (c) => c ? (String(titleOf(c) || '').replace(/\s+/g, ' ').trim().slice(0, 20) || ('会话 ' + convShort(c))) : '旧数据'
  const shown = conv ? items.filter((it) => (it.conv || '') === (conv === '__none' ? '' : conv)) : items

  const endLine = (end, isPlan = false) => {
    if (!end) return isPlan ? '散场：无记录（旧）· 交了第一版' : '散场：无记录（旧）· 没交第一版'
    if (!end.hasPlan) return '散场：没交第一版'
    if (end.closed) return '散场：收了口'
    if (String(end.stage) === 'idle') return '散场：空台 · 已自动收口'
    if (Number(end.open) > 0) return '散场：交了第一版 · 还开着 ' + Number(end.open) + ' 条'
    return '散场：全勾了 · 没收口'
  }
  const endClass = (end) => (!end ? '' : (!end.hasPlan ? 'warn' : end.closed ? 'ok' : 'warn'))
  const convLink = (c) => '<a class="conv" href="' + convHref(c || '') + '">' + esc(labelOf(c)) + '</a>'
  const html = shown.map((it) => {
    if (it.kind === 'miss') {
      const said = turnText.get(String(it.turn)) || ''
      return '<div class="card miss"><div class="head"><span class="round">回合 ' + esc(String(it.turn).replace(/^turn_/, '').slice(0, 10)) + '</span>'
        + '<span>' + fmt(it.at) + '</span>' + convLink(it.conv) + '<span class="badge b-miss">没交计划</span></div>'
        + '<div class="block"><div class="label">你说的</div><div class="quote">' + (said ? esc(said) : '（这一轮没留下你的原话）') + '</div></div>'
        + '<div class="empty">这一轮检查了 ' + it.g.n + ' 次（到第 ' + it.g.lastStep + ' 步），一版都没交。' + (it.g.stale ? '其中 ' + it.g.stale + ' 次判定落后。' : '') + '</div>'
        + '<div class="end ' + endClass(it.end) + '">' + esc(endLine(it.end, false)) + '</div></div>'
    }
    const r = it.r
    const status = r.closed ? '收了口' : (it.list.length && it.doneN === it.list.length ? '台上清空' : '进行中')
    // 每条跟前一轮比：编号和文字都没变 = 延续；编号在、文字改了 = 改字；编号不在 = 新加。
    const prevItems = prevByTurn.get(it.turn) || null
    const carriedIds = new Set()
    const editedIds = new Set()
    const freshIds = new Set()
    for (const x of it.list) {
      const id = String(x.id)
      const oldText = prevItems ? prevItems.get(id) : undefined
      if (oldText === undefined) freshIds.add(id)
      else if (oldText === String(x.text || '')) carriedIds.add(id)
      else editedIds.add(id)
    }
    const steeredN = (chk.get(it.turn) && chk.get(it.turn).steered) || 0
    const srcTag = (id) => {
      if (!prevItems) return ''
      const k = String(id)
      if (freshIds.has(k)) return '<span class="tag new">新加的</span>'
      if (editedIds.has(k)) return '<span class="tag edit">改了说法</span>'
      return '<span class="tag inh">没变</span>'
    }
    const itemRows = it.list.map((x) => '<tr class="' + (x.done ? 'ok' : '') + '"><td class="st">' + (x.done ? '做完' : '没做') + '</td><td class="src">' + srcTag(x.id) + '</td><td>' + (x.talk ? '<span class="tag">说话</span>' : '') + esc(x.text) + '</td><td class="id">' + esc(x.id) + '</td></tr>').join('')
    const shelfRows = it.shelf.map((x) => '<tr><td class="st">延后</td><td>' + esc(x.text) + '</td><td class="why">' + esc(x.reason || '') + '</td></tr>').join('')
    return '<div class="card' + (r.closed ? ' closed' : '') + '"><div class="head">'
      + '<span class="round">回合 ' + esc(String(it.turn).replace(/^turn_/, '').slice(0, 10)) + '</span>'
      + '<span>' + fmt(r.submitted_at) + '</span><span class="meta">第 ' + r.seq + ' 版</span>'
      + (prevItems ? '<span class="meta">没变 ' + carriedIds.size + ' · 改了说法 ' + editedIds.size + ' · 新加的 ' + freshIds.size + '</span>' : '')
      + convLink(it.conv)
      + (steeredN ? '<span class="badge b-steer">被催 ' + steeredN + ' 次</span>' : '')
      + '<span class="badge' + (r.closed ? ' b-closed' : '') + '">' + status + '</span></div>'
      + (r.source_text ? '<div class="block"><div class="label">你说的</div><div class="quote">' + esc(r.source_text) + '</div></div>' : '')
      + '<div class="block"><div class="label">动机</div><div class="motive">' + esc(r.motive || '（空）') + '</div></div>'
      + '<div class="block"><div class="label">计划 · 台上（' + it.doneN + '/' + it.list.length + '）</div>'
      + (itemRows ? '<table>' + itemRows + '</table>' : '<div class="empty">台上没有待办</div>')
      + (shelfRows ? (shelfOpen
        ? '<div class="label sub">台下 · 先不做</div><table>' + shelfRows + '</table><a class="toggle" href="' + pageHref(false) + '">收起台下</a>'
        : '<a class="toggle" href="' + pageHref(true) + '">台下 · 先不做 ' + it.shelf.length + ' 条（点开看）</a>') : '')
      + '</div>' + (r.note ? '<div class="note">为什么改：' + esc(r.note) + '</div>' : '')
      + (it.legacy ? '<div class="note">这条写于会话隔离前，「你说的」和「动机」可能不是同一段。</div>' : '')
      + '<div class="end ' + endClass(it.end) + '">' + esc(endLine(it.end, true)) + '</div></div>'
  }).join('')

  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="refresh" content="2"><title>动机与计划</title><style>'
    + ':root{--bg:#faf9f7;--card:#fff;--line:#e7e3dd;--ink:#23201d;--muted:#8a837b;--ok:#166534;--miss:#b45309}'
    + '@media (prefers-color-scheme:dark){:root{--bg:#181716;--card:#222120;--line:#343130;--ink:#ece8e2;--muted:#9c948b;--ok:#4ade80;--miss:#fbbf24}}'
    + 'body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.65 -apple-system,"Segoe UI",system-ui,"Microsoft YaHei",sans-serif}'
    + '.wrap{max-width:860px;margin:0 auto;padding:24px 16px 56px}h1{font-size:20px;margin:0 0 2px}'
    + '.sub{color:var(--muted);margin:0 0 18px;font-size:13px}'
    + '.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:0 0 14px}'
    + '.card.miss{border-style:dashed;opacity:.85}.card.closed{border-color:var(--ok)}'
    + '.head{display:flex;gap:10px;align-items:center;font-size:12.5px;color:var(--muted);margin-bottom:10px;flex-wrap:wrap}'
    + '.round{font-weight:600;color:var(--ink)}.badge{margin-left:auto;padding:1px 8px;border-radius:999px;border:1px solid var(--line)}'
    + '.badge.b-closed{color:var(--ok);border-color:var(--ok)}.badge.b-miss{color:var(--miss);border-color:var(--miss)}'
    + '.block{margin:10px 0}.label{font-size:12px;color:var(--muted);margin-bottom:2px}.label.sub{margin-top:10px}'
    + '.motive{font-size:16px;line-height:1.5}.quote{font-size:13.5px;color:var(--muted);border-left:3px solid var(--line);padding-left:8px}'
    + 'table{width:100%;border-collapse:collapse;font-size:14px}td{padding:4px;border-bottom:1px solid var(--line);vertical-align:top}'
    + 'td.st{width:44px;white-space:nowrap;color:var(--muted)}tr.ok td.st{color:var(--ok)}'
    + 'td.src{width:48px;white-space:nowrap}'
    + '.tag{font-size:11px;padding:0 6px;border-radius:999px;border:1px solid var(--line);color:var(--muted)}'
    + '.tag.new{color:#1d4ed8;border-color:#1d4ed8}.tag.inh{color:var(--muted)}.tag.edit{color:#b45309;border-color:#b45309}'
    + '.b-steer{color:#7c3aed;border-color:#7c3aed}'
    + 'td.id{width:40px;text-align:right;color:var(--muted);font-size:11px}td.why{color:var(--muted);font-size:12.5px}'
    + '.note{font-size:13px;color:var(--muted);margin-top:8px}.empty{color:var(--muted);padding:6px 0;font-size:14px}'
    + '.end{font-size:12.5px;margin-top:8px;padding-top:6px;border-top:1px dashed var(--line);color:var(--muted)}'
    + '.end.warn{color:var(--miss)}.end.ok{color:var(--ok)}'
    + '.toggle{display:inline-block;margin-top:6px;font-size:12px;color:var(--muted);text-decoration:none}.toggle:hover{text-decoration:underline}'
    + '.tabs{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 16px}'
    + '.tab{font-size:12.5px;color:var(--muted);text-decoration:none;border:1px solid var(--line);border-radius:999px;padding:3px 10px;background:var(--card)}'
    + '.tab.active{color:var(--ok);border-color:var(--ok)}.tab .n{opacity:.6}'
    + '.conv{color:var(--muted);text-decoration:none;font-size:12px}.conv:hover{text-decoration:underline}'
    + '</style><div class="wrap"><h1>动机与计划</h1><p class="sub">每 2 秒自刷 · 时间是北京时间 · 点上面的会话只看那一段（虚框 = 那一轮没交）</p>'
    + '<div class="tabs"><a class="tab' + (!conv ? ' active' : '') + '" href="?">全部</a>'
    + tabs.map((t) => '<a class="tab' + ((conv === (t.c || '__none')) ? ' active' : '') + '" href="' + (t.c ? convHref(t.c) : '?conv=__none') + '">'
      + esc(labelOf(t.c)) + ' <span class="n">' + t.n + '</span></a>').join('')
    + '</div>'
    + (html || '<div class="card"><div class="empty">还没有任何记录。</div></div>')
    + '</div></html>'
}
export function planData(db, limit = 30, opts = {}) {
  const conv = String((opts && opts.conv) || '')
  const rows = recentPlanRows(db, Math.max(Number(limit) || 30, 200)).map((r) => {
    let items = []; let deferred = []
    try { items = JSON.parse(r.items_json || '[]') } catch { items = [] }
    try { deferred = JSON.parse(r.deferred_json || '[]') } catch { deferred = [] }
    return {
      turnId: r.turn_id, seq: r.seq, motive: r.motive, source: r.source,
      conversationId: r.conversation_id || '',
      items, deferred, note: r.note, diff: r.diff_json, at: r.submitted_at,
    }
  }).filter((r) => !conv || r.conversationId === conv).slice(0, Math.max(1, Number(limit) || 30))
  // 三类：延续（编号和文字都没变）/ 改字（编号在、文字改了）/ 新加（编号这一版才出现）。
  const inheritedOf = new Map()
  {
    const groups = new Map()
    for (const r of rows) {
      const c = r.conversationId || ''
      const g = groups.get(c) || []
      g.push(r)
      groups.set(c, g)
    }
    for (const g of groups.values()) {
      g.sort((a, b) => String(a.at).localeCompare(String(b.at)))
      let prevItems = null
      for (const r of g) {
        const carried = []
        const edited = []
        const fresh = []
        for (const it of r.items) {
          const id = String((it && it.id) || '')
          const oldText = prevItems ? prevItems.get(id) : undefined
          if (oldText === undefined) fresh.push(id)
          else if (oldText === String((it && it.text) || '')) carried.push(id)
          else edited.push(id)
        }
        inheritedOf.set(String(r.turnId) + '|' + String(r.seq), { carried, edited, fresh, hasPrev: !!prevItems })
        prevItems = new Map(r.items.map((it) => [String((it && it.id) || ''), String((it && it.text) || '')]))
      }
    }
  }
  for (const r of rows) {
    const x = inheritedOf.get(String(r.turnId) + '|' + String(r.seq))
    r.carried = x ? x.carried : []
    r.edited = x ? x.edited : []
    r.fresh = x ? x.fresh : r.items.map((it) => String((it && it.id) || ''))
    r.hasPrev = x ? x.hasPrev : false
  }
  const events = recentPlanEvents(db, 40).map((e) => {
    let payload = {}
    try { payload = JSON.parse(e.payload || '{}') } catch { payload = {} }
    return { type: e.type, at: e.created_at, ...payload }
  })
  return { ok: true, rows, events, latest: rows[0] || null, conv }
}

// ── 轮次上下文：preStep 记，工具取（工具里拿不到轮次号） ──────────
const lastTurn = new Map()
let lastAid = ''
/** 最近一次交计划的 agent：工具调用里拿不到会话时的保底。 */
export function lastMotivationAgent() { return lastAid }

const turnKey = (aid, sid) => String(aid || '') + '|' + String(sid || '')

export function rememberMotivationTurn(aid, { sessionId = null, turnId = null, text = '', conversationId = null, step = 0 } = {}) {
  try {
    if (!aid || !turnId) return false
    const rec = { turnId: String(turnId), text: String(text || ''), conversationId, step: Number(step) || 0 }
    // 按「agent + 会话」存：同一个 agent 可能同时开两个窗口，计划不能串。
    lastTurn.set(turnKey(aid, sessionId), rec)
    if (!sessionId) lastTurn.set(String(aid), rec)
    return true
  } catch { return false }
}
export function currentMotivationTurn(aid, sessionId = null) {
  if (sessionId) {
    const hit = lastTurn.get(turnKey(aid, sessionId))
    if (hit) return hit
  }
  return lastTurn.get(String(aid || '')) || null
}

/** 跟上一版比，算出改了什么（代码算，不是我填）。 */
function diffOf(prev, next) {
  const oldItems = new Map((prev ? prev.items : []).map((it) => [String(it.id), it]))
  const added = []; const done = []; const removed = []; const edited = []
  for (const it of next) {
    const o = oldItems.get(String(it.id))
    if (!o) { added.push(String(it.id)); continue }
    if (!o.done && it.done) done.push(String(it.id))
    if (String(o.text || '') !== String(it.text || '')) edited.push(String(it.id))
    oldItems.delete(String(it.id))
  }
  for (const id of oldItems.keys()) removed.push(id)
  return { added, done, removed, edited }
}

function parseItems(raw) {
  if (!raw) return []
  if (!Array.isArray(raw)) throw new Error('items 必须是数组')
  return raw.map((it) => ({
    id: String((it && it.id) || '').trim(),
    text: String((it && it.text) || '').trim(),
    done: !!(it && it.done),
    // 2026-11-26：说话类条目。说出口就算做完，不用等工具；页面上也标出来，好分「说话」和「干活」。
    talk: !!(it && it.talk),
  }))
}

/**
 * 交一版计划。P1 只做写表 + 校验，不做任何自动触发。
 * 校验：动机必填；台上至多 3 条；id 唯一且非空；改动（不是第一版）必须带 note；
 *       原有 id 必须继承（不许整批换号），被删的 id 记进 diff 的 removed。
 */
/** path 归一化（2026-11-26 裁决第 4 条）：字符串就是一句话、单段；不必三层数组。 */
function normalizePath(v) {
  if (typeof v === 'string') {
    const t = v.trim()
    return t ? [{ text: t, pick: 'new' }] : null
  }
  return v
}

/**
 * 写理由的四条机械条件（2026-11-26 裁决第 6 条）：
 * 够长、有实质、带本版某个条目的原话片段、不跟上版同一句。
 * 空话过不了，但真话也不会因为「说得短」被拒——短于 8 字才拒。
 */
function verifySkip(db, agentId, skip, items) {
  const s = String(skip || '').trim()
  if (Array.from(s).length < 8) return { ok: false, reason: 'skip-too-short：写理由至少 8 个字，说清这轮为什么挂不上' }
  const bare = s.replace(/[不没无非别挂线路径这轮没有东西可]/g, '').replace(/[\s，。、；：""''！？,.!?]/g, '')
  if (Array.from(bare).length < 4) return { ok: false, reason: 'skip-no-substance：这句只有否定，没有内容——说清这轮在做什么' }
  const hitItem = (items || []).some((it) => {
    const t = String((it && it.text) || '')
    for (let i = 0; i + 2 <= t.length; i++) if (s.includes(t.slice(i, i + 2))) return true
    return false
  })
  if (!hitItem) return { ok: false, reason: 'skip-no-target：理由里要提到这一版台上某件事的原话（连着两个字就行）' }
  try {
    const prev = db.prepare(`SELECT path_skip FROM plan WHERE agent_id=? AND path_skip IS NOT NULL AND path_skip!='' ORDER BY submitted_at DESC, rowid DESC LIMIT 1`).get(agentId)
    if (prev && String(prev.path_skip).trim() === s) return { ok: false, reason: 'skip-repeated：这句上一版用过，换一句说清这一轮' }
  } catch { /* 老库没这列就不查 */ }
  return { ok: true }
}

/** path 段序列化：带 carryId（承），不然草稿回读会丢掉「承接谁」。 */
function serializePath(arr) {
  return JSON.stringify(arr.map((s) => {
    const o = { text: String((s && s.text) || '').slice(0, 60), pick: String((s && (s.pick || s.rel)) || '').slice(0, 10) }
    const cid = String((s && (s.carryId || s.carry_id || s.carry)) || '').trim()
    if (cid) o.carryId = cid
    // 2026-11-29：每层那句「这一层回答了什么」也要存下来——写歪不一定要当场抓住，但一定要留痕。
    const why = String((s && (s.why || s.answered)) || '').trim()
    if (why) o.why = why.slice(0, 60)
    const bid = String((s && (s.bucketId || s.bucket_id)) || '').trim()
    if (bid) o.bucketId = bid
    // 2026-12-02：判好的档跟草稿一起存——land.mode=close 时挂树在收口，收口读草稿，不存就丢档。
    const tr = String((s && s.tier) || '').trim()
    if (tr) o.tier = tr.slice(0, 16)
    return o
  }))
}

/** 本轮的 path 草稿（2026-11-26：climb 绑第一版、挂树放 close）。
 *  只认本轮 turn_id：不跨轮、不跨会话——跨轮兜底会把上一轮的草稿挂到这一轮的树上（判官探针 B 复现过）。
 *  返回 { path, fromSeq }，fromSeq 是取自第几版（供页面显示「草稿来自第 N 版」）。 */
function latestPathDraft(db, agentId, { turnId = null } = {}) {
  if (!turnId) return { path: [], fromSeq: null }
  let row = null
  try {
    row = db.prepare(`SELECT seq, path_json FROM plan WHERE agent_id=? AND turn_id=? AND path_json IS NOT NULL ORDER BY submitted_at DESC, rowid DESC LIMIT 1`).get(agentId, String(turnId))
  } catch { return { path: [], fromSeq: null } }
  if (!row) return { path: [], fromSeq: null }
  try {
    const v = JSON.parse(row.path_json)
    if (!Array.isArray(v)) return { path: [], fromSeq: null }
    return {
      path: v.map((s) => {
        const seg = { text: String((s && s.text) || ''), pick: String((s && s.pick) || '') }
        const cid = String((s && (s.carryId || s.carry_id)) || '').trim()
        if (cid) seg.carryId = cid
        // 写进去的 why 收口回读也要带上。丢掉的话，climb=on 会把写过自答的草稿判成 why-required。
        const why = String((s && (s.why || s.answered)) || '').trim()
        if (why) seg.why = why
        const bid = String((s && (s.bucketId || s.bucket_id)) || '').trim()
        if (bid) seg.bucketId = bid
        const tr = String((s && s.tier) || '').trim()
        if (tr) seg.tier = tr
        return seg
      }),
      fromSeq: row.seq,
    }
  } catch { return { path: [], fromSeq: null } }
}

export function submitPlan(db, agentId, { sessionId = null, motive = '', source = '', items = null, deferred = null, note = '', close = false, line = '', rel = '', path = null, tiers = null, buckets = null, pathSkip = '', enforcePath = false, carryMode = 'off', landMode = 'write', climbMode = 'off', stageMode = 'off', system = false } = {}) {
  // 内存拿不到（重载 / steer 步没走 preStep）时读库兜底，别让这一轮直接 no-turn 锁死。
  const ctx = currentMotivationTurn(agentId, sessionId) || motivationTurnFallback(db, agentId)
  if (!ctx) return { ok: false, reason: 'no-turn' }
  // 往后推（climb，2026-11-29）：off 走旧规则 / shadow 照收但记账 / on 才真拦（顶段必须 root、至少两层）。
  const climbNow = ['off', 'shadow', 'on'].includes(String(climbMode || '')) ? String(climbMode || '') : 'off'
  // 2026-11-29 阶段门：先写两个（两版各有两层）才解锁「标终」。没解锁时标 root 直接拒。
  const climbGate = climbNow === 'on' ? climbUnlocked(db, agentId) : { unlocked: true, got: 0, need: 2 }
  // 2026-11-26 裁决第 4 条：path 接受一句话，不必三层数组。
  path = normalizePath(path)
  // 承（carry）开关：off 当 new（旧行为）、shadow 只记「本来要承接谁」、on 才真挂旧线。
  // 参数登记在 kernel（intent.carry），这层不引 kernel（会成环），档位由调用方传进来。
  const carryNow = ['off', 'shadow', 'on'].includes(String(carryMode || '')) ? String(carryMode || '') : 'off'
  let effPath = path
  if (Array.isArray(path) && path.length && carryNow !== 'on') {
    const carrySegs = path.filter((s) => String((s && (s.pick || s.rel)) || '').toLowerCase() === 'carry')
    if (carrySegs.length) {
      effPath = path.map((s) => (String((s && (s.pick || s.rel)) || '').toLowerCase() === 'carry'
        ? { text: String((s && s.text) || ''), pick: 'new' }
        : s))
      if (carryNow === 'shadow') {
        writeEvent(db, agentId, 'intent.carry.would', {
          at: now(),
          turnId: ctx.turnId,
          targets: carrySegs.map((s) => String((s && (s.carryId || s.carry_id || s.carry)) || '')),
        })
      }
    }
  }
  const rawMotive = String(motive || '').trim()
  if (!rawMotive) return { ok: false, reason: 'motive-required' }
  const src = String(source || '').trim()
  if (!['user', 'doc', 'self'].includes(src)) return { ok: false, reason: 'source-required' }
  // 2026-11-29 主人：动机这条也要严格——
  //   1) 非系统提交不许写「待补」（那是占位，不是动机）；
  //   2) 去标点空白后至少 8 个实义字（原来只数含标点的长度，四个字加几个逗号就过）；
  //   3) 不许把上一版的动机原样再抄一遍（不改就得写「同前」，抄一遍等于没表态）。
  if (rawMotive === '待补' && !system) return { ok: false, reason: 'stub-not-allowed' }
  if (rawMotive !== '同前' && rawMotive !== '待补') {
    const bareMotive = rawMotive.replace(/[\s，。、；：""''！？,.!?…—·（）()《》【】]/g, '')
    if (Array.from(bareMotive).length < 8) return { ok: false, reason: 'motive-too-short' }
  }
  let nextItems
  try { nextItems = parseItems(items) } catch (e) { return { ok: false, reason: String(e.message || e) } }
  if (nextItems.length > 3) return { ok: false, reason: 'too-many-items' }
  const seen = new Set()
  for (const it of nextItems) {
    if (!it.id) return { ok: false, reason: 'item-id-required' }
    if (seen.has(it.id)) return { ok: false, reason: 'duplicate-item-id' }
    if (Array.from(it.text).length < 4) return { ok: false, reason: 'item-too-short' }
    seen.add(it.id)
  }
  const prevRow = latestPlan(db, agentId, ctx.turnId)
  const convId = String(ctx.conversationId || '')
  // 同一段会话里，当前轮之前的最新一版：新一轮第一版要继承它还没了断的编号。
  const prevConvRow = !prevRow && convId ? latestPlanForConversation(db, agentId, convId, ctx.turnId) : null
  const licenseRow = prevRow || prevConvRow
  const prevStub = !!(prevRow && String(prevRow.motive || '').trim() === '待补')
  const licenseStub = !!(licenseRow && String(licenseRow.motive || '').trim() === '待补')
  // 3) 照抄上一版：不改字就别重写，写「同前」；原样抄一遍算没表态。
  if (rawMotive !== '同前' && licenseRow && !licenseStub && String(licenseRow.motive || '').trim() === rawMotive) {
    return { ok: false, reason: 'motivation-copy：这句跟上一版一字不差——没变就写「同前」，变了就真改' }
  }
  // 「同前」不能沿用占位。占位不是一份动机。
  if (rawMotive === '同前' && licenseStub) return { ok: false, reason: 'motive-required' }
  // 「同前」= 确认动机未变：沿用上一版（同轮或上一轮）的文字，不算改动。
  const motiveText = rawMotive === '同前' ? String((licenseRow && licenseRow.motive) || '') : rawMotive
  if (!motiveText) return { ok: false, reason: 'motive-required' }
  let prev = null
  if (prevRow) {
    prev = { items: readList(prevRow.items_json), motive: prevRow.motive }
  }
  let license = null
  if (licenseRow && !licenseStub) {
    license = { items: readList(licenseRow.items_json), motive: licenseRow.motive }
  }
  const seq = prevRow ? Number(prevRow.seq) + 1 : 1
  // 编号继承：上一版（跨轮也算）里没被删掉的，不能在新版里“换号”出现同样文字（防整批换血）。
  if (license) {
    const prevTexts = new Map(license.items.map((it) => [String(it.text || ''), String(it.id)]))
    for (const it of nextItems) {
      const oldId = prevTexts.get(it.text)
      if (oldId && oldId !== it.id) return { ok: false, reason: 'id-not-inherited:' + oldId + '->' + it.id }
    }
  }
  const diff = diffOf(prev, nextItems)
  // 2026-11-26（后加=开新活）：收口是「这一轮」的承诺。同一轮收口之后再交版，
  // 只要多出一条「后加、还没勾」的条目，就是开了新活——得重新签字（交一版不带 close 的），
  // 不能靠「改一版旧计划」把门顺手撬开。一交上来就勾了的（把刚做完的事补记成一条）算补账，不算。
  // 跨轮不算：主人说了话就是新的一轮，新活本来就该有。
  // 2026-11-29：只在「这一版还带 close」时拦。本身就不带 close 的版本，就是在重开这一轮——
  // 台面直接换成新活、加一条没勾的，是唯一能一步走通的路，不该再拦。
  if (prevRow && Number(prevRow.closed) === 1 && !system && close) {
    const lateOpen = diff.added
      .map((id) => nextItems.find((it) => it.id === id))
      .filter((it) => it && !it.done)
    if (lateOpen.length) {
      return {
        ok: false,
        reason: '收口之后又加了一条要动手的新活：「' + String(lateOpen[0].text || '').slice(0, 30)
          + '」。这是开新活，不是改账——先交一版不带 close 的，把这一轮重新开起来。',
      }
    }
  }
  const motiveChanged = rawMotive === '同前' ? false : (!licenseRow || String(licenseRow.motive || '') !== motiveText)
  // 2026-11-25 主人：延后是「这一版」的台面，不自动沿用上一版——不然了断过的延后永远挂着。
  // 要保留某条延后就把它显式贴进这一版。
  let deferredArr
  if (Array.isArray(deferred)) deferredArr = deferred.map((d) => ({
    id: String((d && d.id) || '').trim() || ('d' + Math.random().toString(36).slice(2, 6)),
    text: String((d && d.text) || '').trim(),
    reason: String((d && d.reason) || '').trim(),
  }))
  else deferredArr = []
  if (license) {
    // 跨轮也只用“还没了断的”编号来卡；已经勾掉的旧条目可以自然消失。
    const openOld = license.items.filter((it) => it && !it.done)
    const prevIds = new Set(license.items.map((it) => String(it.id)))
    const dropped = openOld.filter((it) => !nextItems.some((n) => n.id === it.id) && !deferredCovers(deferredArr, it))
    if (dropped.length) {
      const hint = dropped.slice(0, 3).map((it) => String(it.id) + '：' + String(it.text || '').slice(0, 40)).join('；')
      return { ok: false, reason: 'defer-or-check：先勾掉或延后 ' + hint }
    }
    const added = nextItems.filter((it) => !prevIds.has(it.id))
    const stillOpen = nextItems.filter((it) => prevIds.has(it.id) && !it.done)
    if (added.length && stillOpen.length) return { ok: false, reason: 'check-off-first' }
  }
  // 2026-11-25 主人：没有「空台」了——开口就在做事，说话也算一条。
  // 台上至少写一条「这轮在做什么」（接话、看、写、想都算）；只有旧的「待补」占位能落库。
  if (!nextItems.length && !deferredArr.length && rawMotive !== '待补') {
    return { ok: false, reason: 'empty-needs-plan' }
  }
  if (close && nextItems.some((it) => !it.done)) return { ok: false, reason: 'open-items' }
  // 2026-11-26（收口要交账）：`done` 是我自己填的，没有实据。只靠它的话，
  // 「交一版全勾的空计划 → 立刻收口 → 开口」就成了一张通行证（昨晚就是靠 close 一次放行整段）。
  // 所以收口要看账：这一轮确实动过手，或者台上有一条「说话类」（它换来的是「可以说」，不是「干完了」）。
  // 账两头都查：本轮 turnId 的动手记录；查不到轮号时（记账没带 turnId 的老毛病）
  // 退回按「上一版交上之后有没有动过手」算——宁可放过，也不要因为记账缺列把人锁死。
  // 收口要交账只对「我自己交的」生效。轮尾自动收口是系统替我把书合上（且只发生在台上都勾完时），
  // 它不算我在声称干过活；要也按账走，卡会永远开着、页面上永远「进行中」。
  if (close && !system && !nextItems.some((it) => it.talk)) {
    const worked = turnWorked(db, agentId, ctx.turnId)
      || (prevRow ? workedSincePlan(db, agentId, prevRow) : false)
    if (!worked) {
      return {
        ok: false,
        reason: '这版收不了口：这一轮还没动过手，台上也没有说话类的条目。'
          + '要么动手做完再来收口，要么把要说的那条标 talk true。',
      }
    }
  }
  const prevDeferred = licenseRow ? readList(licenseRow.deferred_json) : []
  const deferredChanged = JSON.stringify(prevDeferred) !== JSON.stringify(deferredArr)
  const removedOk = !diff.removed.length || diff.removed.every((id) => {
    const old = license && license.items.find((it) => String(it.id) === String(id))
    return old && deferredCovers(deferredArr, old)
  })
  const onlyTick = !!(prev && !prevStub && !diff.added.length && !diff.edited.length && removedOk
    && (diff.done.length || deferredChanged || diff.removed.length))
  // 条目没变、只补 close：最后一版，不要求再写 note。
  const onlyClose = !!(close && prev && !diff.added.length && !diff.edited.length && !diff.removed.length && !diff.done.length && !deferredChanged)
  // 2026-11-29：收口之后「只摘 close、台面不动」就是重开这一轮，不需要再编一句 note。
  const reopening = !!(prevRow && Number(prevRow.closed) === 1 && !close
    && !diff.added.length && !diff.edited.length && !diff.done.length && !diff.removed.length && !deferredChanged)
  // 同一轮第二版起要写为什么改。占位换成第一份真计划、只勾完/延后、只补 close、摘 close 重开，不要求 note。
  if (prevRow && !prevStub && !onlyTick && !onlyClose && !reopening && !String(note || '').trim()) return { ok: false, reason: 'note-required' }
  // 动机库（P0 影子）：line 只写不读。接旧 / 立新 / none；立新必须带 rel，否则整版拒收。
  // 2026-11-26：path 和 close 共用同一套校验；不合格整版拒收，报告第几段，不再静默截断。
  if (Array.isArray(effPath) && effPath.length) {
    const pv = verifyPath(effPath, { db, aid: agentId, climb: climbNow, unlocked: climbGate.unlocked, stage: String(stageMode) === 'on' })
    if (!pv.ok) return { ok: false, reason: pv.reason }
    // 往上推影子（climb=shadow）：照旧收，但记下「这一版没有承认终极」——先看数字再决定拦不拦。
    if (climbNow === 'shadow') {
      const topSeg = effPath[effPath.length - 1]
      const topPick = String((topSeg && (topSeg.pick || topSeg.rel)) || '').toLowerCase()
      if (topPick !== 'root') {
        writeEvent(db, agentId, 'intent.climb.would', {
          at: now(), turnId: ctx.turnId, depth: effPath.length,
          top: String((topSeg && topSeg.text) || '').slice(0, 60),
          why: effPath.length < 2 ? 'too-shallow' : 'top-not-root',
        })
      }
    }
    // 2026-11-27 主人：一轮只写一句 new，就是又长一根柱子——往上推才算数。
    // 写版和收口都拦：要么写两段（这一跳 + 上一层），要么用 carry 接一条旧线。
    // 2026-12-02 分阶段：一版只写一档，第一版物理只有一层是合法的，不再按「单句 new」拦。
    if (String(stageMode) !== 'on' && effPath.length === 1 && String((effPath[0] && (effPath[0].pick || effPath[0].rel)) || '').toLowerCase() === 'new') {
      return {
        ok: false,
        reason: 'path-too-flat：只写一句 new，这一轮就又长一根柱子。往上再问一层（写两段），或者用 carry 接一条旧线。',
      }
    }
  }
  // 桶号写进草稿。收口常常不再带 path，只回读上一版；不写进 path_json，桶号就跟着丢。
  if (Array.isArray(effPath) && Array.isArray(buckets) && buckets.length === effPath.length) {
    effPath = effPath.map((s, i2) => {
      const seg = (s && typeof s === 'object') ? { ...s } : { text: String(s || '') }
      if (buckets[i2]) seg.bucketId = String(buckets[i2])
      return seg
    })
  }
  // 2026-12-02：档（topDown 顺序，和 landPathCore 约定一致）也写进草稿每一段。effPath 是近→远，所以倒着对。
  if (Array.isArray(effPath) && Array.isArray(tiers) && tiers.length === effPath.length) {
    effPath = effPath.map((s, i2) => {
      const seg = (s && typeof s === 'object') ? { ...s } : { text: String(s || '') }
      const tr = String(tiers[tiers.length - 1 - i2] || '').trim()
      if (tr) seg.tier = tr
      return seg
    })
  }
  let pathJson = Array.isArray(effPath) && effPath.length ? serializePath(effPath) : null
  // 2026-11-26 裁决：强制点从「第一版」搬到「收口版」。
  // 第一版信息最少、问了也答不出；收口才是唯一真正挂树的时刻。
  // 收口必须三选一：交路径 / 接一条旧线 / 用 pathSkip 写明这轮为什么挂不上。
  const lineRaw = String(line || '').trim()
  // S4（2026-11-27）：line 写 none/无 是「这轮不往上」，不是表态——红队用它一个字过门。
  const saidLine = !!lineRaw && lineRaw !== 'none' && lineRaw !== '无'
  const saidSkip = String(pathSkip || '').trim()
  // 2026-11-29 主人：每一版都要表态（交路径 / 接旧线 / 写理由），
  // 不许再出现「这版没表态」——那种版本在页面上看着像没落地，其实是没交账。
  // 轮尾自动收口（system）除外：系统替我把书合上，不该被这道门反锁。
  if (enforcePath && !pathJson && !saidLine && !saidSkip && !system) {
    return { ok: false, reason: 'say-something-required：每一版都要表态——交路径（两句以上）、接一条旧线，或者用 pathSkip 写明这轮为什么挂不上；空着不收' }
  }
  // S4：收口的归宿不能用一句理由代替。真答不出，就落一条未定线，不写理由。
  if (enforcePath && close && !pathJson && !saidLine && saidSkip) {
    return { ok: false, reason: 'mount-skip-conflict：收口这一版不能用理由代替归宿——交路径、给 line:<旧线 id>，或者答不出时落一条未定的线' }
  }
  // 2026-11-26 裁决第 6 条：写理由也要过四道机械条件，空话不许过；拒收时把候选摆出来。
  if (enforcePath && saidSkip && !pathJson && !saidLine) {
    const sv = verifySkip(db, agentId, saidSkip, nextItems)
    if (!sv.ok) return { ok: false, reason: sv.reason, candidates: suggestPathCandidates(db, agentId) }
  }
  let lineId = null
  let lineCandidates = []
  let pathFromSeq = null
  let landedInfo = null
  const firstOpen = nextItems.find((it) => !it.done) || nextItems[0] || null
  // 2026-11-29 主人：树先关着（intent.land.mode=off）——只校验路径、只存草稿，
  // 一个节点一条边都不写。等写和推的判据收紧、终点阶段门做完再开回来。
  const landOff = String(landMode) === 'off'
  // 2026-11-27 S2：写版给 path 就落——建节点 + 链内主边，不再等收口。
  // 只落不挂：carry 的「本来要挂谁」放进 pendingParentId，收口那一步再挂。
  // 落和下面的 INSERT 在同一笔里：插不进去就整笔回滚，不留没有计划认领的孤儿节点。
  const wantParent = close && String(line || '').trim().startsWith('int_') ? String(line).trim() : null
  const needTx = !landOff && ((!!(pathJson && !close)) || !!wantParent)
  if (needTx) db.exec('BEGIN IMMEDIATE')
  // 提前 return 也必须把事务收掉：不然写锁一直开着，下一版提交会炸
  // （2026-11-27 实测：收口被 chain-required 拒掉之后，后面每一次 BEGIN 都报 in transaction）。
  const fail = (reason) => {
    if (needTx) { try { db.exec('ROLLBACK') } catch { /* 无事务时忽略 */ } }
    return { ok: false, reason }
  }
  try {
    if (landOff) {
      // 树关着：什么都不落。草稿照存（path_json），页面照样能看见「这版写了什么」。
    } else if (pathJson && !close && landMode === 'write') {
      // 写版就落（不是「收口给了父」那条，两者别混：这一支必须有 effPath）
      const out = landPathCore(db, agentId, {
        segs: (Array.isArray(buckets) && buckets.length === effPath.length
          ? effPath.map((s, i2) => ({ ...(s && typeof s === 'object' ? s : { text: s }), bucketId: buckets[i2] || null }))
          : effPath), turnId: ctx.turnId, itemId: firstOpen ? firstOpen.id : null, hang: false,
        // 2026-11-30：档位由调用方判好后传进来（topDown 顺序）；不传就还是老行为。
        tiers: Array.isArray(tiers) && tiers.length === effPath.length ? tiers : null,
      })
      lineId = out.leafId || null
      landedInfo = { openId: out.openId, created: out.created, reused: out.reused, pendingParentId: out.pendingParentId }
    } else if (close) {
      // S3：收口给「已经落好的链」挂父。本轮写版落过（plan.line_id 非空）就直接用它的 leaf；
      // 没落过的轮还是旧行为：读本轮草稿再落一遍（S4 会把这条收紧成「必须有链」）。
      const prevLanded = db.prepare(`SELECT line_id, chain_json FROM plan WHERE agent_id=? AND turn_id=? AND line_id IS NOT NULL ORDER BY submitted_at DESC, rowid DESC LIMIT 1`).get(agentId, String(ctx.turnId))
      if (prevLanded && prevLanded.line_id) {
        let chain = null
        try { chain = JSON.parse(prevLanded.chain_json || 'null') } catch { chain = null }
        // 写版只记、收口挂：line 没给父时，接写版记下的 pendingParentId（carry 的目标）。
        const parentId = wantParent || (chain && chain.pendingParentId ? String(chain.pendingParentId) : null)
        const hr = hangChain(db, agentId, { leafId: prevLanded.line_id, parentId })
        if (!hr.ok) return fail(hr.reason)
        lineId = hr.leafId
        landedInfo = { openId: hr.topId, created: 0, pendingParentId: null, hangKind: hr.kind }
      } else if (saidLine) {
        // 收口给了旧线、可本轮根本没落过链——那就是零后果的假兑现（红队 S1）。
        // 必须先有链再挂：写版给路径，或者本版给 path。
        return fail('chain-required：收口这一版要先落到一条链上——写版给路径，或者本版给 path')
      } else {
        const draft = (Array.isArray(effPath) && effPath.length)
          ? effPath
          : latestPathDraft(db, agentId, { conversationId: ctx.conversationId, turnId: ctx.turnId })
        const rawDraft = Array.isArray(draft) ? draft : (draft && draft.path) || []
        const draftPathFrom = Array.isArray(draft) ? null : (draft && draft.fromSeq) || null
        // 2026-11-30：收口这一刀原来只把草稿交给 touchPath，buckets 被丢掉——
        // 写版分支 L1108 有合并、收口分支没有，于是判桶结果永远进不了 intent.bucket_id。
        const draftPath = rawDraft.map((s, i2) => {
          const seg = (s && typeof s === 'object') ? { ...s } : { text: String(s || '') }
          if (Array.isArray(buckets) && buckets.length === rawDraft.length) seg.bucketId = buckets[i2] || null
          return seg
        })
        if (draftPath.length) {
          const pr = touchPath(db, agentId, { path: draftPath, turnId: ctx.turnId, itemId: firstOpen ? firstOpen.id : null, climb: climbNow, unlocked: climbGate.unlocked, stage: String(stageMode) === 'on', tiers: (Array.isArray(tiers) && tiers.length === draftPath.length) ? tiers : null })
          if (!pr.ok) return fail(pr.reason)
          lineId = pr.lineId || null
          if (!pathJson) pathFromSeq = draftPathFrom
        }
      }
    } else if (!pathJson && saidLine) {
      const lr = touchIntent(db, agentId, { line, rel, turnId: ctx.turnId, itemId: firstOpen ? firstOpen.id : null, sessionId })
      if (!lr.ok) return { ok: false, reason: lr.reason }
      lineId = lr.lineId || null
      lineCandidates = Array.isArray(lr.candidates) ? lr.candidates : []
    }
    // 2026-12-11（P1）：line 指向 motive 枝（br_*）时以它为准写 plan.line_id；none 表示不接。
    // 旧 intent 的 line 仍照跑（上面那段），这里只覆盖「这一版接的是哪根枝」。
    const rawMotiveLine = String(line || '').trim()
    if (rawMotiveLine.startsWith('br_')) {
      try {
        const b = db.prepare(`SELECT id FROM motive_branches WHERE agent_id=? AND id=? AND status='open' AND sealed_at IS NULL`).get(String(agentId), rawMotiveLine)
        if (b) lineId = b.id
      } catch { /* 没表就忽略 */ }
    } else if (rawMotiveLine === 'none' || rawMotiveLine === '无') {
      lineId = null
    }
    // 2026-11-26 裁决：三笔账分开。写了理由的记 skip，不再混进 missing——
    // missing 只记「真的什么都没说」。混在一起会让人以为「没表态」，实际是「交代过了」。
    const pathStateNow = (pathJson || saidLine) ? 'picked' : (saidSkip ? 'skip' : 'none')
    if (pathStateNow === 'none') {
      writeEvent(db, agentId, 'intent.path.missing', { turnId: ctx.turnId, at: now() })
    } else if (pathStateNow === 'skip') {
      writeEvent(db, agentId, 'intent.path.skip', { turnId: ctx.turnId, at: now(), skip: saidSkip.slice(0, 80) })
    }
    // 写版只记、收口挂：把这条链的 leaf / open / pendingParentId 一起存下来，
    // 收口那一版才接得回「本来要挂谁」（carry 的承接全靠它）。
    const chainJson = landedInfo
      ? JSON.stringify({ leafId: lineId, openId: landedInfo.openId || null, pendingParentId: landedInfo.pendingParentId || null })
      : null
    const id = nid('pln_')
    const at = now()
    db.prepare(`INSERT INTO ${TABLE}(id,agent_id,turn_id,seq,motive,source,items_json,deferred_json,note,diff_json,submitted_at,step,closed,source_text,conversation_id,line_id,path_json,path_skip,path_from,chain_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, String(agentId), ctx.turnId, seq, motiveText, src,
      JSON.stringify(nextItems), JSON.stringify(deferredArr), String(note || ''),
      JSON.stringify(diff), at, Number(ctx.step) || 0, close ? 1 : 0, String(ctx.text || '').slice(0, 300),
      String(ctx.conversationId || ''), lineId, pathJson, String(pathSkip || ''),
      pathFromSeq == null ? null : Number(pathFromSeq), chainJson,
    )
    if (needTx) db.exec('COMMIT')
    logSubmit(db, agentId, { turnId: ctx.turnId, seq, motive: motiveText, items: nextItems, deferred: deferredArr, motiveChanged })
    return {
      ok: true, seq, diff, motiveChanged, closed: !!close, items: nextItems.length, deferred: deferredArr.length,
      lineId, pathFrom: pathFromSeq, pathState: pathStateNow, candidates: lineCandidates,
      landed: landedInfo ? landedInfo.created : 0,
      reused: landedInfo ? (landedInfo.reused || 0) : 0,
      openId: landedInfo ? landedInfo.openId : null,
      hangKind: landedInfo ? (landedInfo.hangKind || null) : null,
    }
  } catch (e) {
    if (needTx) { try { db.exec('ROLLBACK') } catch { /* 无事务时忽略 */ } }
    const msg = String((e && e.message) || e)
    if (msg === 'chain-disconnected' || msg === 'cycle' || msg === 'carry-target-missing' || msg === 'root-has-parent' || msg === 'tier-jump' || msg === 'tier-stack' || msg === 'tier-backward' || msg === 'tier-incomplete' || msg === 'tier-unjudged') return { ok: false, reason: msg }
    return { ok: false, reason: 'path-error:' + msg.slice(0, 80) }
  }
}

/**
 * 2026-11-25 主人：轮尾自动收口（保底）。
 * 只兜一种：台上都勾完了、只差最后一版（settle）。这一版系统替交，note 标「轮尾自动收口」。
 * 一版都没交（missing）不兜——那必须是我自己交，不然整条强制就成了摆设。
 */
export function autoCloseAtTurnEnd(db, agentId, sessionId = null) {
  try {
    const ctx = currentMotivationTurn(agentId, sessionId) || motivationTurnFallback(db, agentId)
    if (!ctx || !ctx.turnId) return null
    const row = latestPlan(db, agentId, ctx.turnId)
    if (!row) return null
    const stage = planStage(row)
    // 2026-11-25 主人：后台任务唤起的轮（没有主人原话）没人会回头收——轮尾自动收尾：
    // 台上没做完的挪到台下（带原因），别再留一张永远「进行中」的卡。
    const background = !String(ctx.text || '').trim()
    if (background && stage === 'open') {
      const all = readList(row.items_json)
      const done = all.filter((it) => it && it.done)
      const open = all.filter((it) => it && !it.done)
      return submitPlan(db, agentId, {
        sessionId,
        motive: '同前',
        source: 'self',
        items: done,
        deferred: open.map((it) => ({ id: String(it.id), text: String(it.text || ''), reason: '后台唤起的轮，自动收尾' })),
        note: '后台唤起的轮：没做完的先挪到台下',
        close: true,
        system: true,
      })
    }
    if (stage !== 'settle') return null
    const items = readList(row.items_json).map((it) => ({ ...it, done: true }))
    return submitPlan(db, agentId, {
      sessionId,
      motive: '同前',
      source: 'self',
      items,
      note: '轮尾自动收口（台上都勾完、只差最后一版）',
      close: true,
      system: true,
    })
  } catch { return null }
}

/**
 * P2：每步查一次「交过没有 / 落后没有」，**只记账不拦**。
 * stale 的判据（先做能判断的两条）：
 *   - 这一轮还没有任何一版：no-plan
 *   - 最新一版是在更早的步骤交的（中间发生过工具往返，却没更新）：step-lag
 */
export function motivationTick(db, agentId, { step = 0, turnId = null, sessionId = null } = {}) {
  try {
    const ctx = currentMotivationTurn(agentId, sessionId)
    const tid = turnId || (ctx && ctx.turnId)
    if (!tid) return { ok: false, reason: 'no-turn' }
    const latest = latestPlan(db, agentId, tid)
    let stale = false; let reason = ''
    // 占位「待补」不算交；没有真动机就是没交。
    if (!latest || planNeedsMotive(latest)) { stale = true; reason = 'no-plan' }
    else if (Number(latest.step || 0) < Number(step || 0)) { stale = true; reason = 'step-lag' }
    const wouldForce = stale
    logCheck(db, agentId, { turnId: tid, step, stale, reason, wouldForce, tool: wouldForce ? 'plan_note' : '', wouldReject: stale, conversationId: ctx ? ctx.conversationId : null })
    return { ok: true, stale, reason, wouldForce, seq: latest ? latest.seq : 0 }
  } catch (e) { return { ok: false, reason: 'throw:' + String((e && e.message) || '').slice(0, 60) } }
}

/**
 * 只读页 /dsh-consciousness/plan：给你看的窗口，2 秒自刷。
 * 每轮一张卡：动机 / 计划（台上）/ 台下 / 为什么改 / 状态。编号缩小，流水用中文。
 */

/** 记一次工具调用：名字、轮次、成没成、为什么没成。清单按“成功”算，不按“调过”算。 */
export function logToolUsed(db, agentId, { tool = '', turnId = null, ok = null, reason = '', ms = null } = {}) {
  writeEvent(db, agentId, 'tool.used', {
    tool: String(tool || '').slice(0, 40),
    turnId,
    ok: ok === null || ok === undefined ? null : !!ok,
    reason: String(reason || '').slice(0, 80),
    ms: Number.isFinite(Number(ms)) ? Number(ms) : null,
    at: now(),
  })
}

/** 守卫放行一次宿主工具时记一笔：门 2/3 靠它判“这一版之后有没有动过手”。 */
export function logPlanTool(db, agentId, { sessionId = '', turnId = null, tool = '' } = {}) {
  writeEvent(db, agentId, 'plan.tool', {
    sessionId: String(sessionId || ''),
    turnId,
    tool: String(tool || '').slice(0, 40),
    at: now(),
  })
}

/** 收尾清单：参数没配 → 默认 ['emotion']；显式配成空数组 → 真的空（不做收口清单）。 */
export function checklistOf(db, agentId) {
  try {
    const row = db.prepare("SELECT value FROM agent_params WHERE agent_id=? AND key='motivation.close.list'").get(agentId)
    if (!row) return ['emotion']
    let v = row.value
    try { v = JSON.parse(String(v)) } catch { /* 原样 */ }
    if (typeof v === 'string') { try { v = JSON.parse(v) } catch { /* 还是字符串 */ } }
    // 2026-11-26：配置里出现过空串 / '?' 这种坏值，会让收口永远欠一笔查不到的工具名。滤掉。
    if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter((x) => x && x !== '?').slice(0, 10)
  } catch { /* 读不出来用默认 */ }
  return ['emotion']
}

/**
 * 这一轮清单上第一条还没做成的；都做成了返回 null。
 * 口径：只有 ok=true 才算做成；affect-off / not-applicable 算“不适用”（跳过）；
 * 旧事件没有 ok 字段的，按做成处理（不翻旧账）。
 */
export function pendingChecklist(db, agentId, turnId) {
  try {
    const list = checklistOf(db, agentId)
    if (!list.length) return null
    const rows = db.prepare("SELECT payload FROM events WHERE type='tool.used' AND agent_id=? ORDER BY created_at").all(agentId)
    const used = new Map()
    for (const r of rows) {
      let p = {}
      try { p = JSON.parse(r.payload || '{}') } catch { p = {} }
      // 2026-11-26：记账没带轮号（turnId=null）时不按轮次过滤——否则清单永远认不出
      // 已经调过的工具，收口会卡死（emotion 调几次都欠账）。带轮号且对不上的才滤掉。
      if (turnId) {
        const pt = p.turnId === null || p.turnId === undefined ? '' : String(p.turnId)
        if (pt && pt !== String(turnId)) continue
      }
      const t = String(p.tool || '')
      if (!t) continue
      const ok = p.ok === undefined || p.ok === null ? true : p.ok === true
      if (!ok && (p.reason === 'affect-off' || p.reason === 'not-applicable')) {
        used.set(t, { ok: true, skipped: true })
        continue
      }
      used.set(t, { ok })
    }
    return list.find((t) => {
      // 情绪整块关着时，emotion 这一项不适用，不算欠账。
      if (t === 'emotion' && String(paramOf(db, agentId, 'affect.on', 'on')) === 'off') return false
      const u = used.get(t)
      return !u || !u.ok
    }) || null
  } catch { return null }
}

/**
 * 轮次号的库兜底（2026-11-25）：preStep 的号只存在内存 Map 里，插件一重载就丢，
 * 重载后的这一轮会 no-turn、连读都被拦。preStep 开号时顺手把最近一次写进 flags，
 * 内存拿不到时读它（30 分钟内有效、只认同一个 agent）。
 */
export function motivationTurnFallback(db, agentId) {
  try {
    const r = db.prepare("SELECT value FROM flags WHERE key='mot.lastTurn'").get()
    if (!r || !r.value) return null
    const o = JSON.parse(r.value)
    if (!o || String(o.aid || '') !== String(agentId || '')) return null
    if (!o.turnId) return null
    if (Date.now() - Number(o.at || 0) > 30 * 60 * 1000) return null
    return { turnId: String(o.turnId), text: '', conversationId: o.cid || null, step: 0, sid: o.sid || null }
  } catch { return null }
}

/**
 * 轮尾该不该补一步（2026-11-25）：
 *   没交（missing，含旧「待补」）→ 只许调 plan_note；
 *   台上还开着（open）→ 把编号勾掉或延后，了断了就同一版 close；
 *   台上都了断了还没 close（settle）→ 只许收口。
 * idle / closed 不补。返回 { stage, text } 或 null。
 * 文案自报家门：它是轮尾提醒，不是主人说的话。
 */
export function planSteerMessage(db, agentId, sessionId = null) {
  const ctx = currentMotivationTurn(agentId, sessionId) || motivationTurnFallback(db, agentId)
  if (!ctx || !ctx.turnId) return null
  const row = latestPlan(db, agentId, ctx.turnId)
  const stage = planStage(row)
  if (stage === 'missing') {
    return { stage, text: '（轮尾提醒，不是主人说的）只调 plan_note，不要再说话。一句动机，台上三条左右。' }
  }
  if (stage === 'open') {
    const open = readList(row && row.items_json).filter((it) => it && !it.done).slice(0, 3)
    const hint = open.map((it) => String(it.id) + '：' + String(it.text || '').slice(0, 40)).join('；')
    return {
      stage,
      text: '（轮尾提醒，不是主人说的）只调 plan_note，不要再说话。还开着 ' + hint
        + '。原编号勾掉，或不做就放进 deferred 并写原因。都了断了就同一版带 close true。',
    }
  }
  if (stage === 'settle') {
    return { stage, text: '（轮尾提醒，不是主人说的）只调 plan_note，不要再说话。动机写同前，条目原样带上，close true。' }
  }
  return null
}

/**
 * 轮尾补一步：开关（motivation.on / mode=block / motivation.steer 默认 on）在这里判。
 * 同一会话、同一宿主轮号只补一次（steeredTurn 由调用方持有）。
 * agent 只要有 steer(message) 就行；测试用假 agent。
 * 返回 null（不补）或 { stage, text, message }。
 */
export function steerPlanAtTurnEnd(db, agentId, sessionId, { turn = null, agent = null, steeredTurn = null } = {}) {
  if (String(paramOf(db, agentId, 'motivation.on', 'off')) !== 'on') return null
  if (String(paramOf(db, agentId, 'motivation.mode', 'block') || 'block') !== 'block') return null
  if (String(paramOf(db, agentId, 'motivation.steer', 'on')) !== 'on') return null
  const need = planSteerMessage(db, agentId, sessionId)
  if (!need) return null
  if (steeredTurn && steeredTurn.get(sessionId) === turn) return null
  if (!agent || typeof agent.steer !== 'function') return null
  const message = {
    id: nid('msg_'),
    role: 'user',
    content: [{ type: 'text', text: need.text }],
    source: { kind: 'motivation-steer' },
  }
  agent.steer(message)
  if (steeredTurn) steeredTurn.set(sessionId, turn)
  return { stage: need.stage, text: need.text, message }
}
