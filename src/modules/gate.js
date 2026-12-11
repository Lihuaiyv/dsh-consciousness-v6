/**
 * 写入门控（P2）
 *
 * 抽取出来的候选事实，先判「该不该写、写成什么」，再落库：
 *   同义（≥0.92，或同实体 + ≥0.80）→ **合并**：只强化旧条，不新增，避免「同一件事记十遍」
 *   相近但极性相反（≥0.50）→ **冲突**：交给 addMemory 的冲突流程，两条都留
 *   其余（<0.50）→ **新增**
 *   太短 / 运行时噪音 → **丢弃**
 *
 * 为什么不在 addMemory 里改：手动写的记忆（你亲手让我记）不该被门控改写；
 * 门控只作用于「模型自己抽出来的」那批。
 */

import { askAboutConflict } from './conflict_ask.js'
import { attrConflict } from './contradict.js'
import { buildSearchText, conflictPairExists, openConflict, openConflictAlert, promoteAutoClosedConflict, markConflictPending, settleConflictByVerdict } from './memory.js'
import { setMemorySearchOnly, strengthenMemory } from './memory_fields.js'
import { setMemoryFts } from './memory_fields.js'
import { hasNegation, isPositiveCompoundAt } from './negation.js'
import { reviseMemory, invalidateMemory, deleteMemoryByGate, disputeOpen } from './timeline.js'
import { isStalePair } from './stale_pair.js'
import { structureCandidates, judgePair, pairKey, appliedShouldBe, autoVerdicts } from './pair_judge.js'
import { markFactExpired } from './fact_store.js'
import { pickSuperseded } from './supersede_pick.js'
import { tx, getParam, model } from '../kernel.js'
// 2026-11-13：工作模式跳过窄门判定（它只写 shadow 事件，不影响记忆本身）。
import { isWorkMode } from './work_mode.js'

export const GATE = Object.freeze({
  MERGE: 0.92,
  MERGE_WITH_ENTITY: 0.80,
  CONFLICT: 0.50,
  MIN_LEN: 4,
})

const NOISE = /^(Time sampled|Approval prompts|##|\{|<)/

export function polarity(text) {
  return hasNegation(text, '不没别无取消换改') ? -1 : 1
}

function charSet(text) {
  return new Set(String(text || '').match(/[\u4e00-\u9fff]|[a-zA-Z0-9]/g) || [])
}

/** 字面相似度：字符集 Jaccard（没有向量时的替代）。 */
export function similarity(a, b) {
  const A = charSet(a)
  const B = charSet(b)
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const c of A) if (B.has(c)) inter++
  return inter / (A.size + B.size - inter)
}

/** 两句话里有没有一段 ≥4 字的公共片段（「喜欢喝美式咖啡」这种）。 */
/* 否定词：不/没/未/无/别。但「别」是两义的：
 *   「别的东西 / 别人 / 别处」里的 别 = 其他，不是否定；
 *   真的否定是「别去 / 别想」这种 别+动词。
 * 所以 别 后面跟这些字时不算否定词——否则「优化别的东西」会被当成否定句。
 */
const NEG_ONE = new Set([...'不没未无别'])
const NOT_NEG_AFTER_BIE = new Set([...'的人处样边个'])

/* 这类公共片段只是虚词尾巴：撞上了不代表在说同一件事。 */
const TAIL_NOISE = new Set(['的东西', '的时候', '的地方', '的事情', '的问题', '这样的', '一样的', '一个人'])

function isNegationAt(text, i) {
  const c = text[i]
  if (!c || !NEG_ONE.has(c)) return false
  // 「无误 / 无疑」这类正向否定式整块不算否定：确认无误 ≠ 否认
  if (isPositiveCompoundAt(text, i)) return false
  if (c === '别') {
    const next = text[i + 1] || ''
    if (!next || NOT_NEG_AFTER_BIE.has(next)) return false
  }
  return true
}

/** 公共片段前面 2 个字里有没有否定词（否定词本来就该贴在被否定的那截前面）。 */
function negationBefore(text, pos) {
  for (let k = 1; k <= 2; k++) {
    const i = pos - k
    if (i < 0) break
    if (isNegationAt(text, i)) return true
  }
  return false
}

/**
 * 判断两句话是不是「同一件事、但极性相反」。
 *
 * 不用「整句里有没有不」：那会把「不加糖」当成否定命题，把「喜欢咖啡，不加糖」和
 * 「不喜欢咖啡了」判成同极性。正确做法是看**共享片段前面**有没有否定词：
 *   「喜欢喝美式咖啡」 vs 「不喜欢喝美式咖啡」→ 一边有不、一边没有 → 翻转。
 *
 * 但共享片段太短时几乎必然是巧合（「…的东西」「…的时候」这种虚词尾巴），
 * 所以要求公共片段 ≥4 字，并且挡掉几个纯虚词尾巴：
 *   「快情绪…喜欢的东西」 vs「情绪…优化别的东西」只有「的东西」3 字 + 别（其他）
 *   不该被当成同一件事的两个相反说法。
 */
export function polarityFlip(a, b, minRun = 4) {
  const A = String(a || '')
  const B = String(b || '')
  const short = A.length <= B.length ? A : B
  const long = A.length <= B.length ? B : A
  if (!short || short.length < minRun) return false
  for (let n = Math.min(6, short.length); n >= minRun; n--) {
    for (let i = 0; i + n <= short.length; i++) {
      const run = short.slice(i, i + n)
      if (TAIL_NOISE.has(run)) continue
      const pos = long.indexOf(run)
      if (pos < 0) continue
      const negLong = negationBefore(long, pos)
      const negShort = negationBefore(short, i)
      if (negLong !== negShort) return true
    }
  }
  return false
}

/**
 * 判定一个候选该怎么写。
 * @param {{text:string, entity_id?:string|null, fact_key?:string|null, op?:string}} cand
 * @returns {{action:'new'|'merge'|'conflict'|'update'|'delete'|'drop', score:number, target?:object, reason?:string}}
 */
export function decideWrite(db, aid, cand = {}) {
  const text = String(cand.text || '').trim()
  const factKey = String(cand.fact_key || '').trim()
  // 明确的删除指令：找到同 key 的现行条目，交给 DELETE 分支
  if (String(cand.op || '') === 'delete') {
    if (!factKey) return { action: 'new', score: 0, reason: 'delete_no_key' }
    let row = null
    try {
      row = db.prepare(`SELECT * FROM memory_items WHERE agent_id=? AND fact_key=? AND status='active' AND invalid_at IS NULL ORDER BY created_at DESC LIMIT 1`).get(aid, factKey)
    } catch { row = null }
    return row ? { action: 'delete', score: 1, target: row } : { action: 'new', score: 0, reason: 'delete_no_target' }
  }
  if (text.length < GATE.MIN_LEN) return { action: 'drop', score: 0, reason: '太短' }
  if (NOISE.test(text)) return { action: 'drop', score: 0, reason: '运行时噪音' }

  let rows = []
  try {
    rows = db.prepare(`SELECT id,text,entity_id,weight FROM memory_items
      WHERE agent_id=? AND status='active' AND invalid_at IS NULL AND type IN ('fact','appraisal')
      ORDER BY created_at DESC LIMIT 200`).all(aid)
  } catch { rows = [] }

  let best = null
  for (const r of rows) {
    let s = similarity(text, r.text)
    const sameEntity = !!(cand.entity_id && r.entity_id && cand.entity_id === r.entity_id)
    if (sameEntity) s += 0.08
    if (s > 1) s = 1
    if (!best || s > best.score) best = { row: r, score: s, sameEntity }
  }
  if (!best) return { action: 'new', score: 0 }

  const mergeLine = best.sameEntity ? GATE.MERGE_WITH_ENTITY : GATE.MERGE
  // 同一件事、极性相反：先判矛盾再判合并（「不喜欢喝美式咖啡了」vs「喜欢喝美式咖啡，不加糖」）
  const flip = polarityFlip(text, best.row.text)
  if (flip) return { action: 'conflict', score: best.score, target: best.row }
  // 没有否定词、但同一骨架取了互斥的值（「咖啡是热的」vs「…是冰的」）也算
  const attr = attrConflict(text, best.row.text)
  if (attr) return { action: 'conflict', score: best.score, target: best.row, attr }
  if (best.score >= mergeLine) return { action: 'merge', score: best.score, target: best.row }
  // 同一个 fact_key：换了说法，还是同一件事 → 原地改写（旧句先留底，不能直接覆盖）
  if (factKey) {
    let row = null
    try {
      row = db.prepare(`SELECT * FROM memory_items WHERE agent_id=? AND fact_key=? AND status='active' AND invalid_at IS NULL ORDER BY created_at DESC LIMIT 1`).get(aid, factKey)
    } catch { row = null }
    if (row && String(row.text).trim() !== text) return { action: 'update', score: best.score, target: row }
  }
  if (best.score >= GATE.CONFLICT) {
    // 相近但没到合并线、极性也一样：可能是换了说法，也可能只是用词接近 → 新增
    return { action: 'new', score: best.score, target: best.row, reason: '相近但不确定' }
  }
  return { action: 'new', score: best.score, target: best.row }
}

/**
 * 原地改写：旧句先存进冷库（`<id>:hist:<version>`），再改正文。
 * 存根写不进去（槽位被占 / 老库）就整笔回滚、退回「新增一行」——宁可多一条，不能丢旧句。
 */
function commitUpdate(db, aid, target, cand, write) {
  const oldText = String(target.text || '')
  const ver = Number(target.version || 1)
  const histId = target.id + ':hist:' + ver
  const at = new Date().toISOString()
  const text = String(cand.text || '')
  const key = cand.fact_key || target.fact_key || null
  const searchText = buildSearchText(text, key, cand.terms)
  let ok = false
  try {
    tx(db, () => {
      const ins = db.prepare(`INSERT OR IGNORE INTO fact_archive(id,agent_id,memory_id,text,type,mark,fact_key,source,payload,created_at,feel_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
        histId, aid, histId, oldText, target.type || 'fact', 'normal', key,
        'update_history', JSON.stringify({ at, actor: 'gate' }), at,
        target.feel_id || null,
      )
      if (!Number(ins.changes)) throw new Error('hist_slot_taken')
      reviseMemory(db, aid, target.id, text, { textRef: histId, at, actor: 'gate' })
      setMemorySearchOnly(db, target.id, { key, searchText })
      try {
        setMemoryFts(db, target.id, searchText)
      } catch { /* 老库没有 FTS 就跳过 */ }
    })
    ok = true
  } catch { ok = false }
  if (ok) return { action: 'update', id: target.id, score: 1 }
  // 留底失败：不覆盖正文，退回新增
  const r = write(cand)
  return { action: 'new', id: r && r.id, score: 0, fallback: 'update_failed' }
}

/**
 * 内部落库逻辑：同步、不碰模型。
 * @param {(cand:{text:string,entity_id?:string|null})=>{id?:string}} write
 */
function applyWriteInner(db, aid, cand, write, opt = {}) {
  const d = decideWrite(db, aid, cand)
  if (d.action === 'drop') return { action: 'drop', reason: d.reason, score: d.score }

  // S4：时间顺序明确的「没做完 → 做好了」——只在门控判「冲突 / 新增」时看；
  // 合并、改写、删除走到各自的分支，别被取代逻辑抢走。
  // 默认只观测（记事件）；开关打开后才真的取代。
  try {
    const canReplace = d.action === 'conflict' || d.action === 'new'
    if (canReplace && d.target && isStalePair(d.target.text, cand.text)) {
      const mode = String(getParam(db, aid, 'memory.write.stale_supersede') || 'off')
      if (mode === 'on') {
        const r = write(cand)
        if (r && r.id) {
          const at = new Date().toISOString()
          invalidateMemory(db, aid, d.target.id, { at, reason: 'stale_supersede', causeId: r.id, actor: 'gate' })
          db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run('evt_' + Date.now().toString(36) + Math.random().toString(16).slice(2, 8), aid,
            'memory.stale_superseded', JSON.stringify({ old: d.target.id, by: r.id, via: 'gate' }), at)
          return { action: 'supersede', id: r.id, score: d.score, stale: true }
        }
      } else {
        // 只观测：把类型和分带上，阶段 F 的回放要拿它当样本。
        db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run('evt_' + Date.now().toString(36) + Math.random().toString(16).slice(2, 8), aid,
          'memory.stale_pair_seen', JSON.stringify({
            old: d.target.id, via: 'gate',
            targetType: d.target.type || null, score: d.score,
            oldText: String(d.target.text || '').slice(0, 80), newText: String(cand.text || '').slice(0, 80),
          }), new Date().toISOString())
      }
    }
  } catch { /* 检测失败不拦写入 */ }

  if (d.action === 'merge') {
    try {
      strengthenMemory(db, d.target.id, { delta: Number(opt.strengthen || 0.02) })
    } catch { /* 强化失败不影响判定 */ }
    return { action: 'merge', id: d.target.id, score: d.score }
  }
  if (d.action === 'update') return commitUpdate(db, aid, d.target, cand, write)
  if (d.action === 'delete') {
    deleteMemoryByGate(db, aid, d.target.id, { reason: 'gate', actor: 'gate' })
    return { action: 'delete', id: d.target.id, score: d.score }
  }

  const r = write(cand)
  if (d.action !== 'conflict') return { action: 'new', id: r && r.id, score: d.score }

  // addMemory 自己也可能判出同一条冲突：它已经开过案、排过问句了，就别重复开第二份
  if (r && r.conflict && r.conflict_id) {
    return { action: 'conflict', id: r.id, conflict_id: r.conflict_id, score: d.score, dedup: 'addMemory' }
  }

  // 这一对记忆之间已经开过案（开着的，或者你之前拍过板的）：别再开第二张卡。
  // 否则每抽到一个新说法就重新弹一张同样的冲突，判完还会再来。
  if (r && r.id && conflictPairExists(db, aid, d.target.id, r.id, { openOnly: true })) {
    return { action: 'new', id: r.id, score: d.score, dedup: 'existing-conflict' }
  }

  // 门控判了冲突，就必须落一条可追溯的冲突记录：
  // 不能让 addMemory 自己的相似度判定（可能更低、可能被「不加糖」这类词带偏）把它放过。
  const at = new Date().toISOString()
  const kind = d.attr ? 'attribute' : 'polarity'
  const evidence = JSON.stringify({
    similarity: d.score, via: 'gate', kind,
    attribute: d.attr || null,
    a_text: String(d.target.text || '').slice(0, 120), b_text: String(cand.text || '').slice(0, 120),
  }).slice(0, 800)
  // 同一对说法刚被 addMemory 记过一张「低风险·自动结案」的卡：翻它，别再开第二张。
  // 两张卡一开一关，后面排问句会被那张死卡骗过去（11-08 那对 get 冲突）。
  let cid = ''
  try { cid = promoteAutoClosedConflict(db, aid, { aId: d.target.id, bId: r.id, kind, evidence }) || '' } catch { cid = '' }
  const reused = !!cid
  if (!cid) cid = 'cfl_' + Date.now().toString(36) + Math.random().toString(16).slice(2, 8)
  // 先判后动（11-10）：字面规则只负责「挑出看起来像冲突的一对」，判死活交给判官。
  // 判之前什么都不动：不作废旧条、不开「等你拍板」的卡、不排问句——只留一条 pending。
  // 结论：取代 → 旧条收起来；补充/无关 → 两条都留；不确定 → 留在 pending 挂面板，不冒泡、不开口。
  const judgeOn = (() => { try { return String(getParam(db, aid, 'memory.conflict.judge') || 'on') !== 'off' } catch { return true } })()
  if (judgeOn) {
    try {
      if (reused) {
        markConflictPending(db, aid, { cid, evidence })
      } else {
        openConflict(db, aid, { id: cid, aId: d.target.id, bId: r.id, at, kind, evidence, escalation: 0, state: 'pending' })
      }
      db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run('evt_' + Date.now().toString(36) + Math.random().toString(16).slice(2, 8), aid,
        'memory.conflict.pending', JSON.stringify({ conflict_id: cid, a: d.target.id, b: r.id, via: 'gate', ...(reused ? { reused: true } : {}) }), at)
      const complete = typeof opt.complete === 'function' ? opt.complete : ((req) => model.complete(req))
      const newRow = r && r.id ? db.prepare('SELECT * FROM memory_items WHERE id=?').get(r.id) : null
      const oldRow = d.target
      if (newRow && oldRow) {
        const p = (async () => {
          const res = await judgePair({ db, aid, oldRow, newerRow: newRow, complete, timeoutMs: 20000, via: 'gate-conflict' })
          try { settleConflictByVerdict(db, aid, { cid, verdict: res.verdict, reason: res.reason, oldId: d.target.id }) } catch { /* 结案失败就留 pending */ }
        })().catch(() => { /* 判官崩了就当没判过 */ })
        judgeState.pending.add(p)
        p.finally(() => { judgeState.pending.delete(p) })
      }
    } catch { /* 排不进队列就留 pending，等夜里对账 */ }
    return { action: 'conflict', id: r && r.id, conflict_id: cid, score: d.score, pending: true, ...(reused ? { dedup: 'auto-closed-twin' } : {}) }
  }

  try {
    invalidateMemory(db, aid, d.target.id, { at, reason: 'conflict', causeId: r.id, actor: 'gate' })
    disputeOpen(db, aid, [d.target.id, r.id], cid, { at, actor: 'gate' })
    if (!reused) {
      openConflict(db, aid, {
        id: cid, aId: d.target.id, bId: r.id, at, kind, evidence, escalation: 0,
      })
    }
    db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run('evt_' + Date.now().toString(36) + Math.random().toString(16).slice(2, 8), aid,
      'memory.conflict', JSON.stringify({ conflict_id: cid, a: d.target.id, b: r.id, via: 'gate', ...(reused ? { reused: true } : {}) }), at)
    openConflictAlert(db, aid, at)
    // 开案之后真的开口问（跟 addMemory 共用同一个问句出口）；
    // attr 的 sentence_a 是候选（新），sentence_b 是旧条——按时间顺序摆
    askAboutConflict(db, aid, {
      cid, aId: d.target.id, bId: r.id,
      aText: (d.attr && d.attr.sentence_b) || d.target.text,
      bText: (d.attr && d.attr.sentence_a) || cand.text,
    })
  } catch { /* 记录失败也要把新的事实留下来 */ }
  return { action: 'conflict', id: r && r.id, conflict_id: cid, score: d.score, ...(reused ? { dedup: 'auto-closed-twin' } : {}) }
}

// ── 模型窄门调度（P4）──────────────────────────────────────
//
// 为什么异步：applyWrite 在抽取链上是同步的，不能因为一次模型调用（0.6–3s）
// 把整批抽取堵住。所以这里「先按规则落库，再排队判定」：
//   shadow（默认）——只写缓存与事件，不动记忆
//   on           ——判出取代才 async 作废旧条（窗口期几秒，可接受）
// 判不出来、超时、没模型：什么也不做，写入照旧。

const judgeState = { day: '', count: 0, lastAt: 0, pending: new Set(), seen: new Set() }

function judgeDayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}

function judgeMode(db, aid) {
  /* 事实库旧路径，已经停了（2026-11-22 主人定）：
     总闸不是 on 时这条旧门一律不判，连影子事件也不写。
     要恢复：把 memory.legacy.fact 改成 on。 */
  try {
    if (String(getParam(db, aid, 'memory.legacy.fact') || 'off') !== 'on') return 'off'
    if (String(getParam(db, aid, 'memory.judge.enable') || 'off') !== 'on') return 'off'
    const mode = String(getParam(db, aid, 'memory.judge.gate') || 'shadow')
    return mode === 'on' ? 'on' : mode === 'shadow' ? 'shadow' : 'off'
  } catch { return 'off' }
}

/** 还在跑的判定（测试里等它跑完再断言）。 */
export function pendingJudges() { return [...judgeState.pending] }
export async function flushJudges() { await Promise.allSettled([...judgeState.pending]) }
/** 只给测试：清掉进程内的节流状态。 */
export function resetJudgeState() {
  judgeState.day = ''
  judgeState.count = 0
  judgeState.lastAt = 0
  judgeState.seen.clear()
}

function maybeJudge(db, aid, cand, out, opt) {
  try {
    // 2026-11-13：面板开着「工作」时，窄门判定先不发——它落下的是 shadow 事件，
    // 不是记忆本身；日常模式下行为一个字节都不变。
    if (isWorkMode(db, aid)) return
    const mode = judgeMode(db, aid)
    if (mode === 'off') return
    if (!out || (out.action !== 'new' && out.action !== 'conflict') || !out.id) return

    const day = judgeDayKey()
    if (judgeState.day !== day) { judgeState.day = day; judgeState.count = 0; judgeState.seen.clear() }
    const max = Math.max(1, Number(getParam(db, aid, 'memory.judge.daily_max')) || 40)
    if (judgeState.count >= max) return
    const gap = Math.max(0, Number(getParam(db, aid, 'memory.judge.min_interval_ms')) || 0)
    if (judgeState.lastAt && Date.now() - judgeState.lastAt < gap) return

    const newRow = db.prepare('SELECT * FROM memory_items WHERE id=?').get(out.id)
    if (!newRow) return
    let cands = []
    try { cands = structureCandidates(db, aid, { newRow, limit: 3 }) } catch { return }
    // 只判「旧 → 新」；同刻或更晚的候选不归这次管。
    const pool = cands.filter((c) => String(c.row.created_at || '') < String(newRow.created_at || ''))
    if (!pool.length) return
    const target = pool[0]
    const key = pairKey(aid, target.row, newRow)
    if (judgeState.seen.has(key)) return
    judgeState.seen.add(key)
    judgeState.count++
    judgeState.lastAt = Date.now()

    const complete = typeof opt.complete === 'function' ? opt.complete : ((req) => model.complete(req))
    const timeoutMs = Math.max(200, Number(getParam(db, aid, 'memory.judge.timeout_ms')) || 3000)
    const evId = () => 'evt_' + Date.now().toString(36) + Math.random().toString(16).slice(2, 8)

    const p = (async () => {
      // v3：有界指认（从候选里选被否定的），替代自由四档。
      const jmode = String(getParam(db, aid, 'memory.judge.mode') || 'pair')
      if (jmode === 'pick') {
        const poolRows = pool.slice(0, 3).map((c) => c.row)
        const pr = await pickSuperseded({ oldCandidates: poolRows, newer: newRow, complete, timeoutMs })
        const pickedIds = pr.invalidate.map((k) => poolRows[k - 1] && poolRows[k - 1].id).filter(Boolean)
        try {
          db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(evId(), aid, 'memory.judge.pick', JSON.stringify({
            picked: pickedIds, skipped: pr.skipped, ok: pr.ok, raw: String(pr.raw || '').slice(0, 120),
            mode, ms: pr.ms,
          }).slice(0, 800), new Date().toISOString())
        } catch { /* 事件失败不影响 */ }
        if (mode === 'on' && pickedIds.length) {
          const at = new Date().toISOString()
          for (const id of pickedIds) {
            try { invalidateMemory(db, aid, id, { at, reason: 'pick_supersede', causeId: newRow.id, actor: 'gate' }) } catch { /* 单条失败不连累 */ }
          }
          try {
            db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(evId(), aid, 'memory.judge.superseded',
              JSON.stringify({ old: pickedIds, by: newRow.id, via: 'gate', kind: 'pick' }), at)
          } catch { /* ignore */ }
        }
        return
      }
      const r = await judgePair({ db, aid, oldRow: target.row, newerRow: newRow, complete, timeoutMs, via: 'gate' })
      try {
        db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(evId(), aid, 'memory.judge.gate', JSON.stringify({
          old: target.row.id, by: newRow.id, verdict: r.verdict, reason: r.reason,
          mode, cached: !!r.cached, ms: r.ms,
        }).slice(0, 800), new Date().toISOString())
      } catch { /* 事件失败不影响 */ }

      let invalidated = 0
      // 2026-12-10（P1-4）：允许自动改状态的路由白名单决定，默认只有 supersede；
      // conflict 永远进不来（矛盾只登记，见 pair_judge.autoVerdicts）。
      let auto = ['supersede']
      try { auto = autoVerdicts(getParam(db, aid, 'memory.facts.auto')) } catch { auto = ['supersede'] }
      if (mode === 'on' && auto.includes(r.verdict)) {
        try {
          const at = new Date().toISOString()
          const res = invalidateMemory(db, aid, target.row.id, {
            at, reason: 'judge_supersede', causeId: newRow.id, supersededBy: newRow.id, actor: 'gate',
          })
          invalidated = Number(res && res.changes) || 0
          if (invalidated) {
            // Graphiti 四轴：旧条在记忆层被封的同时，事实结构层记「系统何时标失效」。
            try { markFactExpired(db, target.row.id, { at }) } catch { /* 结构表不在就算了 */ }
            db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(evId(), aid, 'memory.judge.superseded',
              JSON.stringify({ old: target.row.id, by: newRow.id, via: 'gate' }), at)
          }
        } catch { /* 作废失败就别动它 */ }
      }
      try {
        // 2026-12-10（W8-2）：applied 不再只看 mode+verdict——旧条没真封、superseded_by 没落，就不许写 1。
        const applied = appliedShouldBe({ mode, verdict: r.verdict, invalidated, supersededBy: newRow.id })
        db.prepare('UPDATE memory_pair_judge SET applied=? WHERE pair_key=?')
          .run(applied ? 1 : 0, key)
      } catch { /* 没缓存表就算了 */ }
    })().catch(() => {})
    judgeState.pending.add(p)
    p.finally(() => { judgeState.pending.delete(p) })
  } catch { /* 判定失败不拦写入 */ }
}

/**
 * 按判定落库（对外入口）。同步部分与改造前完全一致；
 * 模型判定在后台排队，默认 shadow 不动任何记忆。
 * @param {(cand:{text:string,entity_id?:string|null})=>{id?:string}} write
 */
export function applyWrite(db, aid, cand, write, opt = {}) {
  const out = applyWriteInner(db, aid, cand, write, opt)
  maybeJudge(db, aid, cand, out, opt)
  return out
}
