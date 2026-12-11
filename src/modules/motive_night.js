/**
 * W9 夜间动机步（shadow，2026-12-11）。
 *
 * 一天总结后动机 → 切块（软刀）→ 起名（14B）→ 挂枝（枝挂接）→ 写 motive_blocks / motive_leaves。
 * 口径：`docs/功能/7-记忆统一-v2-主线/计划-W9-动工准备-2026-12-11.md` §3。
 * 四层 / 软刀 / 枝挂接 / 补全四份定稿不动；开关 `motive.four`：off 整步 skipped，shadow/on 才跑。
 *
 * 外部对照抄来的五条：
 *   - 索引身份（HippoRAG）：向量模型与维度写 flags + pipeline_runs.detail
 *   - 只追加（Mem0）：叶只写 source='live'，不覆盖旧行
 *   - 逐句向量一天只算一次 + 切点自检（LangChain/LlamaIndex 语义切块）
 *   - 模型只做选择题（ClusterLLM）：起名 temperature 0、JSON、不许自由发挥
 *   - margin 兜零散（增量分类）：top1-top2 太近记下来（认前只记不判）
 */
import { getFlag, setFlag } from '../kernel.js'
import { now } from '../db.js'
import { gatewayEmbed, gatewayChat } from './local_gateway.js'
import { BLOCK } from './queue_policy.js'
import { distance, targetBlocks, cutK, hac, namePrompt, parseName, normalize } from './softknife.js'
import { motiveMode, ensureMotiveSeeds } from './motive_tree.js'
import { resolveSwitch } from './switch_read.js'
import { bigramJaccard } from './pair_judge.js'

const STEP = 'motive-night'
const MARGIN = 0.05
const THRESHOLD = 0.55

const nid = (p) => p + Date.now().toString(36) + Math.random().toString(16).slice(2, 6)

/** 余弦（任一为零向量给 0）。 */
export function cos(a, b) {
  let s = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
  if (!na || !nb) return 0
  return s / Math.sqrt(na * nb)
}

/** 一组向量的均值。 */
export function meanVec(vecs) {
  if (!vecs.length) return []
  const d = vecs[0].length
  const m = new Array(d).fill(0)
  for (const v of vecs) for (let i = 0; i < d; i++) m[i] += v[i] / vecs.length
  return m
}

/** 散度：句向量到自身均值的余弦均值（1 = 全同向）。 */
export function spreadOf(vecs) {
  if (!vecs.length) return 0
  const m = meanVec(vecs)
  let s = 0
  for (const v of vecs) s += cos(v, m)
  return s / vecs.length
}

/**
 * 句子像：块内每句 vs 枝内每句取最大，正反各算一遍，两边取小（枝挂接定稿 §二-1）。
 * 枝里没有句向量 → 0（新枝只能跟空枝比，自然不挂）。
 */
export function sentenceSim(blockVecs, branchVecs) {
  if (!blockVecs.length || !branchVecs.length) return 0
  const one = (xs, ys) => {
    let s = 0
    for (const x of xs) {
      let best = 0
      for (const y of ys) {
        const c = cos(x, y)
        if (c > best) best = c
      }
      s += best
    }
    return s / xs.length
  }
  return Math.min(one(blockVecs, branchVecs), one(branchVecs, blockVecs))
}

/**
 * 一条枝的分数：0.4 句子 + 0.4 疏密 + 0.2 名字。
 * 疏密是 W9 的落地近似（八个方向未定，见计划 §3.4/§6）：
 *   1 - |块散度 - 枝散度| / max(块散度, 枝散度)；空枝给 0。
 */
export function scoreOne({ blockVecs, blockName, branch }) {
  const bv = Array.isArray(branch.leafVecs) ? branch.leafVecs : []
  const sim = sentenceSim(blockVecs, bv)
  const bs = spreadOf(blockVecs)
  const brs = spreadOf(bv)
  const name = bigramJaccard(String(blockName || ''), String(branch.name || ''))
  let disp = 0
  if (bv.length) {
    const mx = Math.max(bs, brs)
    disp = mx ? Math.max(0, 1 - Math.abs(bs - brs) / mx) : 0
  }
  return { sim, disp, name, score: 0.4 * sim + 0.4 * disp + 0.2 * name }
}

/** 解析枝的叶向量（motive_leaves.vec 是 JSON 数组）。 */
function parseVec(raw) {
  if (!raw) return null
  try {
    const v = JSON.parse(String(raw))
    return Array.isArray(v) && v.length ? v : null
  } catch { return null }
}

function optsForce(opt) { return opt && opt.enforceMargin === true }

/**
 * 选枝（定稿：主干先定位、判错兜一次；≥0.55 挂，否则新立）。
 * 返回 { kind:'branch'|'new'|'misc', branch, trunk, top1, top2, scores, margin }。
 * margin 只做观测；`opt.enforceMargin` 为真时才把 margin 太近的归零散（待主人认，默认关）。
 */
export function pickBranch({ blockVecs, blockName, branches, trunks, opt = {} }) {
  const scored = branches.map((b) => ({ branch: b, ...scoreOne({ blockVecs, blockName, branch: b }) }))
  scored.sort((a, b) => b.score - a.score)
  const top1 = scored[0] || null
  const top2 = scored[1] || null
  const trunkPlans = []
  for (const tr of trunks) {
    const list = scored.filter((s) => s.branch.trunk_id === tr.id)
    if (list.length) trunkPlans.push({ trunk: tr, top: list[0] })
  }
  trunkPlans.sort((a, b) => b.top.score - a.top.score)
  const cur = trunkPlans[0] || null
  let pick = trunkPlans.find((t) => t.top.score >= THRESHOLD) || null
  if (!pick && cur && cur.top.score < THRESHOLD) {
    // 主干判错兜一次：只在「首选主干下所有枝都不够」时试次高主干。
    const second = trunkPlans.find((t) => t !== cur && t.top.score >= THRESHOLD) || null
    pick = second
  }
  const margin = top1 && top2 ? top1.score - top2.score : (top1 ? top1.score : 0)
  if (optsForce(opt) && pick && margin < MARGIN) {
    return { kind: 'misc', branch: null, trunk: pick.trunk, top1, top2, scores: scored, margin }
  }
  if (pick) return { kind: 'branch', branch: pick.top.branch, trunk: pick.trunk, top1, top2, scores: scored, margin }
  if (!cur) return { kind: 'misc', branch: null, trunk: null, top1, top2, scores: scored, margin }
  return { kind: 'new', branch: null, trunk: cur.trunk, top1, top2, scores: scored, margin }
}

/** 取当天入料：总结后动机（去重、按 at）。 */
export function loadMaterials(db, aid, day) {
  const rows = db.prepare(
    `SELECT id, at, conversation_id, motive FROM affair_rows WHERE agent_id=? AND day=? AND motive<>'' ORDER BY at`,
  ).all(aid, day)
  const seen = new Set()
  const items = []
  for (const r of rows) {
    const t = String(r.motive || '').trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    items.push({ text: t, affairRowId: r.id, at: String(r.at || ''), conv: String(r.conversation_id || '') })
  }
  return items
}

/** 轮内动机：同会话、提交时间不晚于这条事行 at 的最近一版 plan.motive。 */
export function innerMotives(db, aid, day, items) {
  const plans = db.prepare(
    `SELECT turn_id, motive, submitted_at, conversation_id FROM plan WHERE agent_id=? AND substr(submitted_at,1,10)=? AND motive<>'' ORDER BY submitted_at`,
  ).all(aid, day)
  const byConv = new Map()
  for (const p of plans) {
    const k = String(p.conversation_id || '')
    if (!byConv.has(k)) byConv.set(k, [])
    byConv.get(k).push(p)
  }
  return items.map((it) => {
    const list = byConv.get(it.conv) || []
    let best = null
    for (const p of list) {
      if (String(p.submitted_at) <= it.at) best = p
      else break
    }
    return best ? { text: String(best.motive), turnId: String(best.turn_id || '') } : { text: '', turnId: '' }
  })
}

/** 起名：模型只回 JSON；空名字用块首句前 12 字兜底（枝挂接 §二-3）。 */
export function fallbackName(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 12)
}

function event(db, aid, type, payload) {
  try {
    db.prepare('INSERT INTO events(id,agent_id,type,payload,created_at) VALUES(?,?,?,?,?)')
      .run(nid('ev_'), aid, type, JSON.stringify(payload || {}).slice(0, 800), now())
  } catch { /* 记账失败不拖垮夜巡 */ }
}

/** 最近两天（不含当天）的 misc 占比，用于「连续三天 >60%」告警。 */
function recentMiscRatios(db, aid, day) {
  try {
    const rows = db.prepare(
      `SELECT detail FROM pipeline_runs WHERE agent_id=? AND day<? AND step=? AND ok=1 ORDER BY day DESC LIMIT 2`,
    ).all(aid, day, STEP)
    return rows.map((r) => {
      try {
        const d = JSON.parse(String(r.detail || '{}'))
        return d && d.blocks ? Number(d.misc || 0) / Number(d.blocks) : null
      } catch { return null }
    }).filter((x) => x != null)
  } catch { return [] }
}

/**
 * 主步：切块 → 起名 → 挂枝 → 写库。opt.embed / opt.nameChat 供测试注入假模型。
 * @returns {Promise<{ok:boolean, skipped?:string, blocks?:number, branched?:number, misc?:number, reason?:string}>}
 */
export async function runMotiveNight(db, aid, day, opt = {}) {
  const mode = motiveMode(db, aid)
  if (mode === 'off') return { ok: true, skipped: 'off', mode }
  if (!opt.force) {
    try {
      const done = db.prepare(`SELECT 1 FROM pipeline_runs WHERE agent_id=? AND day=? AND step=? AND ok=1`).get(aid, day, STEP)
      if (done) return { ok: true, skipped: 'done', mode }
    } catch { /* 没账本表就照跑 */ }
  }

  const t0 = Date.now()
  let detail = null
  try {
    ensureMotiveSeeds(db, aid)
    // P3（2026-12-11）：先把 14 天没新叶的 open 枝封口，再开始今天（封口枝不接新块）。
    try { sealIdleBranches(db, aid, day) } catch { /* 封口失败不拖夜巡 */ }
    const items = loadMaterials(db, aid, day)
    if (!items.length) {
      detail = { skipped: 'no-data', mode }
      record(db, aid, day, true, detail, Date.now() - t0)
      return { ok: true, skipped: 'no-data', mode, ...detail }
    }

    const embed = typeof opt.embed === 'function'
      ? opt.embed
      : (texts) => gatewayEmbed(db, texts, { block: BLOCK.night, label: 'embed:motive', timeoutMs: 60000 })
    const vecs = await embed(items.map((x) => x.text))
    if (!Array.isArray(vecs) || vecs.length !== items.length) throw new Error('embed 条数不对：' + (vecs && vecs.length) + '/' + items.length)
    const dim = vecs[0] ? vecs[0].length : 0
    // [抄自 HippoRAG] 索引身份：换模型/维度不许拿旧向量比（第一次跑落一笔）。
    const savedDim = Number(getFlag(db, 'motive.vec.dim') || 0)
    if (savedDim && dim && savedDim !== dim) throw new Error(`向量维度变了：${savedDim}→${dim}`)
    if (!savedDim && dim) { try { setFlag(db, 'motive.vec.dim', String(dim)) } catch { /* 下次再落 */ } }

    const inners = innerMotives(db, aid, day, items)
    let innerVecs = new Array(items.length).fill(null)
    if (inners.some((x) => x.text)) {
      const iv = await embed(inners.map((x) => x.text || ''))
      if (Array.isArray(iv) && iv.length === items.length) innerVecs = iv
    }

    const D = distance(items.map((it, i) => ({ vec: vecs[i], inner: innerVecs[i] })), 0.75)
    const K = cutK(D, targetBlocks(items.length))
    const blocks = hac(D, K)

    const nameChat = typeof opt.nameChat === 'function'
      ? opt.nameChat
      : (req) => gatewayChat(db, { ...req, label: 'batch:softknife-name' })
    const branches = loadBranches(db, aid)
    const trunks = loadTrunks(db)
    const miscId = `br_${aid}_misc`
    const oldNames = new Map()
    try {
      for (const b of db.prepare(`SELECT no, name FROM motive_blocks WHERE agent_id=? AND day=?`).all(aid, day)) oldNames.set(Number(b.no), String(b.name || ''))
    } catch { /* 首次跑没有旧块 */ }

    const results = []
    for (let no = 0; no < blocks.length; no++) {
      const idx = blocks[no]
      const texts = idx.map((j) => items[j].text)
      const innersForBlock = idx.map((j) => inners[j].text).filter(Boolean)
      let name = ''
      let motive = ''
      try {
        const p = namePrompt(texts, innersForBlock)
        const res = await nameChat({ system: p.system, text: p.text, maxTokens: 800, temperature: 0, format: 'json' })
        const parsed = parseName(res && res.text)
        name = parsed.name
        motive = parsed.motive
      } catch { /* 起名失败走兜底 */ }
      if (!name) name = fallbackName(texts[0])
      const blockVecs = idx.map((j) => vecs[j])
      const pick = pickBranch({ blockVecs, blockName: name, branches, trunks: trunks.length ? trunks : [{ id: 'trunk_misc', name: '零散' }], opt })
      results.push({ no, idx, texts, name, motive, blockVecs, pick })
    }

    // 写库：块 + 叶 + 枝（幂等：固定 id，重跑同 id 不重复）。
    const stamp = now()
    let branched = 0
    let miscN = 0
    let scoreSum = 0
    let suspect = 0
    let marginN = 0
    let nameVary = 0
    // 叶子对不上当天的事：off 不查照写；shadow 照写并记账；on 不写。
    let anchorRej = 0
    const anchorMode = resolveSwitch(db, aid, 'motive.anchor.check', ['off', 'shadow', 'on'], 'shadow')
    for (const r of results) {
      if (oldNames.has(r.no) && oldNames.get(r.no) !== r.name) nameVary++
      let branchId = null
      if (r.pick.kind === 'branch') { branchId = r.pick.branch.id; branched++; scoreSum += r.pick.top1.score }
      else if (r.pick.kind === 'misc') { branchId = miscId; miscN++ }
      else {
        // 新立一根：挂到选中主干下（没有主干就零散）。
        const trunkId = r.pick.trunk ? r.pick.trunk.id : 'trunk_misc'
        const id = `br_${aid}_n${Date.now().toString(36)}${r.no}`
        const vec = JSON.stringify(normalize(meanVec(r.blockVecs)))
        db.prepare(`INSERT OR IGNORE INTO motive_branches(id,agent_id,trunk_id,name,source,created_at,last_at,days,leaf_count,status,vec)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, aid, trunkId, r.name, 'nightly', stamp, stamp, 1, r.idx.length, 'open', vec)
        branchId = id
        branched++
      }
      if (r.pick.margin >= 0 && r.pick.margin < MARGIN) marginN++

      const blockId = `mb_${aid}_${day}_${r.no}`
      db.prepare(`INSERT INTO motive_blocks(id,agent_id,day,no,name,leaf_ids,branch_id,created_at) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, leaf_ids=excluded.leaf_ids, branch_id=excluded.branch_id`)
        .run(blockId, aid, day, r.no, r.name, JSON.stringify(r.idx), branchId, stamp)
      for (let i = 0; i < r.idx.length; i++) {
        const j = r.idx[i]
        const a = anchorOk(db, aid, day, { affairRowId: items[j].affairRowId, turnId: inners[j].turnId })
        if (!a.ok) {
          if (anchorMode !== 'off') anchorRej++
          if (anchorMode === 'on') continue
        }
        const leafId = `ml_${aid}_${day}_${r.no}_${i}`
        db.prepare(`INSERT OR IGNORE INTO motive_leaves(id,agent_id,branch_id,day,kind,text,turn_id,affair_row_id,at,created_at,source,why,vec)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          leafId, aid, branchId, day, 'motive', items[j].text, inners[j].turnId || null, items[j].affairRowId, items[j].at, stamp, 'live', r.motive || null, JSON.stringify(vecs[j]),
        )
      }
      // 枝账：叶数累加；「跨了几天」按天只 +1（同一天多块不算多天）。
      if (branchId) {
        try {
          const old = db.prepare('SELECT last_at FROM motive_branches WHERE agent_id=? AND id=?').get(aid, branchId)
          const sameDay = old && String(old.last_at || '').slice(0, 10) === day
          db.prepare(`UPDATE motive_branches SET last_at=?, leaf_count=COALESCE(leaf_count,0)+?, days=COALESCE(days,0)+? WHERE agent_id=? AND id=?`)
            .run(stamp, r.idx.length, sameDay ? 0 : 1, aid, branchId)
        } catch { /* 账没更新不影响主流程 */ }
      }
    }

    // 切点自检 [抄自 LangChain/LlamaIndex]：切点两边反而很像 → 记一笔，只记不硬改。
    for (let b = 1; b < blocks.length; b++) {
      const prev = blocks[b - 1][blocks[b - 1].length - 1]
      const cur = blocks[b][0]
      if (cos(vecs[prev], vecs[cur]) > 0.9) suspect++
    }
    if (suspect > 0) event(db, aid, 'motive.cut.suspect', { day, suspect, blocks: blocks.length })

    const miscRatio = blocks.length ? miscN / blocks.length : 0
    const recent = recentMiscRatios(db, aid, day)
    if (miscRatio > 0.6 && recent.length >= 2 && recent.every((x) => x > 0.6)) {
      event(db, aid, 'motive.misc.fail', { day, misc: miscN, blocks: blocks.length })
    }

    detail = {
      mode, n: items.length, K, blocks: blocks.length, branched, misc: miscN,
      score_avg: results.length ? Number((scoreSum / Math.max(1, branched)).toFixed(3)) : 0,
      suspect, margin_near: marginN, name_vary: nameVary, dim, anchor_rej: anchorRej,
    }
    record(db, aid, day, true, detail, Date.now() - t0)
    event(db, aid, 'motive.nightly.run', { day, ...detail })
    return { ok: true, ...detail, day }
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 200)
    record(db, aid, day, false, { mode, error: msg }, Date.now() - t0)
    return { ok: false, reason: 'error', error: msg, day }
  }
}

/** P3：14 天没新叶的 open 枝封口（不自动解封，解封手工把 sealed_at 置空）。 */
export function sealIdleBranches(db, aid, day, days = 14) {
  try {
    const cut = new Date(Date.parse(day + 'T00:00:00Z') - days * 86400000).toISOString()
    const rows = db.prepare(`SELECT id FROM motive_branches WHERE agent_id=? AND status='open' AND sealed_at IS NULL AND last_at < ?`).all(aid, cut)
    for (const r of rows) {
      db.prepare(`UPDATE motive_branches SET sealed_at=?, sealed_why='idle-14d' WHERE agent_id=? AND id=?`).run(now(), aid, r.id)
      event(db, aid, 'motive.branch.seal', { day, branch: r.id })
    }
    return rows.length
  } catch { return 0 }
}

/** P5：叶必须锚到当天的活（affair 行或 chat turn）；都对不上就不算锚。 */
export function anchorOk(db, aid, day, { affairRowId = null, turnId = null } = {}) {
  try {
    if (affairRowId) {
      const r = db.prepare('SELECT 1 FROM affair_rows WHERE agent_id=? AND day=? AND id=?').get(aid, day, affairRowId)
      if (r) return { ok: true, via: 'affair' }
    }
  } catch { /* 表/列缺就跳过 */ }
  try {
    if (turnId) {
      const r = db.prepare('SELECT 1 FROM chat_turns WHERE turn_id=?').get(turnId)
      if (r) return { ok: true, via: 'turn' }
    }
  } catch { /* 表/列缺就跳过 */ }
  return { ok: false }
}

function record(db, aid, day, ok, detail, ms) {
  try {
    db.prepare(`INSERT INTO pipeline_runs(id,agent_id,day,step,ok,failed,ms,at,detail) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(nid('pr_'), aid, day, STEP, ok ? 1 : 0, ok ? 0 : 1, ms, now(), JSON.stringify(detail).slice(0, 1000))
  } catch { /* 记账失败不拖垮夜巡 */ }
  if (!ok) event(db, aid, 'motive.nightly.fail', detail)
}

/** 读库里的枝（含叶子向量）。 */
export function loadBranches(db, aid) {
  const branches = db.prepare(`SELECT id, trunk_id, name, vec FROM motive_branches WHERE agent_id=? AND status='open'`).all(aid)
  const leaves = db.prepare(`SELECT branch_id, vec FROM motive_leaves WHERE agent_id=? AND vec IS NOT NULL`).all(aid)
  const byBranch = new Map()
  for (const l of leaves) {
    const v = parseVec(l.vec)
    if (!v) continue
    if (!byBranch.has(l.branch_id)) byBranch.set(l.branch_id, [])
    byBranch.get(l.branch_id).push(v)
  }
  return branches.map((b) => ({ ...b, leafVecs: byBranch.get(b.id) || [] }))
}

/** 读主干清单（八根 + 零散）。 */
export function loadTrunks(db) {
  try {
    return db.prepare('SELECT id, name FROM motive_trunks ORDER BY ord').all()
  } catch { return [] }
}
