/**
 * W10 动机读口「这一阵」（2026-12-11）。
 *
 * 口径：`docs/功能/7-记忆统一-v2-主线/设计-W10-动机读口-2026-12-11.md`。
 * 核心：**不常驻**。只有「你这句话点到某根枝」或「夜里真变了（新枝/封口）」时，
 * 才出一行，且一天最多一次；0 模型、0 延迟（纯 SQL + 2-gram）。
 *
 * 排序借 Generative Agents 检索的权重（代码里 gw = [0.5, 3, 2]）：
 *   相关 3（名字/叶子词面覆盖）> 重要 2（今天动几次）> 新近 0.5。
 * 对外部做的是「相关优先」这一条，不是把它的向量检索搬进来。
 */
import { getFlag, setFlag } from '../kernel.js'
import { getParam } from '../kernel.js'
import { localDay, now } from '../db.js'
import { motiveMode } from './motive_tree.js'
import { resolveSwitch } from './switch_read.js'

const REL_MIN = 0.5
const LEAF_HIT_MIN = 2
const MAX_CHARS = 25
const RECENT_LEAFS = 3

const nid = (p) => p + Date.now().toString(36) + Math.random().toString(16).slice(2, 6)

/** 去掉空白和常见标点，供 2-gram 用。 */
export function cleanText(s) {
  return String(s || '').replace(/[\s，。！？、；：“”‘’（）()《》【】\[\]{}…—\-·]+/g, '')
}

/** 名字被这句话覆盖多少：名字的 2-gram 有多少出现在 query 里。 */
export function bigramCover(query, name) {
  const q = cleanText(query)
  const n = cleanText(name)
  if (q.length < 2 || n.length < 2) return 0
  const qg = new Set()
  for (let i = 0; i + 2 <= q.length; i++) qg.add(q.slice(i, i + 2))
  let hit = 0
  let total = 0
  for (let i = 0; i + 2 <= n.length; i++) {
    total++
    if (qg.has(n.slice(i, i + 2))) hit++
  }
  return total ? hit / total : 0
}

/** query 与一段文字有几个 2-gram 重合。 */
export function gramsHit(query, text) {
  const q = cleanText(query)
  const t = cleanText(text)
  if (q.length < 2 || t.length < 2) return 0
  const tg = new Set()
  for (let i = 0; i + 2 <= t.length; i++) tg.add(t.slice(i, i + 2))
  let hit = 0
  for (let i = 0; i + 2 <= q.length; i++) if (tg.has(q.slice(i, i + 2))) hit++
  return hit
}

/** 截到 ≤25 字：先收枝名，保住「这一阵：」「第 N 天，今天动了 K 次」。 */
export function truncateLine(prefix, name, tail) {
  const fixed = String(prefix || '') + String(tail || '')
  const room = MAX_CHARS - cleanText(fixed).length
  const n = String(name || '')
  if (cleanText(n).length <= room) return fixed.replace('{}', n)
  // 收名字到刚好放得下
  let cut = ''
  for (const ch of n) {
    if (cleanText(cut + ch).length > Math.max(0, room - 1)) break
    cut += ch
  }
  return fixed.replace('{}', cut + '…')
}

/** 今天叶数 / 最近动过 / 枝名 / 向量（不用，留扩展）。 */
function branchStats(db, aid, day) {
  const rows = db.prepare(
    `SELECT b.id, b.trunk_id, b.name, b.last_at, b.created_at, b.sealed_at,
            (SELECT COUNT(*) FROM motive_leaves l WHERE l.agent_id=b.agent_id AND l.day=? AND l.branch_id=b.id) AS day_leaves
       FROM motive_branches b WHERE b.agent_id=? AND b.status='open'`,
  ).all(day, aid)
  return rows
}

function recentLeaves(db, aid, branchId, n = RECENT_LEAFS) {
  try {
    return db.prepare(`SELECT text FROM motive_leaves WHERE agent_id=? AND branch_id=? ORDER BY at DESC LIMIT ?`).all(aid, branchId, n)
  } catch { return [] }
}

function newestBranch(db, aid, day) {
  try {
    return db.prepare(`SELECT id, name FROM motive_branches WHERE agent_id=? AND created_at LIKE ? ORDER BY created_at DESC LIMIT 1`).get(aid, day + '%') || null
  } catch { return null }
}

function sealedToday(db, aid, day) {
  try {
    return db.prepare(`SELECT id, name FROM motive_branches WHERE agent_id=? AND sealed_at LIKE ? ORDER BY sealed_at DESC LIMIT 1`).get(aid, day + '%') || null
  } catch { return null }
}

/**
 * 算这一行。返回 null（不出现）或 { line, trigger:'hit'|'change', branch, shadow }。
 * 副作用：写 `motive.read` 事件、写当天冷却 flag。开关 `motive.four` off 直接 null。
 */
export function pickMotiveLine(db, aid, day, opt = {}) {
  const query = String(opt.query || '')
  const mode = motiveMode(db, aid)
  if (mode === 'off') return null
  const readOn = String(getParam(db, aid, 'motive.four.read') || 'off') === 'on'
  const coolKey = `motive.read.${aid}.${day}`
  let shown = []
  try {
    const raw = getFlag(db, coolKey)
    if (raw) {
      const a = JSON.parse(String(raw))
      if (Array.isArray(a)) shown = a.map(String)
    }
  } catch { /* 旧格式/坏值当没出过 */ }

  const branches = branchStats(db, aid, day).filter((b) => {
    if (b.sealed_at) return false
    if (!b.last_at) return false
    const age = (Date.now() - Date.parse(b.last_at)) / 86400000
    return age < 14
  })

  const maxDay = Math.max(1, ...branches.map((b) => Number(b.day_leaves) || 0))
  const scored = branches.map((b) => {
    const leafs = recentLeaves(db, aid, b.id)
    const cover = bigramCover(query, b.name)
    let leafHit = 0
    for (const l of leafs) if (gramsHit(query, l.text) >= LEAF_HIT_MIN) leafHit++
    const rel = Math.max(cover, leafHit >= 1 ? 0.5 : 0)
    const imp = (Number(b.day_leaves) || 0) / maxDay
    const ageDays = b.last_at ? (Date.now() - Date.parse(b.last_at)) / 86400000 : 99
    const rec = 1 / (1 + Math.max(0, ageDays))
    return { b, rel, imp, rec, score: 3 * rel + 2 * imp + 0.5 * rec }
  }).sort((a, b) => b.score - a.score)
  // P4：优先「这一版计划接的枝」（plan.line_id）；没有再用词面相关。
  let planLine = null
  try {
    const pr = db.prepare(`SELECT line_id FROM plan WHERE agent_id=? AND substr(submitted_at,1,10)=? AND line_id IS NOT NULL ORDER BY submitted_at DESC LIMIT 1`).get(aid, day)
    planLine = pr && pr.line_id ? String(pr.line_id) : null
  } catch { /* 老库没列 */ }
  const planPick = planLine ? (scored.find((s) => s.b.id === String(planLine) && !shown.includes(s.b.id)) || null) : null
  // 冷却按「枝」：同一根枝一天只说一次；一天里提到不同的枝，各能接住一次。
  const best = planPick || scored.find((s) => s.rel >= REL_MIN && !shown.includes(s.b.id)) || null

  let trigger = null
  let branch = null
  if (best && (planPick || best.rel >= REL_MIN)) {
    trigger = 'hit'
    branch = best.b
  } else {
    const fresh = newestBranch(db, aid, day)
    const sealed = sealedToday(db, aid, day)
    if (fresh && !shown.includes(fresh.id)) { trigger = 'change'; branch = fresh }
    else if (sealed && !shown.includes(sealed.id)) { trigger = 'change'; branch = sealed }
  }
  if (!branch) return null

  const score = trigger === 'hit' && best ? best.score : 3 * 0.6
  const firstDay = (() => {
    try {
      const r = db.prepare(`SELECT MIN(day) d FROM motive_blocks WHERE agent_id=? AND branch_id=? AND branch_id IS NOT NULL`).get(aid, branch.id)
      return r && r.d ? r.d : day
    } catch { return day }
  })()
  const nDays = Math.max(1, Math.round((Date.parse(day) - Date.parse(firstDay)) / 86400000) + 1)
  // P4：两行开关（默认 off，保持旧的一行）；开则「现在 / 往上」各一行。
  const twoLine = resolveSwitch(db, aid, 'motive.read.twoLine', ['off', 'on'], 'off') === 'on'
  let line
  let parent = ''
  if (trigger === 'hit') {
    parent = parentOf(db, aid, branch.id)
    if (twoLine) {
      const l1 = cutTo(`现在：${branch.name}（第 ${nDays} 天）`, MAX_CHARS)
      const l2 = parent ? cutTo(`往上：${parent}`, MAX_CHARS) : ''
      line = l2 ? l1 + '\n' + l2 : l1
    } else {
      line = truncateLine(`这一阵：{}（第 ${nDays} 天，今天动了 ${Number(branch.day_leaves) || 0} 次）`, branch.name, '')
    }
  } else {
    line = cutTo(`${triggerNameTag(db, aid, day, branch)}`, MAX_CHARS)
  }
  if (!line || cleanText(line).length === 0) return null

  // shadow / on 都由子开关决定是否进提示词；这里只记账 + 按枝冷却。
  try {
    setFlag(db, coolKey, JSON.stringify([...new Set([...shown, String(branch.id)])]))
    db.prepare('INSERT INTO events(id,agent_id,type,payload,created_at) VALUES(?,?,?,?,?)')
      .run(nid('ev_'), aid, 'motive.read', JSON.stringify({
        day, trigger, line, branch: branch.id, parent, planLine, score: Number(score.toFixed(3)),
        chars: String(line).length, mode, readOn, stage: 'read',
      }), now())
  } catch { /* 记账失败不影响出不出 */ }
  return { line, trigger, branch: branch.id, parent, planLine, enabled: readOn, shadow: mode === 'shadow' }
}

function triggerNameTag(db, aid, day, branch) {
  try {
    const fresh = db.prepare(`SELECT 1 FROM motive_branches WHERE id=? AND created_at LIKE ?`).get(branch.id, day + '%')
    if (fresh) return `新枝：${branch.name}`
  } catch { /* 下面当封口 */ }
  return `这根收口了：${branch.name}`
}

/** 整串截到 max 字（保留开头；超了以 … 收尾）。 */
export function cutTo(s, max) {
  const t = String(s || '')
  if (t.length <= max) return t
  return t.slice(0, Math.max(0, max - 1)) + '…'
}

/** P2/P4：往上只走一跳——先看枝对枝的 main 父边，没有就回主干名。 */
export function parentOf(db, aid, branchId) {
  try {
    const e = db.prepare(`SELECT parent_id FROM motive_branch_edges WHERE child_id=? AND kind='main' LIMIT 1`).get(branchId)
    if (e && e.parent_id) {
      const b = db.prepare('SELECT name FROM motive_branches WHERE agent_id=? AND id=?').get(aid, e.parent_id)
      if (b) return String(b.name)
    }
  } catch { /* 没边表就回主干 */ }
  try {
    const b = db.prepare('SELECT trunk_id FROM motive_branches WHERE agent_id=? AND id=?').get(aid, branchId)
    const t = b && db.prepare('SELECT name FROM motive_trunks WHERE id=?').get(b.trunk_id)
    if (t) return String(t.name)
  } catch { /* 没主干就空 */ }
  return ''
}

/** P8：只读的「根 → 主干 → 枝 → 叶」视图（不写库、不调模型）。 */
export function motiveTreeView(db, aid, { days = 30 } = {}) {
  const trunks = db.prepare('SELECT id, name, ord FROM motive_trunks ORDER BY ord').all()
  const branches = db.prepare(`SELECT id, trunk_id, name, days, leaf_count, sealed_at, last_at FROM motive_branches WHERE agent_id=? ORDER BY COALESCE(last_at,'') DESC`).all(aid)
  const cutoff = new Date(Date.now() - Math.max(1, Math.min(90, Number(days) || 30)) * 86400000).toISOString().slice(0, 10)
  const leaves = db.prepare(`SELECT branch_id, text, day, at FROM motive_leaves WHERE agent_id=? AND day>=? ORDER BY at DESC`).all(aid, cutoff)
  const byB = new Map()
  for (const l of leaves) {
    if (!byB.has(l.branch_id)) byB.set(l.branch_id, [])
    byB.get(l.branch_id).push({ text: l.text, day: l.day, at: l.at })
  }
  return {
    root: '能作为我自己继续存在',
    trunks: trunks.map((t) => ({
      id: t.id, name: t.name,
      branches: branches.filter((b) => b.trunk_id === t.id).map((b) => ({
        id: b.id, name: b.name, sealed: !!b.sealed_at, days: Number(b.days) || 0,
        leafCount: Number(b.leaf_count) || 0, leaves: byB.get(b.id) || [],
      })),
    })),
  }
}

/** 读口开关：总档不是 off 且子开关 on。 */
export function motiveReadEnabled(db, aid) {
  try { return motiveMode(db, aid) !== 'off' && String(getParam(db, aid, 'motive.four.read') || 'off') === 'on' } catch { return false }
}

export function localDayOf(x = new Date()) { return localDay(x) }
