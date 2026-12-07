/**
 * 动机库（P0 影子版）：intent + intent_edge + plan.line_id。
 *
 * 设计见 docs/功能/7-记忆统一-v2-主线/设计-动机库-2026-11-25.md。
 * 进提示词的读口是 promptIntentLine（2026-11-30，设计-动机读口）：
 * 只摆本会话的「手头」；上面一层要因果判决接住才写；终点那句不进提示词。
 * readIntentLine 仍留给页面（含阶段门锁着的那句），提示词不走它。
 *
 * 页面按「计划串」组织：我的原话 → 这一版的动机 → 往上爬了几层。
 *
 * 红线：不碰 events_v2 / event_edges / frame_shadow / chat_turns；plan 只加列。
 * 所有边只追加；line 从不物理删（status=removed）。
 */

import { tierDistance, tierRank, climbTierVerdict, tiersComplete, isTier, layerShapeVerdict } from './intent_tier.js'

const now = () => new Date().toISOString()
let _seq = 0
const nid = (p) => p + Date.now().toString(36) + (_seq++).toString(36) + Math.random().toString(16).slice(2, 6)

export const INTENT_TABLE = 'intent'
export const INTENT_EDGE_TABLE = 'intent_edge'

// 2026-11-29 阶段门：顶上的那一句是固定的，谁都不许改写、不许另立一个。
export const ANCHOR_TEXT = '能作为我自己继续存在'

/** 这个「我」的锚点（唯一顶）。树关着的时候可能一条都没有，返回 null。 */
export function lockedAnchor(db, aid) {
  try {
    return db.prepare(`SELECT * FROM ${INTENT_TABLE} WHERE agent_id=? AND status='active' AND anchor='root' AND text=? ORDER BY last_at DESC LIMIT 1`).get(String(aid), ANCHOR_TEXT) || null
  } catch { return null }
}

/**
 * 「先写两个才解锁」的账（2026-11-29）。
 * 树关着的时候节点不落库，这里按 **plan 记账** 算：最近这一批版本里，有几版交过「两层以上」的路径。
 * 够 2 版才算解锁；开树之后按设计稿 L2 改成按树上的节点算，这条注释到时候要跟着改。
 */
export function climbUnlocked(db, aid, { need = 2 } = {}) {
  try {
    // 从哪一刻开始算：开关上线时写下的 flags.intent.locked.since。没有这一刻＝还没开始算，
    // 之前的历史版本一律不算数——不然「先写两个」会被旧账直接抵掉，新规矩等于没开。
    const sinceRow = db.prepare("SELECT value FROM flags WHERE key='intent.locked.since'").get()
    const since = sinceRow && sinceRow.value ? String(sinceRow.value) : ''
    if (!since) return { unlocked: false, got: 0, need }
    const rows = db.prepare(`SELECT path_json FROM plan WHERE agent_id=? AND path_json IS NOT NULL AND submitted_at > ? ORDER BY submitted_at DESC, rowid DESC LIMIT 12`).all(String(aid), since)
    let got = 0
    for (const r of rows) {
      let p = []
      try { p = JSON.parse(r.path_json || '[]') } catch { p = [] }
      if (Array.isArray(p) && p.length >= 2) got++
      if (got >= need) break
    }
    // 2026-11-29 主人原话：先让他自己写两三个，两三个之后才开放终极。
    return { unlocked: got >= need, got, need }
  } catch { return { unlocked: false, got: 0, need } }
}

/** 顶只亮一次（L4）：第一次读到记一笔，第二次起不再重复把那一句摆出来。 */
export function climbRevealOnce(db, aid, { conversationId = '' } = {}) {
  const st = climbUnlocked(db, aid)
  if (!st.unlocked) return { showed: false, ...st }
  try {
    const row = db.prepare("SELECT COUNT(*) c FROM events WHERE agent_id=? AND type='intent.locked_reveal'").get(String(aid))
    if (row && Number(row.c) > 0) return { showed: false, ...st }
    writeIntentEvent(db, aid, 'intent.locked_reveal', { at: now(), conversationId: String(conversationId || '') })
    return { showed: true, ...st }
  } catch { return { showed: false, ...st } }
}

/** 建表（幂等）。挂在 openDb 里，开库就补。 */
export function ensureIntentSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${INTENT_TABLE}(
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    text TEXT NOT NULL,
    source_turn_id TEXT,
    source_item_id TEXT,
    anchor TEXT NOT NULL DEFAULT 'work',
    first_at TEXT NOT NULL,
    last_at TEXT NOT NULL,
    hits INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS ${INTENT_EDGE_TABLE}(
    child_id TEXT NOT NULL,
    parent_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'main',
    created_at TEXT NOT NULL,
    PRIMARY KEY(child_id, parent_id)
  )`)
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_intent_live ON ${INTENT_TABLE}(agent_id, status, last_at)`) } catch { /* ignore */ }
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_intent_item ON ${INTENT_TABLE}(agent_id, source_item_id)`) } catch { /* ignore */ }
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_intent_edge_parent ON ${INTENT_EDGE_TABLE}(parent_id, kind)`) } catch { /* ignore */ }
  // 2026-11-29：反向查询（这个节点有没有父、父是谁）原来没索引，10 万边表上每次都全表扫。
  // 基准里一次「找没有父的节点」扫了 5 分半，就是缺这个。
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_intent_edge_child ON ${INTENT_EDGE_TABLE}(child_id, kind)`) } catch { /* ignore */ }
  // 2026-11-30 三档 + 桶：档是「这个好属于哪一种好」，桶是「同档里跟哪个代表是一件事」。
  // 都允许空——老数据没标过，空就是未定/自己是代表。
  try { db.exec(`ALTER TABLE ${INTENT_TABLE} ADD COLUMN tier TEXT`) } catch { /* 已有 */ }
  try { db.exec(`ALTER TABLE ${INTENT_TABLE} ADD COLUMN bucket_id TEXT`) } catch { /* 已有 */ }
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_intent_tier ON ${INTENT_TABLE}(agent_id, tier)`) } catch { /* ignore */ }
  // plan 表在 motivation.js 里建；这里只补列，表还没建就等下一次开库。
  try { db.exec('ALTER TABLE plan ADD COLUMN line_id TEXT') } catch { /* 已有或表还没建 */ }
  // 2026-11-27：收口用了第几版的草稿路径。页面靠它分清「这版真写了路径」和「从草稿抄的」。
  try { db.exec('ALTER TABLE plan ADD COLUMN path_from INTEGER') } catch { /* 已有或表还没建 */ }
}

/** 一条线的最新一版（按 last_at）。 */
export function latestIntent(db, aid) {
  try { return db.prepare(`SELECT * FROM ${INTENT_TABLE} WHERE agent_id=? ORDER BY last_at DESC LIMIT 1`).get(aid) || null } catch { return null }
}

export function getIntent(db, aid, id) {
  try { return db.prepare(`SELECT * FROM ${INTENT_TABLE} WHERE agent_id=? AND id=?`).get(aid, String(id)) || null } catch { return null }
}

// ---- P1：字面近似（纯代码，不调模型）----

const normText = (s) => String(s || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').trim()

function bigrams(s) {
  const t = normText(s)
  const out = new Set()
  for (let i = 0; i + 1 < t.length; i++) out.add(t.slice(i, i + 2))
  return out
}

/** 2-gram Jaccard；0~1。 */
export function similarity(a, b) {
  const A = bigrams(a), B = bigrams(b)
  if (!A.size || !B.size) return 0
  let hit = 0
  for (const x of A) if (B.has(x)) hit++
  return hit / (A.size + B.size - hit)
}

/** 跟已有线比字面，返回候选（只提示，不拦）。 */
export function findSimilar(db, aid, text, { threshold = 0.35, limit = 3 } = {}) {
  try {
    const rows = db.prepare(`SELECT * FROM ${INTENT_TABLE} WHERE agent_id=? AND status!='removed' ORDER BY last_at DESC LIMIT 200`).all(aid)
    return rows
      .map((r) => ({ id: r.id, text: r.text, status: r.status, score: Number(similarity(text, r.text).toFixed(3)) }))
      .filter((x) => x.score >= threshold)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  } catch { return [] }
}

/**
 * plan_note 带过来的 line 处理。
 * line 三种值：`<id>` 接旧 / `new: <一句话>` 立新 / `none` 不往上。
 * 返回 { ok, lineId } 或 { ok:false, reason }；不抛，保持提交不因它失败。
 */
export function touchIntent(db, aid, { line = '', rel = '', turnId = null, itemId = null, sessionId = null } = {}) {
  const raw = String(line || '').trim()
  if (!raw) return { ok: true, lineId: null, skipped: true }
  if (raw === 'none' || raw === '无') return { ok: true, lineId: null }
  const at = now()
  try {
    // 接旧
    if (!raw.startsWith('new:')) {
      const row = getIntent(db, aid, raw)
      if (!row) return { ok: false, reason: 'line-not-found' }
      db.prepare(`UPDATE ${INTENT_TABLE} SET last_at=?, hits=COALESCE(hits,0)+1, status='active' WHERE agent_id=? AND id=?`).run(at, aid, raw)
      return { ok: true, lineId: row.id, hits: Number(row.hits || 0) + 1 }
    }
    // 立新：new: 一句话
    const text = String(raw.slice(4)).trim()
    if (Array.from(text).length < 4) return { ok: false, reason: 'line-too-short' }
    if (Array.from(text).length > 60) return { ok: false, reason: 'line-too-long' }
    if (!String(rel || '').trim()) return { ok: false, reason: 'rel-required' }
    const candidates = findSimilar(db, aid, text, { threshold: 0.35, limit: 3 })
    // 同一件活上同文：不新建，只更新（防同义反复堆）
    const same = db.prepare(`SELECT * FROM ${INTENT_TABLE} WHERE agent_id=? AND status!='removed' AND text=? LIMIT 1`).get(aid, text)
    if (same) {
      db.prepare(`UPDATE ${INTENT_TABLE} SET last_at=?, hits=COALESCE(hits,0)+1, status='active' WHERE agent_id=? AND id=?`).run(at, aid, same.id)
      return { ok: true, lineId: same.id, existed: true }
    }
    const id = nid('int_')
    db.prepare(`INSERT INTO ${INTENT_TABLE}(id,agent_id,text,source_turn_id,source_item_id,anchor,first_at,last_at,hits,status,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, aid, text, turnId ? String(turnId) : null, itemId ? String(itemId) : null,
      'work', at, at, 1, 'active', at,
    )
    // 认亲记录：rel 写一条 side 边（指向最近一条线），找不到就留空
    const parent = String(rel || '').startsWith('int_') ? String(rel).trim() : null
    if (parent && parent !== id) {
      const p = getIntent(db, aid, parent)
      if (p) db.prepare(`INSERT OR IGNORE INTO ${INTENT_EDGE_TABLE}(child_id,parent_id,kind,created_at) VALUES(?,?,?,?)`).run(id, parent, 'side', at)
    }
    return { ok: true, lineId: id, created: true, candidates }
  } catch (e) {
    return { ok: false, reason: 'line-error:' + String((e && e.message) || e).slice(0, 80) }
  }
}

/** 加一条旁父（2026-11-30）：同一句在两条不同的路上出现、而上层又不是同一件事时用它。
 *  主边不动——树还是树；旁线只用来让「另一条路」也接得上。 */
function addSideEdge(db, childId, parentId, at) {
  if (!childId || !parentId || childId === parentId) return
  db.prepare(`INSERT INTO ${INTENT_EDGE_TABLE}(child_id,parent_id,kind,created_at)
    VALUES(?,?, 'side', ?)
    ON CONFLICT(child_id,parent_id) DO NOTHING`).run(childId, parentId, at)
}

/** 换一条主父：旧 main 降级 side，新边 upsert 成 main。只追加/改 kind，不删行。 */
export function setMainEdge(db, childId, parentId, at) {
  if (!childId || !parentId || childId === parentId) return
  db.prepare(`UPDATE ${INTENT_EDGE_TABLE} SET kind='side' WHERE child_id=? AND kind='main'`).run(childId)
  db.prepare(`INSERT INTO ${INTENT_EDGE_TABLE}(child_id,parent_id,kind,created_at)
    VALUES(?,?, 'main', ?)
    ON CONFLICT(child_id,parent_id) DO UPDATE SET kind='main'`).run(childId, parentId, at)
}

/** target 是不是 child 的祖先（沿 main 父链往上找）。防换主父成环。 */
function isAncestor(db, childId, target) {
  let cur = childId
  const seen = new Set()
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const e = db.prepare(`SELECT parent_id FROM ${INTENT_EDGE_TABLE} WHERE child_id=? AND kind='main'`).get(cur)
    if (!e || !e.parent_id) return false
    if (String(e.parent_id) === String(target)) return true
    cur = e.parent_id
  }
  return false
}

/**
 * 纯校验（写时和 close 共用）：段数、每段长度、pick 枚举、顶段限制、same 必须同文。
 * 2026-11-26 加 carry（承）：见 docs/功能/7-记忆统一-v2-主线/设计-承-机制-2026-11-26.md
 *   - carry 是「这一跳挂在哪个旧节点下」，不是新写一层。所以它只能是最远…最近那一层，
 *     而且整条路径只有它一段（再往上是旧线的，不在本轮续写）。
 *   - 传了 db 就顺手校验 carryId 存在；不传只校验形（两段式里写草稿那次用得上）。
 * 返回 { ok, segs } 或 { ok:false, reason }。
 */
/**
 * 终极那句永远不该有父。2026-11-29：我把「能作为我自己继续存在」当 child 挂进链里，
 * 结果它自己也被挂到了别的节点下面——终极就成了比终极还低的一层（主人当场看出来）。
 * 这里做自愈：锚点若长了父，删掉那条 main 边，记一笔账。
 */
export function healAnchorParent(db, aid, at = new Date().toISOString()) {
  try {
    const rows = db.prepare("SELECT id FROM intent WHERE agent_id=? AND status='active' AND (anchor='root' OR text LIKE '%作为我自己继续存在%')").all(String(aid))
    const out = []
    for (const r of rows) {
      const up = db.prepare("SELECT parent_id FROM intent_edge WHERE child_id=? AND kind='main'").all(r.id)
      for (const u of up) {
        db.prepare("DELETE FROM intent_edge WHERE child_id=? AND parent_id=? AND kind='main'").run(r.id, u.parent_id)
        out.push({ id: r.id, parentId: u.parent_id })
      }
    }
    if (out.length) db.prepare("INSERT INTO events(agent_id,type,payload,created_at) VALUES(?,?,?,?)").run(String(aid), 'intent.anchor.heal', JSON.stringify({ removed: out }), at)
    return out
  } catch { return [] }
}

export function verifyPath(path, { db = null, aid = null, climb = 'off', unlocked = true, stage = false } = {}) {
  if (db && aid) healAnchorParent(db, aid)
  const segs = (Array.isArray(path) ? path : [])
    .map((s) => ({
      text: String((s && s.text) || '').trim(),
      pick: String((s && (s.pick || s.rel)) || '').trim().toLowerCase(),
      carryId: String((s && (s.carryId || s.carry_id || s.carry)) || '').trim(),
      // 2026-11-30：桶号也要活着进挂树——原来这层 map 只留 text/pick/carry/why，
      // 收口分支交给 touchPath 的 buckets 会被抹掉，于是 intent.bucket_id 一直是 0。
      bucketId: String((s && (s.bucketId || s.bucket_id)) || '').trim(),
      // 2026-12-02：写版判好的档也跟着草稿走到收口挂树（land.mode=close 时挂树在收口，不带就丢档）。
      tier: String((s && s.tier) || '').trim(),
      // 2026-11-29：每层要带一句「这一层回答了什么」——逐层自答，写歪当场停在那一层。
      why: String((s && (s.why || s.answered)) || '').trim(),
    }))
    .filter((s) => s.text)
  // 2026-11-30：不再要求手填 pick。设计里说「写的人只写这句是什么、它为了什么」，
  // 位置关系由代码推断：顶段（最远那层）是终极原话就给 root，否则 new；其余都是 child。
  for (let i = 0; i < segs.length; i++) {
    if (segs[i].pick) continue
    const isTop = i === segs.length - 1
    if (isTop) segs[i].pick = String(segs[i].text).trim() === ANCHOR_TEXT ? 'root' : 'new'
    else segs[i].pick = 'child'
  }
  if (!segs.length) return { ok: false, reason: 'path-empty' }
  // 2026-11-30：一次只许写一两层——要让「一层一层写」变成机制，不是提醒。
  // 参数 intent.path.max-segs 默认 6（老行为），设成 2 就是一版最多两段。
  const maxSegs = (() => {
    if (!db || !aid) return 6
    try {
      const r = db.prepare("SELECT value FROM agent_params WHERE agent_id=? AND key='intent.path.max-segs'").get(String(aid))
      let v = r ? r.value : null
      try { v = JSON.parse(v) } catch { /* 裸串 */ }
      const n = Number(v)
      return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 6
    } catch { return 6 }
  })()
  if (segs.length > maxSegs) return { ok: false, reason: 'path-too-many-segs:最多 ' + maxSegs + ' 段，一层一层写' }
  for (let i = 0; i < segs.length; i++) {
    const n = Array.from(segs[i].text).length
    if (n < 4 || n > 60) return { ok: false, reason: 'seg-length:' + (i + 1) }
    // 2026-11-29 主人：判据要严格——去掉标点空白后至少两个字，别拿「，，。。」「好啊好」凑段数。
    const bare = segs[i].text.replace(/[\s，。、；：""''！？,.!?…—·（）()《》【】]/g, '')
    if (Array.from(bare).length < 2) return { ok: false, reason: 'seg-no-substance:' + (i + 1) }
    if (!['same', 'child', 'parent', 'new', 'carry', 'root'].includes(segs[i].pick)) return { ok: false, reason: 'pick-invalid:' + (i + 1) }
  }
  // carry（承）：只爬第一跳。
  const carryAt = segs.findIndex((s) => s.pick === 'carry')
  if (carryAt >= 0) {
    if (carryAt > 0) return { ok: false, reason: 'carry-position' }
    if (segs.length > 1) return { ok: false, reason: 'carry-not-alone' }
    if (!segs[0].carryId) return { ok: false, reason: 'carry-id-required' }
    if (db) {
      const row = getIntent(db, aid, segs[0].carryId)
      if (!row || row.status === 'removed') return { ok: false, reason: 'carry-target-missing' }
    }
    return { ok: true, segs }
  }
  // root（终，2026-11-29）：这一层就是「不再往上问」的终极。只能出现在顶段——
  // 中间某层说自己是终极，后面还接着东西，那就是自相矛盾。
  // 一版里也只许出现一个：两个终＝这版说不清终点在哪儿。
  const rootIdx = segs.map((s, i) => (s.pick === 'root' ? i : -1)).filter((i) => i >= 0)
  if (rootIdx.length > 1) return { ok: false, reason: 'root-only-one' }
  const rootAt = rootIdx.length ? rootIdx[0] : -1
  if (rootAt >= 0 && rootAt !== segs.length - 1) return { ok: false, reason: 'root-not-top' }
  // 顶段（最远那一层）只能 same / new / root
  const topIsAnchorChild = segs[segs.length - 1].pick === 'child' && String(segs[segs.length - 1].text || '').trim() === ANCHOR_TEXT
  if (!['same', 'new', 'root'].includes(segs[segs.length - 1].pick) && !topIsAnchorChild) return { ok: false, reason: 'top-pick-invalid' }
  // same 的含义是「这一层就是更远那一层」：文字必须一样，否则拒绝
  for (let i = 0; i < segs.length - 1; i++) {
    if (segs[i].pick === 'same' && segs[i].text !== segs[i + 1].text) return { ok: false, reason: 'same-text-mismatch:' + (i + 1) }
  }
  // 往上推（climb=on）：两条硬规则——至少写两层；顶段要么承认到了终极（root），要么还是实写的一层（new）。
  // 但 root 要过阶段门：没写满两个之前，根本不许标终（unlock-missing）。
  if (String(climb) === 'on') {
    // 2026-11-29 主人：两段不算「推到终极」——最少三层，而且标终那段的文字必须就是锚点那句。
    // 这样没法跳级：不能把「这一版为了什么」随手贴成终点，得一路写到那一句上。
    // 2026-12-02 分阶段：一版只写一档（可以只有一层），层数不够由「一档一档往上」来管，不再按版数最少三段。
    if (segs.length < 3 && !stage) return { ok: false, reason: 'path-too-shallow' }
    for (let i = 0; i < segs.length; i++) {
      const why = segs[i].why
      if (!why) return { ok: false, reason: 'why-required:' + (i + 1) }
      const bareWhy = why.replace(/[\s，。、；：""''！？,.!?…—·（）()《》【】]/g, '')
      if (Array.from(bareWhy).length < 6) return { ok: false, reason: 'why-too-short:' + (i + 1) }
      // 自答不许复读这一层：拿它自己原文的四字子串凑答案，等于没答。
      const t = segs[i].text
      for (let k = 0; k + 4 <= t.length; k++) {
        if (why.includes(t.slice(k, k + 4))) return { ok: false, reason: 'why-echo:' + (i + 1) }
      }
    }
    // 2026-11-29 主人：动机要准、不许跨大步。这条先在代码里挡——不等模型：
    // 每层得说清「对什么、做了什么」，含糊的空话不收；相邻两层不能只是互相复读。
    // 2026-11-29 主人：空话黑名单撤掉——代码判不了「准不准」，硬挡只会误伤。
    // 这里只留两种硬毛病：太短、纯复读。准不准交给判官。
    for (let i = 0; i < segs.length; i++) {
      const t = String(segs[i].text || '').trim()
      if (t.length < 6) return { ok: false, reason: 'layer-vague:' + (i + 1) }
      if (i > 0) {
        const prev = String(segs[i - 1].text || '').trim()
        if (prev === t) return { ok: false, reason: 'layer-repeat:' + (i + 1) }
        // 只差几个字 ＝ 同一句话换皮，不算往上走
        const a = Array.from(prev)
        const b = Array.from(t)
        // 只在长句上判复读：短句（六七个字）本来就容易只差两三字，那不是复读。
        const near = a.length === b.length && a.length >= 8 && a.filter((c, k) => c !== b[k]).length <= 3
        if (near) return { ok: false, reason: 'layer-repeat:' + (i + 1) }
      }
    }
    const topSeg = segs[segs.length - 1]
    const topPick = topSeg.pick
    if (!['root', 'new'].includes(topPick) && !(topPick === 'child' && String(topSeg.text).trim() === ANCHOR_TEXT)) return { ok: false, reason: 'top-not-root' }
    if (topPick === 'child' && String(topSeg.text).trim() === ANCHOR_TEXT) {
      // 终极那句已经在树里：顶段写它的原话、标 child，就是接上了终点，不该再逼它造新根。
      return { ok: true, segs }
    }
    if (topPick === 'root') {
      if (!unlocked) return { ok: false, reason: 'unlock-missing' }
      if (String(topSeg.text).trim() !== ANCHOR_TEXT) return { ok: false, reason: 'root-must-be-anchor' }
    }
  }
  return { ok: true, segs }
}

/** 从叶子沿 main 往上走到顶（没有 main 父的那一个）。 */
function topOfChain(db, aid, leafId) {
  let cur = String(leafId || '')
  if (!cur) return null
  for (let n = 0; n < 20; n++) {
    const p = mainParentOf(db, aid, cur)
    if (!p) return cur
    cur = p
  }
  return cur
}

/** intent.tier 开关：只有 on 才把「判过才许上推」当闸；off/shadow 保持旧行为。 */
function tierGateOn(db, aid) {
  try {
    // 2026-12-03（开关收成一个总闸）：intent.entry=one 时判层固定开，不用再配 intent.tier；
    // 没设或 legacy 就回老样子（读 intent.tier）。默认不设 = 旧行为，别把现网带翻。
    const e = db.prepare("SELECT value FROM agent_params WHERE agent_id=? AND key='intent.entry'").get(String(aid))
    let ev = e ? e.value : null
    try { ev = JSON.parse(ev) } catch { /* 裸串 */ }
    const entry = String(ev === null || ev === undefined ? 'legacy' : ev)
    if (entry !== 'legacy') return true
    const r = db.prepare("SELECT value FROM agent_params WHERE agent_id=? AND key='intent.tier'").get(String(aid))
    let v = r ? r.value : null
    try { v = JSON.parse(v) } catch { /* 裸串 */ }
    return String(v || '') === 'on'
  } catch { return false }
}

/** 从某节点沿 main 往上收集各层的档（含自己），遇到锚点停（根不算档）；返回 { tiers, reachesRoot }。 */
export function tiersUpFrom(db, aid, startId) {
  const tiers = []
  let reachesRoot = false
  let cur = String(startId || '')
  const seen = new Set()
  for (let n = 0; cur && n < 40 && !seen.has(cur); n++) {
    seen.add(cur)
    let row = null
    try { row = db.prepare(`SELECT anchor, tier FROM ${INTENT_TABLE} WHERE agent_id=? AND id=?`).get(String(aid), cur) } catch { row = null }
    if (row && String(row.anchor) === 'root') { reachesRoot = true; break }
    tiers.push(row ? String(row.tier || '') : '')
    cur = String(mainParentOf(db, aid, cur) || '')
  }
  return { tiers, reachesRoot }
}

/**
 * 分阶段上推开关（2026-12-02）：intent.tier=on 且 intent.stage 不是 off（默认开）。
 * 退路：把 intent.stage 写成 off，回到「整条链一次检查」的旧口径。
 */
export function stageGateOn(db, aid) {
  if (!tierGateOn(db, aid)) return false
  try {
    const r = db.prepare("SELECT value FROM agent_params WHERE agent_id=? AND key='intent.stage'").get(String(aid))
    let v = r ? r.value : null
    try { v = JSON.parse(v) } catch { /* 裸串 */ }
    return String(v || 'on') !== 'off'
  } catch { return true }
}

export function maxPerOf(db, aid) {
  try {
    const r = db.prepare("SELECT value FROM agent_params WHERE agent_id=? AND key='intent.tier.max-per-level'").get(String(aid))
    let v = r ? r.value : null
    try { v = JSON.parse(v) } catch { /* 裸串 */ }
    const n = Number(v)
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3
  } catch { return 3 }
}

/** 库里有没有这句（不含根）：有就读它的档。分阶段下旧段的档以库为准，只有新段才要判。 */
export function lookupIntentTier(db, aid, text) {
  try {
    const row = db.prepare(`SELECT tier, anchor FROM ${INTENT_TABLE} WHERE agent_id=? AND status!='removed' AND text=? ORDER BY COALESCE(hits,0) DESC LIMIT 1`).get(String(aid), String(text || '').trim())
    if (row && String(row.anchor) !== 'root') return { old: true, tier: String(row.tier || '') }
  } catch { /* 读不到就当新段 */ }
  return { old: false, tier: '' }
}

/** 某节点往下、同一档连着的最长层数（含自己）。算「这一档已经写了几层」。 */
function sameTierDepth(db, aid, id, tier, depth = 0) {
  if (depth > 8) return 0
  let row = null
  try { row = db.prepare(`SELECT tier FROM ${INTENT_TABLE} WHERE agent_id=? AND id=?`).get(String(aid), String(id)) } catch { row = null }
  if (!row || String(row.tier || '') !== tier) return 0
  let best = 0
  let kids = []
  try { kids = db.prepare(`SELECT child_id FROM ${INTENT_EDGE_TABLE} WHERE parent_id=? AND kind='main'`).all(String(id)) } catch { kids = [] }
  for (const k of kids) best = Math.max(best, sameTierDepth(db, aid, k.child_id, tier, depth + 1))
  return 1 + best
}

/** 某节点连同它下面（主边往下）出现过的档。算「这条链三档写齐没有」。 */
function tiersBelow(db, aid, id) {
  const out = new Set()
  const seen = new Set()
  const queue = [String(id)]
  while (queue.length && seen.size < 300) {
    const cur = queue.shift()
    if (seen.has(cur)) continue
    seen.add(cur)
    try {
      const r = db.prepare(`SELECT tier FROM ${INTENT_TABLE} WHERE agent_id=? AND id=? AND status!='removed'`).get(String(aid), cur)
      if (r && isTier(String(r.tier || ''))) out.add(String(r.tier))
      for (const k of db.prepare(`SELECT child_id FROM ${INTENT_EDGE_TABLE} WHERE parent_id=? AND kind='main'`).all(cur)) queue.push(String(k.child_id))
    } catch { /* 读不到就当没有 */ }
  }
  return out
}

/**
 * 分阶段上推的判定（2026-12-02，主人：先把物理那几层写完、判过；再写心理；再写伦理；最后才到顶。不回头，不跨档）。
 * segs 是这一版的路径，近→远，每段 { text, tier, root }：
 *   库里已有的段（旧段）档以库为准，传来的不算；库里没有的是新段，档由调用方判好传进来；root 是终极那句。
 * 一版 = 一个阶段：
 *   1. 判过：新段、旧段都得有合法档，否则 tier-unjudged；
 *   2. 挂树这一版只带「旧顶 + 根」，不带新层，否则 tier-root-alone；
 *   3. 新链（最近一段是新的）必须从物理起，否则 tier-start；
 *   4. 新段只许一档，否则 tier-mixed；
 *   5. 新段要续在旧段上面时，那条旧段必须是开放端（没有主父），否则 tier-not-open；
 *   6. 档序：不跨档 tier-jump、不回头 tier-backward、同档最多 maxPer 层（连旧层一起算）tier-stack；
 *   7. 挂树：旧顶和它下面三档各至少一层，否则 tier-incomplete。根不算层。
 * 返回 { ok } 或 { ok:false, reason, at, missing? }。
 */
export function stageVerdict(db, aid, segs, { maxPer = null } = {}) {
  const per = maxPer || maxPerOf(db, aid)
  const info = (Array.isArray(segs) ? segs : []).map((s) => {
    const text = String((s && s.text) || '').trim()
    if ((s && s.root) || text === ANCHOR_TEXT) return { text, tier: 'ethical', root: true, old: false, id: null }
    let row = null
    try {
      row = db.prepare(`SELECT id, tier, anchor FROM ${INTENT_TABLE} WHERE agent_id=? AND status!='removed' AND text=? ORDER BY COALESCE(hits,0) DESC LIMIT 1`).get(String(aid), text)
    } catch { row = null }
    if (row && String(row.anchor) !== 'root') return { text, tier: String(row.tier || ''), root: false, old: true, id: String(row.id) }
    return { text, tier: String((s && s.tier) || ''), root: false, old: false, id: null }
  })
  const body = info.filter((s) => !s.root)
  const hasRoot = info.some((s) => s.root)
  const fresh = body.filter((s) => !s.old)
  const atOf = (x) => info.indexOf(x)
  for (const s of body) if (!isTier(s.tier)) return { ok: false, reason: 'tier-unjudged', at: atOf(s) }
  if (hasRoot && fresh.length) return { ok: false, reason: 'tier-root-alone', at: atOf(fresh[0]) }
  if (body.length && !body[0].old && body[0].tier !== 'physical') return { ok: false, reason: 'tier-start', at: 0 }
  if (new Set(fresh.map((s) => s.tier)).size > 1) return { ok: false, reason: 'tier-mixed', at: atOf(fresh[0]) }
  const firstFresh = body.findIndex((s) => !s.old)
  const openEnd = (s) => !mainParentOf(db, aid, s.id)
  if (firstFresh > 0 && !openEnd(body[firstFresh - 1])) return { ok: false, reason: 'tier-not-open', at: atOf(body[firstFresh - 1]) }
  if (hasRoot && body.length && !openEnd(body[body.length - 1])) return { ok: false, reason: 'tier-not-open', at: atOf(body[body.length - 1]) }
  const v = climbTierVerdict([...info].reverse().map((s) => ({ tier: s.tier, root: s.root, fresh: !s.old && !s.root })), { maxPer: per, wantRoot: false })
  // climbTierVerdict 的 at 是远→近（topDown）的序号；这里统一成近→远，和 segs 的顺序一致。
  if (!v.ok) return { ok: false, reason: v.reason, at: Number.isFinite(v.at) ? info.length - 1 - v.at : 0 }
  if (firstFresh > 0) {
    const anchor = body[firstFresh - 1]
    if (fresh[0].tier === anchor.tier && sameTierDepth(db, aid, anchor.id, anchor.tier) + fresh.length > per) {
      return { ok: false, reason: 'tier-stack', at: atOf(fresh[0]) }
    }
  }
  if (hasRoot) {
    const have = new Set(body.map((s) => s.tier))
    if (body.length) for (const t of tiersBelow(db, aid, body[body.length - 1].id)) have.add(t)
    const missing = ['physical', 'psychological', 'ethical'].filter((t) => !have.has(t))
    if (missing.length) return { ok: false, reason: 'tier-incomplete', missing }
  }
  return { ok: true, tiers: info.map((s) => s.tier), fresh: info.map((s) => !s.old && !s.root) }
}

/**
 * 给一条已经落好的链挂父（S3，收口用）：从 leaf 沿 main 走到顶，把顶挂到 parentId 下。
 * parentId 为空 → 只返回链顶，不动任何边（`already`）。
 * 只挂「顶没有父」的情况；旧节点被重挂会把整支旧枝搬走，这里由调用方保证只对本轮落的链用。
 */
export function hangChain(db, aid, { leafId, parentId = null } = {}) {
  const topId = topOfChain(db, aid, leafId)
  if (!topId) return { ok: false, reason: 'chain-missing' }
  if (!parentId) return { ok: true, kind: 'already', topId, leafId: String(leafId), parentId: null }
  const p = getIntent(db, aid, parentId)
  if (!p || p.status === 'removed') return { ok: false, reason: 'parent-not-found' }
  if (String(parentId) === String(topId)) return { ok: false, reason: 'cycle' }
  if (isAncestor(db, parentId, topId)) return { ok: false, reason: 'cycle' }
  // 2026-12-01：往上挂父时查一眼层——父不能比链顶低（不许倒回），也不能跨两档。
  // 以前这里只查成环，挂谁都行，所以真库里跨档边 0 条、全挤在同层。
  try {
    const topNode = getIntent(db, aid, topId)
    const tt = String((topNode && topNode.tier) || '')
    const pt = String(p.tier || '')
    if (tt && pt && tierRank(tt) && tierRank(pt)) {
      const dd = tierDistance(tt, pt)
      if (dd != null && dd > 1) return { ok: false, reason: 'tier-jump' }
      if (tierRank(pt) < tierRank(tt)) return { ok: false, reason: 'tier-backward' }
    }
  } catch { /* 读不到层就不拦 */ }
  // 2026-12-02：收口挂父也是进根的口。parent 是根、或 parent 往上通到根，就等于把这条链推到终极——
  // 整条路径（本链 + 父往上）三档齐才许挂；不齐就拒，别让收口绕过挂树时的闸。intent.tier=on 才生效。
  if (tierGateOn(db, aid)) {
    const mine = tiersUpFrom(db, aid, leafId)
    const up = tiersUpFrom(db, aid, parentId)
    if (up.reachesRoot) {
      // 2026-12-02：挂顶这一下按「四层形状」查——物理/心理/伦理各 1~3 条，缺一层或某层超 3 条都拒。
      // 比原来只查「三档齐」严：某层堆了 4 条也过不去。
      const shape = layerShapeVerdict([...mine.tiers, ...up.tiers], { maxPer: maxPerOf(db, aid) })
      if (!shape.ok) return { ok: false, reason: shape.reason === 'layer-too-many' ? 'layer-too-many' : 'tier-incomplete', shape }
    }
  }
  setMainEdge(db, topId, parentId, now())
  return { ok: true, kind: 'hooked', topId, leafId: String(leafId), parentId: String(parentId) }
}

/** 全库的开放端：非 root、active、没有主父的节点 id。2026-12-02：全库只许一个。 */
function openEndsOf(db, aid) {
  try {
    return db.prepare(`SELECT i.id FROM ${INTENT_TABLE} i
      WHERE i.agent_id=? AND i.status='active' AND COALESCE(i.anchor,'')!='root'
      AND NOT EXISTS (SELECT 1 FROM ${INTENT_EDGE_TABLE} e WHERE e.child_id=i.id AND e.kind='main')`).all(String(aid)).map((r) => String(r.id))
  } catch { return [] }
}

/**
 * 这一版该写第几层（2026-12-02）。数开放端那条链现在有几层，给写的人和提示词用。
 * 返回 { index, count }：index 0~2 是还该写第几层，3 表示三层齐了、该挂终点了。
 */
export function nextLayerStep(db, aid) {
  try {
    const opens = openEndsOf(db, aid)
    if (!opens.length) return { index: 0, count: 0 }
    let cur = opens[0]
    let count = 0
    let guard = 0
    while (cur && guard++ < 12) {
      count++
      const c = db.prepare(`SELECT child_id FROM ${INTENT_EDGE_TABLE} WHERE parent_id=? AND kind='main'`).get(String(cur))
      cur = c ? String(c.child_id) : null
    }
    return { index: Math.min(count, 3), count }
  } catch { return { index: 0, count: 0 } }
}

/** 这条节点的主父（没有就 null）。链的「开放端」靠它判——见 landPathCore。 */
function mainParentOf(db, aid, id) {
  try {
    const e = db.prepare(`SELECT parent_id FROM ${INTENT_EDGE_TABLE} WHERE child_id=? AND kind='main' LIMIT 1`).get(String(id))
    return e ? e.parent_id : null
  } catch { return null }
}

/**
 * 落的核（2026-11-27）：建节点 + 链内主边。**不开事务、不做 verifyPath**——
 * 由 submitPlan 在它自己的事务里调（写版就落）；touchPath 是它的壳，自己开事务。
 * hang=false 时 carry 不立刻建边，只把「本来要挂谁」放进 pendingParentId，等收口挂。
 * 任何一段抛错就整笔失败（调用方的 try/catch 负责回滚），不写半截。
 */
export function landPathCore(db, aid, { segs = [], turnId = null, itemId = null, hang = false, at = null, tiers = null } = {}) {
  const stamp = at || now()
  const topDown = [...segs].reverse()
  // 2026-12-02：全库只许一条在推的链（一轮只留一条）。
  // 只在分阶段（intent.tier=on 且 intent.stage 没关）下查；默认 shadow 的旧路不受影响。
  // 库里已经有开放端时，本版最近一段必须就是那个开放端的原文；否则就是又新起一条，拒。
  // 被拒的版本由调用方的 try/catch 回滚，一个字不留。
  if (stageGateOn(db, aid)) {
    try {
      const opens0 = openEndsOf(db, aid)
      if (opens0.length) {
        const nearText = String((topDown[topDown.length - 1] && topDown[topDown.length - 1].text) || '').trim()
        const row = db.prepare(`SELECT text FROM ${INTENT_TABLE} WHERE agent_id=? AND id=?`).get(String(aid), String(opens0[0]))
        const topText = row ? String(row.text || '').trim() : ''
        // 2026-12-02：拒的时候要把「该接哪句」带回去——下一个人才知道从哪接着写。
        if (topText && nearText !== topText) throw new Error('chain-open-exists:' + topText.slice(0, 24))
      }
    } catch (e) {
      // 2026-12-02：消息现在带「该接哪句」，不能再用严格相等判断，否则会被这里吞掉。
      if (String((e && e.message) || '').startsWith('chain-open-exists')) throw e
    }
  }
  // 2026-12-02：判层只判这一版提交的几段（segs），而 topDown 可能还含挂上去的旧段。
  // 原来要求 tiers.length === topDown.length 才检查、才写档，挂到旧链上永远不相等，
  // 于是整条链不查档也不写档（真库 40 个无档就是这么来的）。改成按「末尾 newN 段」对齐。
  // 2026-12-02：收口挂树（land.mode=close）时 tiers 不在参数里——写版判好的档存在草稿的每一段上，
  // 这里没传 tiers 就从 segs 上取；整条都带档才用，缺一段就当没判。
  let tiersEff = Array.isArray(tiers) && tiers.length ? tiers : null
  if (!tiersEff) {
    const fromSegs = topDown.map((s) => String((s && s.tier) || ''))
    if (fromSegs.length && fromSegs.every(Boolean)) tiersEff = fromSegs
  }
  const newN = tiersEff ? tiersEff.length : 0
  const tierAt = (i) => {
    const off = topDown.length - newN
    if (i >= off) return String(tiersEff[i - off] || '')
    // 旧段：按 id / 文本查库里已有的档，让新旧交界处也参与档序检查（2026-12-02）。
    try {
      const seg = topDown[i] || {}
      const row = seg.id
        ? db.prepare(`SELECT tier FROM ${INTENT_TABLE} WHERE agent_id=? AND id=?`).get(String(aid), String(seg.id))
        : db.prepare(`SELECT tier FROM ${INTENT_TABLE} WHERE agent_id=? AND text=? AND status!='removed' ORDER BY COALESCE(hits,0) DESC LIMIT 1`).get(String(aid), String(seg.text || ''))
      return String((row && row.tier) || '')
    } catch { return '' }
  }
  const isRootSegOf = (s) => !!s && (s.pick === 'root' || String(s.text || '').trim() === ANCHOR_TEXT)
  // 分档推进（设计-动机分层与分桶 §二 + 改动-动机库上推闸门）：
  // 物理层写 1~3 层判过才许上推心理层，心理层判过才到伦理层，三档各至少一层才许挂树。
  // 具体判法在 intent_tier.climbTierVerdict（挂树与提交闸共用一份）。
  // 没带档时：只有 intent.tier=on 且这条链要挂树，才按「没判过」拦；其余保持旧行为。
  const hangsToRoot = topDown.some(isRootSegOf)
  // 2026-12-02 分阶段（stageGateOn）：一版一档，一档一档往上，挂树单独一版。判法在 stageVerdict。
  // 没带档且不是挂树的版本不查（收口读到没判过的草稿时不把「唯一出口」锁死）；挂树这一版不需要新段的档。
  const stageOn = stageGateOn(db, aid)
  if (stageOn) {
    if (newN > 0 || hangsToRoot) {
      const nearFar = topDown.map((s, i) => ({ text: String((s && s.text) || ''), tier: tierAt(i), root: isRootSegOf(s) })).reverse()
      const sv = stageVerdict(db, aid, nearFar)
      if (!sv.ok) throw new Error(sv.reason)
    }
  } else if (newN > 0 || (hangsToRoot && tierGateOn(db, aid))) {
    const maxPer = (() => {
      try {
        const r = db.prepare("SELECT value FROM agent_params WHERE agent_id=? AND key='intent.tier.max-per-level'").get(String(aid))
        let v = r ? r.value : null
        try { v = JSON.parse(v) } catch { /* 裸串 */ }
        const n = Number(v)
        return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3
      } catch { return 3 }
    })()
    const off = topDown.length - newN
    // 根自己永远在伦理档，参与「别倒回 / 别跳档」的比较，但不算伦理层、也不占同档层数。
    const seq = topDown.map((s, i) => ({ tier: tierAt(i), root: isRootSegOf(s), fresh: newN === 0 ? true : i >= off }))
    const verdict = climbTierVerdict(seq, { maxPer, wantRoot: hangsToRoot })
    if (!verdict.ok) throw new Error(verdict.reason)
  }
  const ids = []
  let created = 0
  let reused = 0
  let lastId = null
  let pendingParentId = null
  // 2026-11-29：五段路径原来每段都查一次「同文本节点」，现在一次查完。
  // 只会少查、不会多查：新建出来的节点不进这张表，走原路的 miss 分支。
  const prefetchRows = new Map()
  try {
    const texts = [...new Set(topDown.map((s) => String(s.text || '').trim()).filter(Boolean))]
    if (texts.length) {
      const ph = texts.map(() => '?').join(',')
      const rows = db.prepare(`SELECT * FROM ${INTENT_TABLE} WHERE agent_id=? AND status!='removed' AND text IN (${ph})`).all(aid, ...texts)
      for (const r of rows) if (!prefetchRows.has(String(r.text))) prefetchRows.set(String(r.text), r)
    }
  } catch { /* 预取失败就当没有，后面照样逐段查 */ }
  for (let i = 0; i < topDown.length; i++) {
    const seg = topDown[i]
    const isLeaf = i === topDown.length - 1
    // 2026-11-29：顶段文字只要就是终极那句，它必须按终极落（root）。
    // 不能因为标了 child 就落成普通节点——那样终极会变成中间层（主人当场看出来的那个错）。
    const isAnchorTop = i === 0 && String(seg.text).trim() === ANCHOR_TEXT
    // carry（承）：这一段是本轮新爬的那一跳，父节点是旧线里的 carryId。
    // 旧线那几层不复制、不涨 hits——接上不算重爬，这是它与 same 的区别。
    const carryId = seg.pick === 'carry' ? String(seg.carryId || '') : ''
    if (carryId) {
      const t = getIntent(db, aid, carryId)
      if (!t || t.status === 'removed') throw new Error('carry-target-missing')
    }
    let id
    const sameAsFurther = seg.pick === 'same' && lastId && i > 0 && seg.text === topDown[i - 1].text
    if (sameAsFurther) {
      id = lastId
      reused++
      // 同一条链里的同名段：不涨 hits（这是同一跳，不是又接上一次）
      db.prepare(`UPDATE ${INTENT_TABLE} SET last_at=?, status='active' WHERE agent_id=? AND id=?`).run(stamp, aid, id)
    } else {
      // 2026-11-30 回退：复用不必要求父对上——同文本就复用。
      // 「同一句挂在两条路」正是该由合并（上层并掉）解决的事，不是在这里拦。
      const row = db.prepare(`SELECT * FROM ${INTENT_TABLE} WHERE agent_id=? AND status!='removed' AND text=? LIMIT 1`).get(aid, seg.text)
      if (row) {
        id = row.id
        // root（终）：复用已有节点当终极，前提是它真的在链顶——已经有主父的节点
        // 明明还有上一层，再说它是终极就是假账，整笔拒掉。
        if (seg.pick === 'root' || isAnchorTop) {
          if (mainParentOf(db, aid, id)) throw new Error('root-has-parent')
          db.prepare(`UPDATE ${INTENT_TABLE} SET anchor='root' WHERE agent_id=? AND id=?`).run(aid, id)
        }
        reused++
        // 同轮已落过的节点不再涨 hits：这一轮改版重交，不该算「又接上一次」（幂等第 3 条）
        const sameTurn = row.source_turn_id && turnId && String(row.source_turn_id) === String(turnId)
        if (sameTurn) {
          db.prepare(`UPDATE ${INTENT_TABLE} SET last_at=?, status='active', bucket_id=COALESCE(bucket_id, ?) WHERE agent_id=? AND id=?`).run(stamp, (seg && seg.bucketId) ? String(seg.bucketId) : null, aid, id)
        } else {
          db.prepare(`UPDATE ${INTENT_TABLE} SET last_at=?, hits=COALESCE(hits,0)+1, status='active', tier=CASE WHEN anchor='root' THEN NULL ELSE COALESCE(tier, ?) END, bucket_id=COALESCE(bucket_id, ?) WHERE agent_id=? AND id=?`).run(stamp, (tierAt(i) || null), (seg && seg.bucketId) ? String(seg.bucketId) : null, aid, id)
        }
      } else {
        // 2026-11-30：按设计补双阈值——block(0.45) 宽进挑候选，accept(0.85) 才真合；
        // 中间那段只记候选、等模型判（模型还没接，先不动手）。
        let merged = null
        let mergedMode = 'off'
        const parentGuess = i > 0 && seg.pick === 'child' && lastId ? lastId : null
        if (parentGuess) mergedMode = mergeModeOf(db, aid)
        if (parentGuess && mergedMode !== 'off') {
          const block = mergeNumOf(db, aid, 'intent.merge.block', 0.45)
          const accept = mergeNumOf(db, aid, 'intent.merge.accept', 0.85)
          const cands = findMergeCandidates(db, aid, parentGuess, seg.text, { threshold: block, topK: 3 })
          const hit = cands.find((c) => c.score >= accept) || null
          // 2026-11-30：同文字面兜底——模型判还没接（见上），完全同一句先直接合，
          // 别让同一句话在树里长第二根柱子；同义不同字仍留给模型/夜里判。
          if (!hit) {
            const norm = (t) => String(t || '').replace(/\s+/g, '')
            const same = cands.find((c) => norm(c.text) === norm(seg.text)) || null
            if (same) {
              merged = same
              try {
                db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                  'evt_m' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                  String(aid), 'intent.merge',
                  JSON.stringify({ mode: mergedMode, parentId: parentGuess, keptId: same.id, keptText: same.text, incoming: seg.text, score: same.score, accept, literal: true }),
                  stamp,
                )
              } catch { /* 记账失败不影响挂树 */ }
            }
          }
          if (hit) {
            merged = hit
            try {
              db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                'evt_m' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                String(aid), 'intent.merge',
                JSON.stringify({ mode: mergedMode, parentId: parentGuess, keptId: hit.id, keptText: hit.text, incoming: seg.text, score: hit.score, accept }),
                stamp,
              )
            } catch { /* 记账失败不影响挂树 */ }
          } else if (cands.length) {
            // 中间带：像但不够确信，留证据等模型判。
            try {
              db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                'evt_mc' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                String(aid), 'intent.merge.candidate',
                JSON.stringify({ mode: mergedMode, parentId: parentGuess, incoming: seg.text, cands, block, accept }),
                stamp,
              )
            } catch { /* 记账失败不影响挂树 */ }
          }
        }
        if (merged && mergedMode === 'on') {
          id = merged.id
          reused++
          db.prepare(`UPDATE ${INTENT_TABLE} SET last_at=?, status='active', tier=CASE WHEN anchor='root' THEN NULL ELSE COALESCE(tier, ?) END WHERE agent_id=? AND id=?`).run(stamp, (tierAt(i) || null), aid, id)
          // 2026-11-29：库里原本那根重复的柱子也要并进来——它下面的子重挂到留下的这根下面。
          try {
            const fold = mergeSiblingsInto(db, aid, parentGuess, id, seg.text, { at: stamp })
            if (fold.merged.length) {
              db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                'evt_f' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                String(aid), 'intent.merge.fold.summary',
                JSON.stringify({ mode: mergedMode, parentId: parentGuess, keptId: id, merged: fold.merged, reparented: fold.reparented }),
                stamp,
              )
            }
          } catch { /* 并兄弟失败不影响这次挂树 */ }
        } else {
        id = nid('int_')
        // 2026-11-30：档要跟着节点一起落库——原来只拿 tiers 做校验，INSERT 不带 tier，
        // 于是 intent.tier 永远空（真库 0/89），判桶也没法按同档挑代表。
        // 2026-12-02：根是锚，永远不给它写档（之前写成 physical，挂了 106 条逆序）。
        const isRootSeg = (seg && seg.pick === 'root') || isAnchorTop
        const segTier = !isRootSeg && tierAt(i) ? tierAt(i) : null
        db.prepare(`INSERT INTO ${INTENT_TABLE}(id,agent_id,text,source_turn_id,source_item_id,anchor,first_at,last_at,hits,status,created_at,tier)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          id, aid, seg.text, turnId ? String(turnId) : null, itemId ? String(itemId) : null,
          (seg.pick === 'root' || isAnchorTop) ? 'root' : (isLeaf ? 'work' : 'self'), stamp, stamp, 1, 'active', stamp,
          segTier,
        )
        created++
        // 2026-11-30：分桶接进挂树——调用方判好「这句属于哪个桶」就写进来，
        // 后面同桶的句子才知道该复用还是新建。
        if (seg && seg.bucketId) {
          try { db.prepare(`UPDATE ${INTENT_TABLE} SET bucket_id=? WHERE agent_id=? AND id=?`).run(String(seg.bucketId), aid, id) } catch { /* 老库没这列 */ }
        }
        }
      }
    }
    if (carryId) {
      if (hang) {
        // 兼容路径：收口同一笔里落 + 挂。若 carryId 本来就在 id 下面，就是成环。
        if (isAncestor(db, carryId, id)) throw new Error('cycle')
        setMainEdge(db, id, carryId, stamp)
      } else {
        // 写版只落不挂：记下「本来要挂谁」，等收口那一步决定
        pendingParentId = carryId
      }
    } else if (lastId) {
      if (seg.pick === 'child') {
        if (isAncestor(db, lastId, id)) throw new Error('cycle')
        // 2026-11-30：这句已经有主父、又不是这一段该挂的那个父——说明它在两条不同的路上。
        // 上层像的时候由合并处理；这里落到「上层不是同一件事」，就加一条旁线，别把它的主父抢过来。
        const curMain = mainParentOf(db, aid, id)
        if (curMain && String(curMain) !== String(lastId)) addSideEdge(db, id, lastId, stamp)
        else setMainEdge(db, id, lastId, stamp)
      } else if (seg.pick === 'parent') {
        if (isAncestor(db, id, lastId)) throw new Error('cycle')
        setMainEdge(db, lastId, id, stamp)
      }
    }
    ids.push(id)
    lastId = id
  }
  // 开放端不是「顶段」：pick='parent' 会把父反到近端，只能事后算「没有 main 父的那一个」。
  const opens = ids.filter((id) => !mainParentOf(db, aid, id))
  if (opens.length > 1) throw new Error('chain-disconnected')
  // 2026-11-30：路径顶段没写终极那句时，它就是这个分支的头。
  // 不补挂树就会留下「谁都不认它」的孤儿——实测十九条真路径里七个。
  if (opens.length === 1 && opens[0]) {
    // 2026-11-30 修：原来按 anchor='root' 取第一个，库里有多条 root 时会取错一个，
    // 把真根挂到假根下面，下一次重交就报 root-has-parent。改成按终极原话精确找。
    const rootRow = db.prepare(`SELECT id FROM ${INTENT_TABLE} WHERE agent_id=? AND status!='removed' AND text=? LIMIT 1`).get(aid, ANCHOR_TEXT)
    if (rootRow && String(rootRow.id) !== String(opens[0])) {
      // 2026-12-02：自动挂树也要三档齐——原来只查显式 pick=root，没带根段的路径绕过去照样挂到根上。
      // 缺档就不推终极：留成开放端，记一笔，别挂到根上冒充终点。intent.tier=on 才查，其余保持旧行为（照挂）。
      // 档要从叶子往上收（叶子→链顶）：开放端本身没有主父，从它往上走只会收到它自己一层。
      // 2026-12-02（主人：推到终点、链挂树是两件事）：分阶段下收口这一版只要三层齐（推到终点），
      // 就顺手把链挂树；不想自动挂就把 intent.stage.auto-hang 设成 off，回到「单独一版带根来挂」。
      let upTiers = []
      let has3 = true
      // 2026-12-02：档要从整条链的「叶子」往上收。本版最近段不一定是叶子——续写时链比这一版长，
      // 用 ids 末段会只收到半条链（真库踩到：续伦理那版只收到心理+伦理，缺物理，永远挂不上）。
      let leafId = String(opens[0])
      try {
        let guard = 0
        while (guard++ < 12) {
          const c = db.prepare(`SELECT child_id FROM ${INTENT_EDGE_TABLE} WHERE parent_id=? AND kind='main'`).get(leafId)
          if (!c) break
          leafId = String(c.child_id)
        }
      } catch { /* 读不到就用开放端本身 */ }
      if (stageOn) {
        const autoHang = (() => {
          try {
            const r2 = db.prepare("SELECT value FROM agent_params WHERE agent_id=? AND key='intent.stage.auto-hang'").get(String(aid))
            let v = r2 ? r2.value : null
            try { v = JSON.parse(v) } catch { /* 裸串 */ }
            return String(v === null || v === undefined ? 'on' : v) !== 'off'
          } catch { return true }
        })()
        if (autoHang) {
          upTiers = tiersUpFrom(db, aid, leafId).tiers
          has3 = tiersComplete(upTiers)
        } else {
          has3 = false
        }
      } else if (tierGateOn(db, aid)) {
        upTiers = tiersUpFrom(db, aid, leafId).tiers
        has3 = tiersComplete(upTiers)
      }
      // 2026-12-02（主人：挂树那一刻从链顶往下逐层对账合并）：
      // 先比对链顶（最远那段）——同档、非本链、够像的并到已有节点上；并完这段链就接在旧节点下面了。
      // 半像（block~accept）只记候选，不并；不够像留新节点。
      let hangTop = String(opens[0])
      let mergedTo = null
      try {
        if (String(mergeModeOf(db, aid) || 'off') === 'on') {
          const accept = mergeNumOf(db, aid, 'intent.merge.accept', 0.85)
          const block = mergeNumOf(db, aid, 'intent.merge.block', 0.45)
          const topNode = getIntent(db, aid, hangTop)
          const topTier = String((topNode && topNode.tier) || '')
          if (topNode && topTier) {
            const cands = db.prepare(`SELECT id,text FROM ${INTENT_TABLE}
              WHERE agent_id=? AND status='active' AND tier=? AND id!=?`).all(String(aid), topTier, hangTop)
              .filter((r) => !ids.includes(String(r.id)))
              .map((r) => ({ id: String(r.id), text: String(r.text), score: Number(similarity(topNode.text, r.text).toFixed(3)) }))
              .sort((x2, y2) => y2.score - x2.score)
            const hit = cands[0] && cands[0].score >= accept ? cands[0] : null
            if (hit) {
              // 链顶的子重挂到命中的旧节点，链顶标 removed（只标，不物理删）
              for (const ch of db.prepare(`SELECT child_id FROM ${INTENT_EDGE_TABLE} WHERE parent_id=? AND kind='main'`).all(hangTop)) {
                db.prepare(`UPDATE ${INTENT_EDGE_TABLE} SET parent_id=? WHERE child_id=? AND parent_id=? AND kind='main'`).run(hit.id, String(ch.child_id), hangTop)
              }
              db.prepare(`UPDATE ${INTENT_TABLE} SET status='removed' WHERE agent_id=? AND id=?`).run(String(aid), hangTop)
              mergedTo = hit
              hangTop = hit.id
              try {
                db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                  'evt_mt' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                  String(aid), 'intent.merge.tree',
                  JSON.stringify({ at: 'top', from: String(opens[0]), to: hit.id, score: hit.score }), stamp,
                )
              } catch { /* 记账失败不影响挂树 */ }
            } else if (cands[0] && cands[0].score >= block) {
              try {
                db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
                  'evt_mc' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
                  String(aid), 'intent.merge.tree.candidate',
                  JSON.stringify({ at: 'top', from: String(opens[0]), cands: cands.slice(0, 3), block, accept }), stamp,
                )
              } catch { /* 记账失败不影响挂树 */ }
            }
          }
        }
      } catch { /* 合并失败不影响挂树 */ }
      if (!has3) {
        if (!stageOn) try {
          db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
            'evt_t' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
            String(aid), 'intent.tier.open', JSON.stringify({ openId: String(opens[0]), tiers: upTiers }), stamp,
          )
        } catch { /* 记账失败不影响挂树 */ }
      } else if (mergedTo) {
        // 已经并到旧节点下面，这条链就挂好了，不用再接到根上
      } else if (!isAncestor(db, String(rootRow.id), String(hangTop))) {
        setMainEdge(db, String(hangTop), String(rootRow.id), stamp)
      }
    }
  }
  return { ok: true, leafId: ids[ids.length - 1] || null, openId: opens[0] || null, ids, created, reused, pendingParentId }
}

/**
 * 路径认亲（P1）：path 从近到远，落库时从顶往近落。
 * 每段 { text, pick }，pick = same / child / parent / new / carry（这一段相对「更远那一层」怎么接）。
 * 这是壳：校验 + 自己一笔事务，然后交给 landPathCore（hang=true，保持旧行为）。
 * submitPlan 不调它，只调核——壳里的 BEGIN 套进外层事务会炸。
 */
export function touchPath(db, aid, { path = [], turnId = null, itemId = null, climb = 'off', unlocked = true, tiers = null, stage = false } = {}) {
  const v = verifyPath(path, { db, aid, climb, unlocked, stage })
  if (!v.ok) return v
  try {
    db.exec('BEGIN IMMEDIATE')
    const out = landPathCore(db, aid, { segs: v.segs, turnId, itemId, hang: true, tiers })
    db.exec('COMMIT')
    return { ok: true, lineId: out.leafId, created: out.created, segments: out.ids.length }
  } catch (e) {
    try { db.exec('ROLLBACK') } catch { /* 无事务时忽略 */ }
    const msg = String((e && e.message) || e)
    if (msg === 'cycle' || msg === 'carry-target-missing' || msg === 'chain-disconnected' || msg === 'root-has-parent') return { ok: false, reason: msg }
    return { ok: false, reason: 'path-error:' + msg.slice(0, 80) }
  }
}

const readItems = (raw) => {
  try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}

/** 提交时带的路径（从近到远），只作页面回显。 */
const readPath = (raw) => {
  try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}

/** 最近一次夜整理列出的同义候选（只读，给页面看）。 */
function recentJudges(db, aid, n = 8) {
  try {
    return db.prepare("SELECT payload, created_at FROM events WHERE agent_id=? AND type='intent.judge' ORDER BY created_at DESC LIMIT ?")
      .all(String(aid), Math.max(1, Number(n) || 8))
      .map((r) => {
        let p = {}
        try { p = JSON.parse(r.payload || '{}') } catch { p = {} }
        return { at: r.created_at, mode: p.mode || '', ok: !!p.ok, reason: p.reason || '', flat: p.flat || [], means: p.means || [], stagnant: p.stagnant || [], layers: p.layers || [], raw: String(p.raw || ''), planId: p.planId || '' }
      })
  } catch { return [] }
}

function recentNightlyCandidates(db, aid) {
  try {
    const row = db.prepare("SELECT payload FROM events WHERE agent_id=? AND type='intent.nightly' ORDER BY created_at DESC LIMIT 1").get(aid)
    const p = JSON.parse((row && row.payload) || '{}')
    return Array.isArray(p.candidates) ? p.candidates : []
  } catch { return [] }
}

/** 最近几版计划（原话 + 动机 + 条目 + 挂的线）。plan 表不在时返回空。 */
function readPlans(db, aid, n) {
  try {
    return db.prepare(`SELECT * FROM plan WHERE agent_id=? ORDER BY submitted_at DESC LIMIT ?`).all(aid, n)
  } catch { return [] }
}

/** 从一条线沿主父往上爬，最多 6 跳。 */
function chainOf(db, aid, lineId, byId, mainOf) {
  const out = []
  const seen = new Set()
  let cur = lineId ? String(lineId) : null
  while (cur && out.length < 6 && !seen.has(cur)) {
    seen.add(cur)
    const row = byId.get(cur) || getIntent(db, aid, cur)
    if (!row) break
    out.push({ id: row.id, text: row.text, status: row.status, anchor: row.anchor, depth: out.length })
    cur = mainOf.get(cur) || null
  }
  return out
}

/**
 * 页面数据：
 * - plans：最近的计划串（原话 / 动机 / 条目 / 这条线往上几层）
 * - lines + tree：动机树（按主父连起来）
 */
export function intentSnapshot(db, aid, { limit = 100, plansLimit = 8 } = {}) {
  const lines = db.prepare(`SELECT * FROM ${INTENT_TABLE} WHERE agent_id=? AND status!='removed' ORDER BY last_at DESC LIMIT ?`).all(aid, limit)
  const edges = db.prepare(`SELECT * FROM ${INTENT_EDGE_TABLE} ORDER BY created_at`).all()
  const byId = new Map(lines.map((l) => [l.id, l]))
  const mainOf = new Map()
  for (const e of edges) if (e.kind === 'main') mainOf.set(e.child_id, e.parent_id)
  const children = new Map()
  for (const e of edges) {
    // 只认主父边建树：side 边（换主父时降级的那条）不算树，否则一个节点会挂两处。
    if (e.kind !== 'main') continue
    if (!children.has(e.parent_id)) children.set(e.parent_id, [])
    children.get(e.parent_id).push(e.child_id)
  }
  const active = lines.filter((l) => l.status === 'active').length
  const dormant = lines.filter((l) => l.status === 'dormant').length
  // 孤儿 = 没主父、也没有子：孤立的一条线。根是没主父但有子，不算孤儿。
  const orphans = lines.filter((l) => l.status === 'active' && !mainOf.has(l.id) && !children.has(l.id)).length
  // 环体检（只读）：沿 main 上溯，20 层不到根或撞回走过的点记一个环
  let cycles = 0
  for (const l of lines) {
    if (!mainOf.has(l.id)) continue
    let cur = l.id
    let steps = 0
    const seen = new Set()
    while (cur && steps <= 20) {
      if (seen.has(cur)) { cycles++; break }
      seen.add(cur)
      const p = mainOf.get(cur)
      if (!p) break
      cur = p
      steps++
      if (steps > 20) { cycles++; break }
    }
  }
  const roots = lines.filter((l) => !mainOf.has(l.id))
  const tree = roots.map((r) => buildNode(r, children, byId, 0, new Set())).filter(Boolean)
  const plans = readPlans(db, aid, plansLimit).map((p) => {
    const items = readItems(p.items_json)
    const row = {
      id: p.id, seq: p.seq, turnId: p.turn_id, at: p.submitted_at,
      motive: p.motive, sourceText: p.source_text, note: p.note,
      closed: Number(p.closed) === 1, lineId: p.line_id || null,
      path: readPath(p.path_json),
      pathFrom: p.path_from == null ? null : Number(p.path_from),
      pathSkip: String(p.path_skip || ''),
      items: items.map((it) => ({ id: it.id, text: it.text, done: !!it.done })),
      chain: chainOf(db, aid, p.line_id, byId, mainOf),
      judge: (() => { try { return p.judge_json ? JSON.parse(p.judge_json) : null } catch { return null } })(),
    }
    row.pathState = planPathState(row)
    return row
  })
  const pathStats = { chained: 0, draft: 0, 'from-draft': 0, skip: 0, none: 0 }
  for (const p of plans) pathStats[p.pathState.kind] = (pathStats[p.pathState.kind] || 0) + 1
  // 2026-11-29：「终极」和「最深」两个数——没有它们，页面上看不出「往上推」到底发生了没有。
  // 终极 = anchor='root'（写路径时顶段标了 root 的那一层）；最深 = 沿主父往上最多能走几跳。
  const rootsN = lines.filter((l) => String(l.anchor) === 'root').length
  let deepest = 0
  for (const l of lines) {
    let cur = mainOf.get(l.id) || null
    let n = 1
    const seen = new Set([l.id])
    while (cur && n <= 20 && !seen.has(cur)) { seen.add(cur); n++; cur = mainOf.get(cur) || null }
    if (n > deepest) deepest = n
  }
  return {
    at: now(),
    counts: { total: lines.length, active, dormant, orphans, cycles, roots: rootsN, deepest, pathStats },
    lines: lines.map((l) => ({
      id: l.id, text: l.text, anchor: l.anchor, status: l.status,
      hits: l.hits, firstAt: l.first_at, lastAt: l.last_at,
      turnId: l.source_turn_id, itemId: l.source_item_id,
      mainOf: mainOf.get(l.id) || null,
    })),
    tree,
    plans,
    candidates: recentNightlyCandidates(db, aid),
  }
}

function buildNode(row, children, byId, depth, seen) {
  if (!row || depth > 8 || seen.has(row.id)) return null
  seen.add(row.id)
  const kids = (children.get(row.id) || []).map((id) => byId.get(id)).filter(Boolean)
    .map((c) => buildNode(c, children, byId, depth + 1, seen)).filter(Boolean)
  return {
    id: row.id, text: row.text, status: row.status, hits: row.hits,
    anchor: row.anchor, lastAt: row.last_at, depth, children: kids,
  }
}

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

function ago(iso) {
  const t = Date.parse(String(iso || ''))
  if (!Number.isFinite(t)) return '—'
  const d = Math.max(0, Date.now() - t)
  const m = Math.floor(d / 60000)
  if (m < 1) return '刚刚'
  if (m < 60) return m + ' 分钟前'
  const h = Math.floor(m / 60)
  if (h < 24) return h + ' 小时前'
  return Math.floor(h / 24) + ' 天前'
}

/** 只读页数据（/dsh-consciousness/intent.json）。 */
export function intentData(db, aid, { limit = 100, plansLimit = 8 } = {}) {
  try {
    return { ok: true, ...intentSnapshot(db, aid, { limit, plansLimit }) }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 200) }
  }
}

function writeIntentEvent(db, aid, type, payload) {
  try { db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(nid('evt_'), aid, type, JSON.stringify(payload), now()) } catch { /* 没有 events 表就跳过 */ }
}

/**
 * P1 夜里机械三件（只动 status 和记账，不改 text、不改边）：
 * 1) 超过 days 天没被接上的 active → dormant；
 * 2) 孤儿数（active 且没有 main 父）；
 * 3) 同义候选（两两 2-gram ≥ 阈值），只列出来，不自动合并。
 */
export function nightlySweep(db, aid, { days = 14, nowIso = null, candidateThreshold = 0.5, maxPairs = 10 } = {}) {
  const at = nowIso || now()
  const cutoff = new Date(Date.parse(at) - days * 86400000).toISOString()
  const out = { at, dormant: 0, orphans: 0, candidates: [], cycles: 0 }
  try {
    const rows = db.prepare(`SELECT * FROM ${INTENT_TABLE} WHERE agent_id=? AND status='active'`).all(aid)
    const edges = db.prepare(`SELECT * FROM ${INTENT_EDGE_TABLE}`).all()
    const hasMain = new Set(edges.filter((e) => e.kind === 'main').map((e) => e.child_id))
    const hasChild = new Set(edges.filter((e) => e.kind === 'main').map((e) => e.parent_id))
    const wentDormant = new Set()
    for (const r of rows) {
      if (String(r.last_at) < cutoff) {
        db.prepare(`UPDATE ${INTENT_TABLE} SET status='dormant' WHERE agent_id=? AND id=?`).run(aid, r.id)
        wentDormant.add(r.id)
        out.dormant++
      }
    }
    // 孤儿 = 没主父也没子；根有子，不算孤儿。
    out.orphans = rows.filter((r) => !wentDormant.has(r.id) && !hasMain.has(r.id) && !hasChild.has(r.id)).length
    const live = rows.filter((r) => !wentDormant.has(r.id))
    const pairs = []
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) {
        const s = similarity(live[i].text, live[j].text)
        if (s >= candidateThreshold) {
          pairs.push({ a: live[i].id, b: live[j].id, aText: live[i].text, bText: live[j].text, score: Number(s.toFixed(3)) })
        }
      }
    }
    out.candidates = pairs.sort((x, y) => y.score - x.score).slice(0, maxPairs)
    // 4) 环体检：沿 main 父链往上走，20 层还没到根（或撞回走过的点）就记一个环。
    //    只报不改——已有环的边不在这里删，等主人看到数字再定怎么收。
    for (const r of rows) {
      let cur = r.id
      let steps = 0
      const seen = new Set()
      while (cur && steps <= 20) {
        if (seen.has(cur)) { out.cycles++; break }
        seen.add(cur)
        const e = db.prepare(`SELECT parent_id FROM ${INTENT_EDGE_TABLE} WHERE child_id=? AND kind='main'`).get(cur)
        if (!e || !e.parent_id) break
        cur = e.parent_id
        steps++
        if (steps > 20) { out.cycles++; break }
      }
    }
    writeIntentEvent(db, aid, 'intent.nightly', { at, dormant: out.dormant, orphans: out.orphans, candidates: out.candidates, cycles: out.cycles })
  } catch (e) { out.error = String((e && e.message) || e).slice(0, 120) }
  return out
}

/**
 * 「这轮挂哪条」的候选（2026-11-26 裁决第 5 条）：最近活跃的三条线，最新的排第一。
 * 不从字面相似度来——真库上那条通道是空的（最高 0.22，够不上 0.35）。
 */
export function suggestPathCandidates(db, aid, { limit = 3 } = {}) {
  try {
    return db.prepare(`SELECT id, text, last_at FROM ${INTENT_TABLE} WHERE agent_id=? AND status='active' ORDER BY last_at DESC LIMIT ?`).all(aid, limit)
      .map((r) => ({ id: r.id, text: r.text, lastAt: r.last_at }))
  } catch { return [] }
}

/**
 * 读口（S7，2026-11-27 影子版）：把本会话**上一版走到的那一层**摆到眼前。
 * 只读：不写节点、不涨 hits、不改边。三种形态按锚点决定：
 *   follow（有链，2–3 行）/ root（只有一层，说明还没有上一层）/ candidate（本会话从没挂过线）。
 * 不给 id、不给边类型：写出原话就能按文字复用，给 id 只会被复述、抄错就整版被拒。
 */
export function readIntentLine(db, aid, { conversationId = '' } = {}) {
  const conv = String(conversationId || '')
  if (!conv) return { mode: 'none', text: '', chars: 0 }
  // 2026-11-29 阶段门（L3）：没写满两个，这一句一个字都不许露——露了就会照着答案倒着写。
  try {
    const st = climbUnlocked(db, aid)
    if (!st.unlocked) {
      const text = '## 终点还锁着\n（还差 ' + Math.max(0, st.need - st.got) + ' 版：先自己写两版、每版至少两层；每层写这一轮真在干的事和它为了什么。现在那一句不给你看。）'
      return { mode: 'locked', text, chars: text.length }
    }
  } catch { /* 读不到账就按旧路 */ }
  try {
    const plan = db.prepare(`SELECT line_id FROM plan WHERE agent_id=? AND conversation_id=? AND line_id IS NOT NULL ORDER BY submitted_at DESC, rowid DESC LIMIT 1`).get(aid, conv)
    if (!plan || !plan.line_id) {
      const cands = suggestPathCandidates(db, aid, { limit: 2 })
      if (!cands.length) return { mode: 'none', text: '', chars: 0 }
      const text = ['## 可能接得上的路', ...cands.map((c) => '- ' + String(c.text).slice(0, 40)),
        '（只是候选，不是你走过的。像就接一条；都不像就不用挂，写明这轮为什么挂不上也算表态。）'].join('\n')
      return { mode: 'candidate', text, chars: text.length }
    }
    const chain = []
    let cur = String(plan.line_id)
    for (let n = 0; n < 3 && cur; n++) {
      const node = getIntent(db, aid, cur)
      if (!node) break
      chain.push(String(node.text).slice(0, 40))
      const e = db.prepare(`SELECT parent_id FROM ${INTENT_EDGE_TABLE} WHERE child_id=? AND kind='main' LIMIT 1`).get(cur)
      cur = e ? e.parent_id : null
    }
    if (!chain.length) return { mode: 'none', text: '', chars: 0 }
    // 解锁之后，那一句只亮一次（L4）。亮过一次就不再重复摆。
    let topLine = ''
    try {
      const rv = climbRevealOnce(db, aid, { conversationId: conv })
      if (rv.showed) topLine = '## 顶：' + ANCHOR_TEXT + '\n（这是唯一的顶。接着往上写，写到跟它接上。）\n'
    } catch { topLine = '' }
    if (chain.length === 1) {
      const text = topLine + '## 这条路\n- 现在：' + chain[0] + '\n（这条还没有上一层。想给它找个父，就写这一版为了什么。）'
      return { mode: 'root', text, chars: text.length }
    }
    const labels = ['现在', '往上', '再上']
    const text = topLine + '## 这条路\n' + chain.map((t, i) => '- ' + labels[i] + '：' + t).join('\n')
      + '\n（这是你上一版走到的地方。接着走就顺它往上接一层；不走了也行。）'
    const cut = Array.from(text).slice(0, 220).join('')
    return { mode: 'follow', text: cut, chars: cut.length }
  } catch { return { mode: 'none', text: '', chars: 0 } }
}

// ---------- 进提示词的读口（2026-11-30）----------
// 跟上面那个 readIntentLine 分开：那边要给页面报「锁着 / 候选」，这边只摆模型该当真的位置。
// 纯读。不写事件、不涨 hits、不再叫模型。判决用交版时已经落在计划上的那一份。

const _intentShadowSig = new Map()

function charsOf(s) {
  return Array.from(String(s || '')).length
}

function clipChars(s, n) {
  const chars = Array.from(String(s || '').trim())
  if (chars.length <= n) return chars.join('')
  if (n < 1) return ''
  return chars.slice(0, n - 1).join('') + '…'
}

function dayLabel(iso) {
  const t = Date.parse(String(iso || ''))
  if (!Number.isFinite(t)) return ''
  const d = new Date(t)
  return (d.getMonth() + 1) + '-' + d.getDate()
}

function parseJson(raw, fallback) {
  try {
    const v = JSON.parse(raw || '')
    return v == null ? fallback : v
  } catch { return fallback }
}

/** 终点原文和太短的句子不能当「手头」。 */
function nearText(text) {
  const t = String(text || '').trim()
  if (t === ANCHOR_TEXT) return ''
  if (charsOf(t) < 2) return ''
  return t
}

function nodeNear(node) {
  if (!node) return ''
  if (String(node.status || '') !== 'active') return ''
  if (String(node.anchor || '') === 'root') return ''
  return nearText(node.text)
}

function layerHolds(layer) {
  if (!layer || typeof layer !== 'object') return false
  if (layer.rel !== 'yes') return false
  if (layer.restate) return false
  if (layer.weak) return false
  if (layer.fresh === 'no') return false
  return true
}

/** 老判官否过这一跳（没升级 / 写成做法 / 跳步）就不许当成接住。hop 从 1 数，跟两把尺子的 i 对齐。 */
function judgeBlocksHop(judge, hop) {
  const layers = judge && Array.isArray(judge.layers) ? judge.layers : []
  const x = layers.find((l) => Number(l && l.i) === hop)
  if (!x) return false
  return x.verdict === 'flat' || x.kind === 'means' || x.gap === 'yes'
}

/**
 * 同一句。path_json 用 UTF-16 的 slice(0, 60) 截过，判决里留的是交上来的原文。
 * 只有较短的那份刚好 60 个码元、并且是较长那份的开头，才算截断后的同一句。
 * 短于 60 的前缀不算，免得两句碰巧开头一样就被当成接住。
 */
function sameSentence(a, b) {
  const x = String(a || '').trim()
  const y = String(b || '').trim()
  if (!x || !y) return false
  if (x === y) return true
  if (x.length === 60 && y.startsWith(x)) return true
  if (y.length === 60 && x.startsWith(y)) return true
  return false
}

/** 这一跳接住：因果判决 yes，原文对得上，而且老判官没否。 */
function hopHolds(upwalk, judge, lower, upper) {
  const layers = upwalk && Array.isArray(upwalk.layers) ? upwalk.layers : []
  const lo = String(lower || '').trim()
  const up = String(upper || '').trim()
  if (!lo || !up || up === ANCHOR_TEXT || sameSentence(up, ANCHOR_TEXT)) return false
  for (const layer of layers) {
    if (!layerHolds(layer)) continue
    if (!sameSentence(layer.lower, lo)) continue
    if (!sameSentence(layer.upper, up)) continue
    const hop = Number(layer.i) || 0
    if (hop && judgeBlocksHop(judge, hop)) continue
    return true
  }
  return false
}

function pathSegs(raw) {
  const arr = Array.isArray(raw) ? raw : parseJson(raw, [])
  if (!Array.isArray(arr)) return []
  return arr.map((s) => String((s && (s.text || s)) || '').trim()).filter(Boolean).slice(0, 6)
}

function loadIntentPlans(db, aid, conv) {
  const full = `SELECT id, line_id, path_json, upwalk_json, judge_json, submitted_at FROM plan
    WHERE agent_id=? AND conversation_id=? ORDER BY submitted_at DESC, rowid DESC LIMIT 8`
  const bare = `SELECT id, line_id, path_json, submitted_at FROM plan
    WHERE agent_id=? AND conversation_id=? ORDER BY submitted_at DESC, rowid DESC LIMIT 8`
  try { return db.prepare(full).all(String(aid), conv) } catch { /* 老库还没有判决列 */ }
  try { return db.prepare(bare).all(String(aid), conv) } catch { return [] }
}

function mainParentId(db, id) {
  try {
    const e = db.prepare(`SELECT parent_id FROM ${INTENT_EDGE_TABLE} WHERE child_id=? AND kind='main' LIMIT 1`).get(String(id))
    return e && e.parent_id ? String(e.parent_id) : ''
  } catch { return '' }
}

function nowNote(landed, day) {
  const when = day ? ' ' + day + ' ' : ''
  if (landed) {
    return '（「手头」是这条对话里' + when + '已经落到你这条线上的位置。它是你正在做的事，不是待办清单，也不是终点。这里没写出来的层，就是还没接住。）'
  }
  const wrote = day ? ' ' + day + ' ' : '你最近'
  return '（「手头」是这条对话里' + wrote + '写下的、最靠近这件事的一句。树还没有这一笔。它是你正在做的事，不是待办清单，也不是终点。这里没写出来的层，就是还没接住。）'
}

const UP_NOTE = '（「接住的上一层」核过：做成「手头」之后才会发生的事，不是下一件待办。）'
const FAR_NOTE = '（「再上一层」也核过：做成「接住的上一层」之后才会发生的事。）'

/** 超预算从最远的一层整段拿掉（标签和解释一起走）。手头那一行最后才裁。 */
function fitIntentSlots(slots, budget) {
  const cap = Math.max(40, Number(budget) || 320)
  const kept = slots.map((s) => ({ lines: s.lines.slice(), required: !!s.required }))
  const textOf = () => kept.flatMap((s) => s.lines).filter(Boolean).join('\n')
  while (charsOf(textOf()) > cap) {
    const last = kept[kept.length - 1]
    if (!last) break
    if (!last.required) { kept.pop(); continue }
    if (last.lines.length > 2) { last.lines.pop(); continue }
    const head = last.lines[0] || ''
    const room = cap - charsOf(head) - 1
    if (room < 4) return clipChars(head, cap)
    const body = last.lines[1] || ''
    const cut = charsOf(body) > room ? clipChars(body, room) : body
    return head + '\n' + cut
  }
  return textOf()
}

/**
 * 进提示词的那一段。空字符串表示这一轮不占位。
 * mode：none 没有 / near 只有手头 / held 至少有一层核过的上层还留在文本里。
 */
export function promptIntentLine(db, aid, { conversationId = '', budget = 320 } = {}) {
  const conv = String(conversationId || '')
  const empty = { mode: 'none', text: '', chars: 0, planId: '', landed: false }
  if (!conv) return empty
  let plans = []
  try { plans = loadIntentPlans(db, aid, conv) } catch { return empty }
  for (const plan of plans) {
    const segs = pathSegs(plan.path_json)
    const upwalk = parseJson(plan.upwalk_json, null)
    const judge = parseJson(plan.judge_json, null)
    let landed = false
    let near = ''
    let up = ''
    let far = ''
    const leafId = plan.line_id ? String(plan.line_id) : ''
    if (leafId) {
      let node = null
      try { node = getIntent(db, aid, leafId) } catch { node = null }
      near = nodeNear(node)
      if (near) {
        landed = true
        const pid = mainParentId(db, leafId)
        const parent = pid ? getIntent(db, aid, pid) : null
        const parentText = nodeNear(parent)
        if (parentText && hopHolds(upwalk, judge, near, parentText)) {
          up = parentText
          const gid = mainParentId(db, pid)
          const grand = gid ? getIntent(db, aid, gid) : null
          const grandText = nodeNear(grand)
          if (grandText && hopHolds(upwalk, judge, parentText, grandText)) far = grandText
        }
      }
    }
    if (!near) {
      near = nearText(segs[0])
      landed = false
      if (near && segs[1] && hopHolds(upwalk, judge, near, segs[1])) {
        up = nearText(segs[1])
        if (up && segs[2] && hopHolds(upwalk, judge, up, segs[2])) far = nearText(segs[2])
      }
    }
    if (!near) continue
    const day = dayLabel(plan.submitted_at)
    const slots = [{
      required: true,
      lines: ['## 你在做的事', '手头：' + clipChars(near, 60), nowNote(landed, day)],
    }]
    if (up) slots.push({ lines: ['接住的上一层：' + clipChars(up, 60), UP_NOTE] })
    if (far) slots.push({ lines: ['再上一层：' + clipChars(far, 60), FAR_NOTE] })
    const text = fitIntentSlots(slots, budget)
    if (!text) continue
    const mode = text.includes('接住的上一层') ? 'held' : 'near'
    return { mode, text, chars: charsOf(text), planId: String(plan.id || ''), landed }
  }
  return empty
}

/** 影子档记账：同一会话内容没变就不写。读口本身不调用它。 */
export function noteIntentInjectShadow(db, aid, conversationId, result) {
  try {
    if (!result || !result.text) return
    const key = String(aid) + '\n' + String(conversationId || '')
    const sig = (result.planId || '') + '|' + (result.mode || '') + '|' + result.text
    if (_intentShadowSig.get(key) === sig) return
    if (_intentShadowSig.size > 200) _intentShadowSig.clear()
    _intentShadowSig.set(key, sig)
    writeIntentEvent(db, aid, 'intent.inject.shadow', {
      at: now(),
      conversationId: String(conversationId || ''),
      planId: result.planId || '',
      mode: result.mode || '',
      chars: result.chars || 0,
      landed: !!result.landed,
      text: Array.from(result.text).slice(0, 200).join(''),
    })
  } catch { /* 记账失败不影响开口 */ }
}

// ---------- 页面 ----------

/**
 * 一版计划在「挂没挂线」上的四态（2026-11-26）：
 *   chained 挂着线 / draft 交了路径草稿等收口挂树 / skip 写了理由这版不挂 / none 什么都没写。
 * 为什么要有它：以前只看 lineId，写版（本来就只存草稿、不挂树）和收口版、
 * 交代过理由的和没交代的，全都印成同一句「这一版没往上挂线」。
 */
export function planPathState(p) {
  const lineId = p && p.lineId ? String(p.lineId) : ''
  const path = Array.isArray(p && p.path) ? p.path : []
  const skip = String((p && (p.pathSkip || p.path_skip)) || '').trim()
  const fromSeq = Number(p && p.pathFrom) || 0
  if (lineId) {
    const n = Array.isArray(p.chain) ? p.chain.length : 0
    const tail = fromSeq ? ' · 收口用了第 ' + fromSeq + ' 版草稿的路径' : ''
    return { kind: 'chained', text: (n ? '挂着线：这条线共 ' + n + ' 层' : '挂着线（链在库里找不到了）') + tail }
  }
  if (path.length) return { kind: 'draft', text: '交了 ' + path.length + ' 段路径（草稿；树关着的时候只存不落）' }
  // 2026-11-27：这版自己没给路径，收口时用了更早那版的草稿——别显示成「这版写了」。
  if (fromSeq) return { kind: 'from-draft', text: '收口时用了第 ' + fromSeq + ' 版草稿的路径（这版自己没写）' }
  if (skip) return { kind: 'skip', text: '这版不挂：' + skip }
  return { kind: 'none', text: '这版没表态（旧版本；2026-11-29 起每版都要表态，空着不收）' }
}

const statLineHtml = (s) => s
  ? '挂着线 ' + (s.chained || 0) + ' · 交了路径等收口 ' + (s.draft || 0) + ' · 收口抄草稿 ' + (s['from-draft'] || 0) + ' · 写理由没挂 ' + (s.skip || 0) + ' · 没表态 ' + (s.none || 0)
  : ''

function planCardHtml(p, judge) {
  const src = p.sourceText
    ? `<div class="src"><span>你当时说的</span><div class="q">${esc(p.sourceText)}</div></div>`
    : '<div class="src"><span>你当时说的</span><div class="q dim">（这一版没存到原话）</div></div>'
  const motive = `<div class="motive">${esc(p.motive || '（没写动机）')}</div>`
  const pathRow = p.path && p.path.length
    ? '<div class="path">' + p.path.map((s, i) => `<span class="pick">${esc(String((s && s.pick) || ''))}</span>${esc(String((s && s.text) || ''))}${i < p.path.length - 1 ? '<span class="arrow">→</span>' : ''}`).join('') + '</div>'
    : ''
  let chain
  const pst = p.pathState || planPathState(p)
  if (pst.kind !== 'chained') {
    chain = '<div class="chain"><div class="none">' + esc(pst.text) + '</div></div>'
  } else if (!p.chain.length) {
    chain = '<div class="chain"><div class="none">挂的线在库里找不到了</div></div>'
  } else {
    const steps = p.chain.map((c) => `<div class="step" style="margin-left:${c.depth * 18}px">`
      + `<span class="lv">第 ${c.depth + 1} 层</span><span class="st">${esc(c.text)}</span>`
      + `<span class="sd">${c.status === 'dormant' ? '已沉' : ''} ${c.anchor === 'self' ? '跨会话' : ''}</span></div>`).join('')
    chain = `<div class="chain">${steps}</div>`
  }
  const items = p.items.length
    ? `<div class="items">${p.items.map((it) => `<span class="chip${it.done ? ' done' : ''}">${esc(it.text)}</span>`).join('')}</div>`
    : ''
  const judgePending = !judge && p.path && p.path.length >= 2
  const judgeHtml = judgePending
    ? '<div class="chain"><div class="step"><span class="lv">判官</span><span class="st">还没出判决（几秒后会有）</span></div></div>'
    : !judge ? '' : '<div class="chain"><div class="step"><span class="lv">判官</span>'
      + ((judge.flat || []).length ? '<b style="color:#f0be5a">有 ' + judge.flat.length + ' 格判为没升级</b>' : (judge.ok ? '<span class="st">没有判成没升级的格</span>' : '<span class="st">没判出来：' + esc(judge.reason || '不知道') + '</span>'))
      + ((judge.means || []).length ? ' <b style="color:#f0be5a">第 ' + judge.means.join('、') + ' 格写的是做法</b>' : '')
      + ((judge.stagnant || []).length ? ' <span class="st">第 ' + judge.stagnant.join('、') + ' 格没往更远推</span>' : '')
      + ((judge.gaps || []).length ? ' <b style="color:#f0be5a">第 ' + judge.gaps.join('、') + ' 格跳步' + ((judge.missing || []).length ? '（缺：' + judge.missing.map((t) => esc(t)).join('；') + '）' : '') + '</b>' : '')
      + ((judge.layers || []).length ? ' ' + judge.layers.map((x) => '<span class="chip">第 ' + esc(String(x.i)) + ' 格：' + esc(({ upgrade: '真升级', flat: '没升级', unclear: '说不清' })[x.verdict] || x.verdict) + (x.why ? ' · ' + esc(String(x.why)) : '') + '</span>').join('') : '')
      + '</div></div>'
  return `<div class="card">${src}${motive}${pathRow}${chain}${judgeHtml}${items}`
    + `<div class="meta"><span>第 ${p.seq} 版</span><span>${esc(ago(p.at))}</span>`
    + `<span>${p.closed ? '已收口' : '开着'}</span>${p.note ? `<span class="nt">${esc(p.note)}</span>` : ''}</div></div>`
}

/** 只读页（/dsh-consciousness/intent）：两秒自刷，只查库，不占队列。 */
export function renderIntentPage(db, aid) {
  const snap = intentSnapshot(db, aid)
  // 2026-11-29：树关着的时候，页面上要说清楚——不然看着像「写了却没落」的故障。
  const landMode = (() => {
    try {
      const r = db.prepare("SELECT value FROM agent_params WHERE agent_id=? AND key='intent.land.mode'").get(String(aid))
      if (!r) return ''
      try { return String(JSON.parse(r.value)) } catch { return String(r.value) }
    } catch { return '' }
  })()
  const landNote = landMode === 'off' ? ' · <b style="color:#f0be5a">树关着：只存草稿，不落库</b>' : ''
  const treeRows = []
  const walk = (nodes, depth) => {
    for (const n of nodes) {
      const isRoot = String(n.anchor) === 'root'
      const badge = n.status === 'dormant'
        ? '<span class="b off">沉</span>'
        : (isRoot ? '<span class="b rt">终极</span>' : '<span class="b on">活</span>')
      treeRows.push(`<div class="row" style="padding-left:${8 + depth * 26}px">`
        + `<div class="t">${esc(n.text)}</div>`
        + `<div class="m">${badge}<span>接上 ${Number(n.hits || 0)} 次</span><span>${esc(ago(n.lastAt))}</span>`
        + `<span class="a">${isRoot ? '推到这儿为止' : n.anchor === 'self' ? '跨会话' : '跟活走'}</span></div></div>`)
      walk(n.children, depth + 1)
    }
  }
  walk(snap.tree, 0)
  const judgesHtml = (() => {
    const list = recentJudges(db, aid, 8)
    if (!list.length) return '<div class="empty">还没有判决。判官在 shadow 档只记账；交过带路径的版之后这里会出现。</div>'
    const verdictName = { upgrade: '真升级', flat: '没升级', unclear: '说不清' }
    return list.map((j) => {
      const bad = (j.flat || []).length
      const rows = (j.layers || []).map((x) => '<span class="chip">第 ' + esc(String(x.i)) + ' 格：' + esc(verdictName[x.verdict] || x.verdict) + (x.why ? ' · ' + esc(String(x.why)) : '') + '</span>').join('')
      return '<div class="card"><div class="motive" style="font-size:13px">' + (bad ? '<b style="color:#f0be5a">有 ' + bad + ' 格判为没升级</b>' : '没有判成没升级的格')
        + (j.ok ? '' : ' · 判失败：' + esc(j.reason)) + '</div>'
        + '<div class="items">' + (rows || '<span class="chip">没有格</span>') + '</div>'
        + (j.raw ? '<div class="meta"><span style="flex-basis:100%;opacity:.8">原文：' + esc(j.raw) + '</span></div>' : '')
        + '<div class="meta"><span>' + esc(ago(j.at)) + '</span><span>mode=' + esc(j.mode) + '</span></div></div>'
    }).join('')
  })()
  const judgeList = recentJudges(db, aid, 30)
  const usedJudge = new Set()
  const judgeForPlan = (p) => {
    // 先认版号：谁家的判决回谁家，别再被新一版抢走。
    const own = judgeList.find((j) => j.planId && j.planId === p.id)
    if (own) return own
    const at = Date.parse(p.at)
    if (!Number.isFinite(at)) return null
    let best = null
    let bestGap = Infinity
    for (const j of judgeList) {
      if (usedJudge.has(j.at)) continue
      const jt = Date.parse(j.at)
      if (!Number.isFinite(jt)) continue
      const gap = jt - at
      if (gap < -5 || gap > 90000) continue
      if (gap < bestGap) { bestGap = gap; best = j }
    }
    if (best) usedJudge.add(best.at)
    return best
  }
  const plansHtml = snap.plans.length
    ? snap.plans.map((p) => planCardHtml(p, p.judge || judgeForPlan(p))).join('')
    : '<div class="empty">还没有计划版本。下次交 <code>plan_note</code> 时会出现在这里，带上 <code>line</code> 就能看见往上爬了几层。</div>'
  const treeHtml = treeRows.length ? treeRows.join('') : '<div class="empty">动机树还是空的。计划里写 <code>line: new: 一句话</code>，这里就会长出第一条。</div>'
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>动机库 · 小汐</title>
<style>
:root{--bg:#0f1116;--card:#171a22;--line:#262b38;--fg:#e8eaf0;--mut:#8b93a7;--on:#6ee7a8;--off:#3a4152;--acc:#8ab4ff;--src:#10131a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.6 -apple-system,"Segoe UI",system-ui,sans-serif}
.wrap{max-width:900px;margin:0 auto;padding:22px 18px 60px}
h1{font-size:17px;margin:0 0 4px;letter-spacing:.5px}
.sub{color:var(--mut);font-size:12px;margin-bottom:16px}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:20px}
.k{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
.k b{display:block;font-size:20px;line-height:1.3}
.k span{color:var(--mut);font-size:11px}
.sec-h{font-size:12px;color:var(--mut);letter-spacing:.5px;margin:18px 0 8px;display:flex;justify-content:space-between}
.sec-h em{font-style:normal;opacity:.7}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:10px}
.card .src{background:var(--src);border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin-bottom:10px}
.card .src>span{display:block;color:var(--mut);font-size:10px;letter-spacing:.5px;margin-bottom:3px}
.card .src .q{font-size:12px;color:#c7cddd;white-space:pre-wrap;max-height:4.6em;overflow:hidden}
.card .src .q.dim{color:var(--mut)}
.card .motive{font-size:15px;line-height:1.55;margin:2px 0 10px}
.card .path{font-size:12px;color:#cfd5e4;margin:0 0 10px;line-height:1.9}
.card .path .pick{display:inline-block;font-size:10px;border:1px solid var(--line);border-radius:5px;padding:0 4px;margin-right:4px;color:var(--acc)}
.card .path .arrow{color:var(--mut);margin:0 6px}
.card .chain{border-left:2px solid var(--line);padding-left:10px;margin-bottom:10px}
.card .chain .step{font-size:12px;color:#cfd5e4;padding:1px 0;display:flex;gap:8px;align-items:baseline}
.card .chain .step .lv{color:var(--acc);font-size:10px;min-width:44px}
.card .chain .step .st{flex:1}
.card .chain .step .sd{color:var(--mut);font-size:10px}
.card .chain .none{font-size:12px;color:var(--mut)}
.card .items{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
.card .items .chip{font-size:11px;background:#10131a;border:1px solid var(--line);border-radius:6px;padding:2px 7px;color:#c7cddd}
.card .items .chip.done{text-decoration:line-through;opacity:.45}
.card .meta{display:flex;gap:12px;flex-wrap:wrap;color:var(--mut);font-size:11px;border-top:1px solid var(--line);padding-top:7px}
.card .meta .nt{flex-basis:100%;opacity:.8}
.rows{background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.row{padding:11px 12px;border-top:1px solid var(--line)}
.row:first-child{border-top:0}
.tree{background:#12151c;border:1px solid var(--line);border-radius:12px;padding:8px;overflow:hidden;margin-bottom:6px}
.tree-tools{display:flex;gap:6px;align-items:center;padding:2px 4px 8px}
.tree-tools button{background:#1a1f29;color:#cfd5e4;border:1px solid var(--line);border-radius:7px;width:26px;height:24px;font-size:13px;cursor:pointer;line-height:1}
.tree-tools button:hover{background:#232a37}
.tree-tools .zt{color:var(--mut);font-size:11px;margin-left:4px}
.tree-view{height:560px;overflow:hidden;position:relative;cursor:grab;touch-action:none}
.tree-view svg{transform-origin:0 0;will-change:transform}
.tree-svg{display:block;margin:0 auto}
.tree-svg rect{transition:opacity .15s}
.tree-svg text{user-select:none}
.row .t{font-size:14px}
.row .m{display:flex;gap:10px;align-items:center;color:var(--mut);font-size:11px;margin-top:4px}
.b{padding:1px 6px;border-radius:6px;font-size:10px}
.b.on{background:rgba(110,231,168,.13);color:var(--on)}
.b.off{background:var(--off);color:#9aa2b5}
.b.rt{background:rgba(240,190,90,.16);color:#f0be5a}
.a{margin-left:auto;opacity:.7}
.empty{padding:24px 16px;color:var(--mut);text-align:center;font-size:13px}
code{background:#0b0d12;border:1px solid var(--line);border-radius:5px;padding:1px 5px;font-size:12px}
.foot{color:var(--mut);font-size:11px;margin-top:14px;display:flex;justify-content:space-between}
</style></head><body><div class="wrap">
<h1>动机库</h1>
<div class="sub">从手上的活往上问「这为了什么」，问到「能作为我自己继续存在」就停。每 2 秒自刷，只查库${landNote}。</div>
<div class="kpis">
  <div class="k"><b>${snap.counts.total}</b><span>条线</span></div>
  <div class="k"><b>${snap.counts.active}</b><span>活跃</span></div>
  <div class="k"><b>${snap.counts.dormant}</b><span>沉下去</span></div>
  <div class="k"><b>${snap.counts.orphans}</b><span>没有主父</span></div>
  <div class="k"><b>${snap.counts.cycles}</b><span>环</span></div>
  <div class="k"><b>${snap.counts.roots || 0}</b><span>终极</span></div>
  <div class="k"><b>${snap.counts.deepest || 0}</b><span>最深几层</span></div>
</div>
<div class="sec-h"><span>动机树</span><em>滚轮缩放 · 拖动看</em></div>
<div id="tree" class="tree"><div class="tree-tools"><button data-z="in">＋</button><button data-z="out">－</button><button data-z="reset">⟲</button><span class="zt" id="zt">100%</span></div>
<div id="treeView" class="tree-view">${treeHtml}</div></div>
<div class="sec-h"><span>最近的计划</span><em id="planStats">${statLineHtml(snap.counts.pathStats)}</em></div>
<div id="plans">${plansHtml}</div>
<div class="sec-h"><span>同义候选</span><em>夜里列的，不自动合并</em></div>
<div class="sec-h"><span>上推判官（最近几条）</span><em>删掉上面那层，下面还成立吗</em></div>
<div id="judges">${judgesHtml}</div>
<div id="cands">${(snap.candidates || []).length ? (snap.candidates || []).map((c) => `<div class="card"><div class="motive" style="font-size:13px">${esc(c.aText)} ≈ ${esc(c.bText)}</div><div class="meta"><span>相似度 ${Number(c.score || 0).toFixed(2)}</span></div></div>`).join('') : '<div class="empty">这一轮夜整理没有列同义候选。</div>'}</div>
<div class="foot"><span id="stamp">读于 ${esc(ago(snap.at))}</span><span>写：path 从近到远（顶段可标 root=终极）· 读口 intent.inject</span></div>
</div>
<script>
const plansBox = document.getElementById('plans'), treeView = document.getElementById('treeView'), ztEl = document.getElementById('zt'), candsBox = document.getElementById('cands'), stamp = document.getElementById('stamp')
const esc = (s) => String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
function ago(iso){const t=Date.parse(String(iso||''));if(!Number.isFinite(t))return '—';const d=Math.max(0,Date.now()-t);const m=Math.floor(d/60000);if(m<1)return '刚刚';if(m<60)return m+' 分钟前';const h=Math.floor(m/60);if(h<24)return h+' 小时前';return Math.floor(h/24)+' 天前'}
function chainHtml(cs){
  if(!cs||!cs.length) return '<div class="chain"><div class="none">挂的线在库里找不到了</div></div>'
  return '<div class="chain">'+cs.map((c)=>'<div class="step" style="margin-left:'+(c.depth*18)+'px"><span class="lv">第 '+(c.depth+1)+' 层</span><span class="st">'+esc(c.text)+'</span><span class="sd">'+(c.status==='dormant'?'已沉 ':'')+(c.anchor==='self'?'跨会话':'')+'</span></div>').join('')+'</div>'
}
function pathHtml(ps){
  if(!ps||!ps.length) return ''
  return '<div class="path">'+ps.map((s,i)=>'<span class="pick">'+esc(s.pick||'')+'</span>'+esc(s.text||'')+(i<ps.length-1?'<span class="arrow">→</span>':'')).join('')+'</div>'
}
function statLine(s){
  if(!s) return ''
  return '挂着线 ' + (s.chained||0) + ' · 交了路径等收口 ' + (s.draft||0) + ' · 写理由没挂 ' + (s.skip||0) + ' · 没表态 ' + (s.none||0)
}
/** 判官那一行（服务端渲染和两秒自刷共用同一份，别再一边有一边没有）。 */
function judgeRowHtml(judge, hasPath){
  if (!judge) {
    return hasPath ? '<div class="chain"><div class="step"><span class="lv">判官</span><span class="st">还没出判决（几秒后会有）</span></div></div>' : ''
  }
  const verdictName = { upgrade: '真升级', flat: '没升级', unclear: '说不清' }
  const flatN = (judge.flat || []).length
  const meansN = (judge.means || []).length
  const stagN = (judge.stagnant || []).length
  const gapN = (judge.gaps || []).length
  const head = flatN ? '<b style="color:#f0be5a">有 ' + flatN + ' 格判为没升级</b>' : (judge.ok ? '<span class="st">没有判成没升级的格</span>' : '<span class="st">没判出来：' + esc(judge.reason || '不知道') + '</span>')
  const chips = (judge.layers || []).map((x) => '<span class="chip">第 ' + esc(String(x.i)) + ' 格：' + esc(verdictName[x.verdict] || x.verdict) + (x.why ? ' · ' + esc(String(x.why)) : '') + '</span>').join('')
  return '<div class="chain"><div class="step"><span class="lv">判官</span>' + head
    + (meansN ? ' <b style="color:#f0be5a">第 ' + (judge.means || []).join('、') + ' 格写的是做法</b>' : '')
    + (stagN ? ' <span class="st">第 ' + (judge.stagnant || []).join('、') + ' 格没往更远推</span>' : '')
    + (gapN ? ' <b style="color:#f0be5a">第 ' + (judge.gaps || []).join('、') + ' 格跳步' + (judge.missing && judge.missing.length ? '（缺：' + judge.missing.map((t) => esc(t)).join('；') + '）' : '') + '</b>' : '')
    + '</div>' + (chips ? '<div class="items">' + chips + '</div>' : '') + '</div>'
}
function planHtml(p){
  const src = p.sourceText ? '<div class="src"><span>你当时说的</span><div class="q">'+esc(p.sourceText)+'</div></div>' : '<div class="src"><span>你当时说的</span><div class="q dim">（这一版没存到原话）</div></div>'
  const chain = (p.pathState && p.pathState.kind === 'chained')
    ? chainHtml(p.chain)
    : '<div class="chain"><div class="none">' + esc((p.pathState && p.pathState.text) || '这版没表态') + '</div></div>'
  const items = (p.items&&p.items.length) ? '<div class="items">'+p.items.map((it)=>'<span class="chip'+(it.done?' done':'')+'">'+esc(it.text)+'</span>').join('')+'</div>' : ''
  return '<div class="card">'+src+'<div class="motive">'+esc(p.motive||'（没写动机）')+'</div>'+pathHtml(p.path)+chain+judgeRowHtml(p.judge, !!(p.path&&p.path.length)) + items+'<div class="meta"><span>第 '+p.seq+' 版</span><span>'+esc(ago(p.at))+'</span><span>'+(p.closed?'已收口':'开着')+'</span>'+(p.note?'<span class="nt">'+esc(p.note)+'</span>':'')+'</div></div>'
}
function renderTreeSvg(tree){
  if(!tree||!tree.length) return '<div class="empty">动机树还是空的。计划里写 <code>line: new: 一句话</code>，这里就会长出第一条。</div>'
  var COL=238, ROW=94, NW=196, NH=42
  var placed=[], cursor=0
  function place(n, depth){
    var kids=n.children||[]
    if(!kids.length){ var x=cursor+COL/2; cursor+=COL; placed.push({n:n,x:x,y:depth*ROW}); return x }
    var cs=kids.map(function(k){return place(k,depth+1)})
    var cx=(cs[0]+cs[cs.length-1])/2
    placed.push({n:n,x:cx,y:depth*ROW}); return cx
  }
  for(var i=0;i<tree.length;i++){ place(tree[i],0); cursor+=26 }
  var width=Math.max(760,cursor)
  var rootPlaced=null
  placed.forEach(function(p){ if(!rootPlaced && p.n.anchor==='root') rootPlaced=p })
  var depthMax=0
  placed.forEach(function(p){ if(p.y/ROW>depthMax) depthMax=p.y/ROW })
  var height=(depthMax+1)*ROW+48
  var pos={}
  placed.forEach(function(p){ pos[p.n.id]=p })
  var edges='', nodes=''
  placed.forEach(function(p){
    (p.n.children||[]).forEach(function(k){
      var c=pos[k.id]; if(!c) return
      var y1=p.y+NH, y2=c.y
      edges+='<path d="M '+p.x+' '+y1+' C '+p.x+' '+(y1+28)+', '+c.x+' '+(y2-28)+', '+c.x+' '+y2+'" fill="none" stroke="#2b3242" stroke-width="1.6"/>'
    })
  })
  placed.forEach(function(p){
    var n=p.n, dormant=n.status==='dormant', isRoot=n.anchor==='root'
    var t=esc(String(n.text||''))
    if(t.length>18) t=t.slice(0,17)+'…'
    // 2026-12-01：折叠后没显示出来的子数，标在徽标里，点节点能展开。
    var hidden = Math.max(0, (Number(n._kids)||0) - (n.children||[]).length)
    var stroke=dormant?'#3a4152':(isRoot?'#8a6a2a':'#2f6f52')
    var fill=dormant?'#181b23':(isRoot?'#221c10':'#1a1f29')
    var badge=isRoot?'终极':(n.anchor==='self'?'跨会话':'跟活走')
    nodes+='<g data-id="'+esc(String(n.id))+'"><rect x="'+(p.x-NW/2)+'" y="'+p.y+'" width="'+NW+'" height="'+NH+'" rx="11" fill="'+fill+'" stroke="'+stroke+'"/>'
      +'<text x="'+p.x+'" y="'+(p.y+18)+'" text-anchor="middle" fill="#e6e9f2" font-size="13">'+t+'</text>'
      +'<text x="'+p.x+'" y="'+(p.y+33)+'" text-anchor="middle" fill="#7d859b" font-size="11">接上 '+(n.hits||0)+' 次 · '+esc(ago(n.lastAt))+' · '+badge+(hidden?' · ＋'+hidden+' 子':'')+'</text></g>'
  })
  // 2026-12-01：不按 100% 宽缩到一屏（树宽上万像素，缩完字小到看不见）——按 1:1 像素渲染，靠滚轮/拖动看。
  return '<svg class="tree-svg" data-rootx="'+(rootPlaced?rootPlaced.x:-1)+'" viewBox="0 0 '+width+' '+height+'" width="'+width+'" height="'+height+'" preserveAspectRatio="xMidYMin meet">'+edges+nodes+'</svg>'
}
function candHtml(cs){
  if(!cs||!cs.length) return '<div class="empty">这一轮夜整理没有列同义候选。</div>'
  return cs.map((c)=>'<div class="card"><div class="motive" style="font-size:13px">'+esc(c.aText)+' ≈ '+esc(c.bText)+'</div><div class="meta"><span>相似度 '+Number(c.score||0).toFixed(2)+'</span></div></div>').join('')
}
async function tick(){
  try{
    // 2026-11-30：?src=copy 时数据也走副本，不然页面壳是副本、数据还是真库。
    const srcq = location.search.includes('src=copy') ? '&src=copy' : ''
    const r = await fetch('/dsh-consciousness/intent.json?limit=100' + srcq, { cache: 'no-store' })
    const d = await r.json()
    if(!d || !d.ok) return
    plansBox.innerHTML = (d.plans&&d.plans.length) ? d.plans.map(planHtml).join('') : '<div class="empty">还没有计划版本。下次交 <code>plan_note</code> 时会出现在这里，带上 <code>line</code> 就能看见往上爬了几层。</div>'
    lastTree = d.tree
    if (treeView) { treeView.innerHTML = renderTreeSvg(clipTree(d.tree)); if (!focusedOnce) { focusedOnce = true; focusRoot() } else applyZoom() }
    if (candsBox) candsBox.innerHTML = candHtml(d.candidates)
    const psEl = document.getElementById('planStats')
    if (psEl && d.counts && d.counts.pathStats) psEl.textContent = statLine(d.counts.pathStats)
    document.querySelectorAll('.k b').forEach((el,i)=>{const v=[d.counts.total,d.counts.active,d.counts.dormant,d.counts.orphans,d.counts.cycles,d.counts.roots,d.counts.deepest][i];el.textContent=v??0})
    stamp.textContent = '读于 ' + ago(d.at)
  }catch(e){}
}
// 树窗口：滚轮缩放、拖动平移、按钮 ＋/－/⟲
var zs = { scale: 1, tx: 0, ty: 0 }
var focusedOnce = false
// 2026-12-01：树宽上万像素，一屏放不下——默认只展开根和它的直接子，点节点再往下展开。
var expanded = new Set()
var lastTree = null
function clipTree(tree){
  function walk(n, depth){
    var kids = n.children || []
    var open = depth === 0 || expanded.has(String(n.id))
    return Object.assign({}, n, { _kids: kids.length, children: open ? kids.map(function(k){ return walk(k, depth + 1) }) : [] })
  }
  return (tree || []).map(function(n){ return walk(n, 0) })
}
// 2026-12-01：树宽上万像素，打开先只看得见左边缘——首次把根节点居中，之后不抢用户拖动/缩放。
function focusRoot(){
  var svg = treeView && treeView.querySelector('svg')
  if(!svg) return
  var rx = Number(svg.getAttribute('data-rootx') || -1)
  if(!(rx >= 0)) return
  var w = treeView.clientWidth || 800
  zs.scale = 1
  zs.tx = Math.round(w/2 - rx)
  zs.ty = 0
  applyZoom()
}
function applyZoom(){
  var svg = treeView && treeView.querySelector('svg')
  if(!svg) return
  svg.style.transformOrigin = '0 0'
  svg.style.transform = 'translate('+zs.tx+'px,'+zs.ty+'px) scale('+zs.scale+')'
  if(ztEl) ztEl.textContent = Math.round(zs.scale*100)+'%'
}
function zoomAt(next, mx, my){
  next = Math.min(4, Math.max(0.3, next))
  var k = next / zs.scale
  zs.tx = mx - (mx - zs.tx) * k
  zs.ty = my - (my - zs.ty) * k
  zs.scale = next
  applyZoom()
}
if (treeView){
  treeView.addEventListener('click', function(e){
    var g = e.target && e.target.closest ? e.target.closest('g[data-id]') : null
    if(!g) return
    var id = g.getAttribute('data-id')
    if(!id) return
    if(expanded.has(id)) expanded.delete(id); else expanded.add(id)
    treeView.innerHTML = renderTreeSvg(clipTree(lastTree || []))
    applyZoom()
  })
  treeView.addEventListener('wheel', function(e){
    e.preventDefault()
    var r = treeView.getBoundingClientRect()
    zoomAt(zs.scale * (e.deltaY < 0 ? 1.12 : 1/1.12), e.clientX - r.left, e.clientY - r.top)
  }, { passive: false })
  var drag = null
  treeView.addEventListener('pointerdown', function(e){
    if (e.target.closest && e.target.closest('button')) return
    drag = { x: e.clientX, y: e.clientY, tx: zs.tx, ty: zs.ty }
    try { treeView.setPointerCapture(e.pointerId) } catch(err){}
    treeView.style.cursor = 'grabbing'
  })
  treeView.addEventListener('pointermove', function(e){
    if (!drag) return
    zs.tx = drag.tx + (e.clientX - drag.x)
    zs.ty = drag.ty + (e.clientY - drag.y)
    applyZoom()
  })
  var endDrag = function(){ drag = null; treeView.style.cursor = 'grab' }
  treeView.addEventListener('pointerup', endDrag)
  treeView.addEventListener('pointercancel', endDrag)
  document.querySelectorAll('.tree-tools button').forEach(function(b){
    b.addEventListener('click', function(){
      var z = b.getAttribute('data-z')
      var r = treeView.getBoundingClientRect()
      var mx = r.width/2, my = r.height/2
      if (z === 'reset') { zs.scale = 1; zs.tx = 0; zs.ty = 0; applyZoom() }
      else zoomAt(zs.scale * (z === 'in' ? 1.2 : 1/1.2), mx, my)
    })
  })
}
setInterval(tick, 2000)
</script></body></html>`
}

/**
 * 同义判定（2026-11-29）：只看 2-gram 会把「让树长成树」和「让树长得像树」判成一样，
 * 所以再加一路「顺序也算数」的 LCS，两路加权。0~1。
 */
export function mergeScore(a, b) {
  const x = normText(a)
  const y = normText(b)
  if (!x || !y) return 0
  if (x === y) return 1
  // 旧的两路口径留着做参考，不再参与打分
  const m = x.length
  const n = y.length
  let prev = new Array(n + 1).fill(0)
  for (let i = 1; i <= m; i++) {
    const cur = new Array(n + 1).fill(0)
    for (let j = 1; j <= n; j++) {
      cur[j] = x[i - 1] === y[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1])
    }
    prev = cur
  }
  const lcs = prev[n] / Math.max(1, Math.min(m, n))
  // 词序更重要：LCS 权重高一些，2-gram 只用来兜住「换个字」的同义句。
  const bgm = (t) => { const m = new Set(); for (let i = 0; i + 1 < t.length; i++) m.add(t.slice(i, i + 2)); return m }
  const A = bgm(x)
  const B = bgm(y)
  let hit = 0
  for (const g of A) if (B.has(g)) hit++
  const dice = (2 * hit) / Math.max(1, A.size + B.size)
  return Number((0.35 * dice + 0.65 * lcs).toFixed(3))
}

/**
 * 同一个父下面按字面分从高到低挑候选（2026-11-30 按设计补：宽进）。
 * block 放宽到 0.45，只取 topK 个；合不合由 accept 那道严出决定。
 */
export function findMergeCandidates(db, aid, parentId, text, { threshold = 0.45, topK = 3, excludeId = null } = {}) {
  try {
    const sql = "SELECT n.* FROM " + INTENT_TABLE + " n JOIN intent_edge e ON e.child_id = n.id AND e.kind = 'main'"
      + " WHERE n.agent_id = ? AND e.parent_id = ? AND n.status != 'removed'"
    const rows = db.prepare(sql).all(aid, parentId)
    const scored = []
    for (const r of rows) {
      if (excludeId && String(r.id) === String(excludeId)) continue
      const score = mergeScore(text, r.text)
      if (score >= threshold) scored.push({ id: String(r.id), text: r.text, score })
    }
    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    return scored.slice(0, Math.max(1, Math.floor(topK)))
  } catch { return [] }
}

/** 同一个父下面的兄弟里，找意思最像的那一个（只认同父，跨父不动）。 */
export function findMergeSibling(db, aid, parentId, text, { threshold = 0.45, excludeId = null } = {}) {
  const c = findMergeCandidates(db, aid, parentId, text, { threshold, topK: 1, excludeId })
  return c[0] || null
}

/** 把一个节点折进 keeper：它的子重挂过去、它自己标 removed（不物理删）。 */
export function foldNodeInto(db, aid, keeperId, nodeId, at) {
  const stamp = at || new Date().toISOString()
  let moved = []
  try {
    moved = db.prepare("SELECT child_id FROM intent_edge WHERE parent_id=? AND kind='main'").all(String(nodeId)).map((x) => String(x.child_id))
    for (const kid of moved) {
      if (kid === String(keeperId)) continue
      setMainEdge(db, kid, String(keeperId), stamp)
    }
    db.prepare(`UPDATE ${INTENT_TABLE} SET status='removed', last_at=? WHERE agent_id=? AND id=?`).run(stamp, aid, String(nodeId))
  } catch { /* 单条失败不影响别的 */ }
  return moved
}

/**
 * 折完之后「顺着往下继续」：挂过来的子，再跟新父底下同样意思的孩子并一层，递归。
 * 主人 2026-11-29：合了之后被并那根的子直接挂过去，然后以留下的那个为根，把下面的继续并下去。
 * 深度封顶 4 层——宁可少合一层，不许把整棵树卷进死循环。
 */
function cascadeFold(db, aid, keeperId, movedKids, { threshold = 0.7, at = null, depth = 0, maxDepth = 4 } = {}) {
  const out = { merged: [], reparented: [] }
  if (depth >= maxDepth) return out
  for (const kid of movedKids || []) {
    try {
      const row = db.prepare("SELECT text FROM intent WHERE agent_id=? AND id=?").get(String(aid), String(kid))
      if (!row) continue
      const sib = findMergeSibling(db, aid, String(keeperId), String(row.text), { threshold, excludeId: kid })
      if (!sib || sib.id === String(kid)) continue
      const moved = foldNodeInto(db, aid, sib.id, kid, at)
      out.merged.push({ id: String(kid), into: sib.id, text: String(row.text), score: sib.score })
      for (const m of moved) out.reparented.push({ child: m, from: String(kid), to: sib.id })
      const sub = cascadeFold(db, aid, sib.id, moved, { threshold, at, depth: depth + 1, maxDepth })
      out.merged.push(...sub.merged)
      out.reparented.push(...sub.reparented)
    } catch { /* 单条失败不影响别的 */ }
  }
  return out
}

/**
 * 把同一个父下、跟 text 意思一样的其它兄弟并到 keptId 底下（2026-11-29 主人定）。
 *
 * 为什么要这一步：以前「复用节点」只是这次不新建，库里原本那两根柱子还都立着。
 * 主人一句话点破：合了之后，被并那根柱子下面的子直接挂到留下的那根下面就行——
 * 子树不丢，丢的只是一句重复的话。所以这里做三件事：
 *   1) 被并节点的每个子，边改指向 keptId（重挂，不是删）
 *   2) 被并节点 status='removed'（不物理删，退回时还要用）
 *   3) 事件里记下原父子关系，随时能撤
 */
export function mergeSiblingsInto(db, aid, parentId, keptId, text, { threshold = 0.7, at = null } = {}) {
  const stamp = at || new Date().toISOString()
  const out = { merged: [], reparented: [], skipped: 0 }
  try {
    const sql = "SELECT n.* FROM " + INTENT_TABLE + " n JOIN intent_edge e ON e.child_id = n.id AND e.kind = 'main'"
      + " WHERE n.agent_id = ? AND e.parent_id = ? AND n.status != 'removed' AND n.id != ?"
    const rows = db.prepare(sql).all(aid, parentId, String(keptId))
    for (const r of rows) {
      const score = mergeScore(text, r.text)
      if (score < threshold) { out.skipped++; continue }
      const kids = foldNodeInto(db, aid, String(keptId), String(r.id), stamp)
      for (const m of kids) out.reparented.push({ child: m, from: String(r.id), to: String(keptId) })
      db.prepare(`UPDATE ${INTENT_TABLE} SET status='removed', last_at=? WHERE agent_id=? AND id=?`).run(stamp, aid, String(r.id))
      out.merged.push({ id: String(r.id), text: r.text, score })
      const sub = cascadeFold(db, aid, String(keptId), kids, { threshold, at: stamp })
      out.merged.push(...sub.merged)
      out.reparented.push(...sub.reparented)
      // 2026-11-29 主人：重挂过来的子，继续以留下的那根为根往下并（深一层也算）。
      for (const kid of kids) {
        try {
          const row = db.prepare("SELECT text FROM intent WHERE agent_id=? AND id=?").get(String(aid), kid)
          if (!row) continue
          const sub = mergeSubtreeInto(db, aid, String(keptId), String(row.text), { threshold, at: stamp })
          if (sub.merged.length) { out.merged.push(...sub.merged); out.reparented.push(...sub.reparented) }
        } catch { /* 单条失败不影响别的 */ }
      }
      try {
        db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
          'evt_m' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6) + out.merged.length,
          String(aid), 'intent.merge.fold',
          // undo 里就是「把这些子挂回这个节点、把这个节点恢复成 active」
          JSON.stringify({ parentId: String(parentId), keptId: String(keptId), mergedId: String(r.id), mergedText: r.text, score, children: kids, undo: { children: kids, mergedId: String(r.id) } }),
          stamp,
        )
      } catch { /* 记账失败不影响合并 */ }
    }
  } catch { /* 边表读不到就当没合 */ }
  return out
}

/**
 * 2026-11-30：合并原来只在「挂树刚好命中」时发生，历史重复柱子没人收（真库 686 条候选只合 2 次）。
 * 这里给一个可反复跑的清理口：每个父下面按字面相似度（默认 0.7）把重复兄弟并进 keeper，
 * keeper 取 hits 最高的那个（同分取最早的）。只动 main 边、不物理删；返回清单可当撤销依据。
 */
export function sweepMerges(db, aid, { threshold = 0.7, at = null } = {}) {
  const stamp = at || new Date().toISOString()
  const out = { groups: 0, merged: [], skipped: 0 }
  try {
    const parents = db.prepare("SELECT DISTINCT parent_id FROM intent_edge WHERE kind='main'").all().map((r) => String(r.parent_id))
    for (const parentId of parents) {
      const rows = db.prepare("SELECT n.id, n.text, n.hits FROM intent n JOIN intent_edge e ON e.child_id=n.id AND e.kind='main' WHERE n.agent_id=? AND e.parent_id=? AND n.status!='removed'").all(aid, parentId)
      if (rows.length < 2) continue
      // 先按 hits 降序：留下的是「被接得最多的那根」，被并的是重复柱子。
      rows.sort((a, b) => (Number(b.hits) || 0) - (Number(a.hits) || 0) || String(a.id).localeCompare(String(b.id)))
      const alive = new Set(rows.map((r) => String(r.id)))
      let groupHit = false
      // 逐个当基准：mergeSiblingsInto 会把「跟基准相似」的兄弟全折进来；
      // 这样 a/b 互相都像、但不都像 keeper 的情况也不会漏（只拿 keeper 比一次会漏）。
      for (const row of rows) {
        if (!alive.has(String(row.id))) continue
        const res = mergeSiblingsInto(db, aid, parentId, row.id, row.text, { threshold, at: stamp })
        if (!res.merged.length) continue
        groupHit = true
        for (const m of res.merged) alive.delete(String(m.id))
        out.merged.push(...res.merged)
        out.skipped += Number(res.skipped) || 0
      }
      if (groupHit) out.groups++
    }
  } catch { /* 读不到就当没合 */ }
  return out
}

/**
 * 2026-12-01：字面相似度对「同义不同字」只能到 0.5 左右，accept=0.85 永远合不动（真库 25259 对同父兄弟，字面全同 0 对）。
 * 这里把 [block, accept) 之间的同父对送模型判一句「是不是同一件事」，判是就按字面 sweep 同一套逻辑折进 keeper（hits 高的留）。
 * 每轮 limit 对封顶，避免夜间被长调用拖住；judge 由调用方注入（宿主 hostChat，reasoningEffort 'low'，maxTokens 小）。
 */
export async function judgeSweepMerges(db, aid, { judge, block = 0.45, accept = 0.85, limit = 20, at = null } = {}) {
  const stamp = at || new Date().toISOString()
  const out = { pairs: 0, same: 0, merged: [] }
  if (typeof judge !== 'function') return out
  try {
    const parents = db.prepare("SELECT DISTINCT parent_id FROM intent_edge WHERE kind='main'").all().map((r) => String(r.parent_id))
    for (const parentId of parents) {
      if (out.pairs >= limit) break
      const rows = db.prepare("SELECT n.id, n.text, n.hits FROM intent n JOIN intent_edge e ON e.child_id=n.id AND e.kind='main' WHERE n.agent_id=? AND e.parent_id=? AND n.status!='removed'").all(aid, parentId)
      if (rows.length < 2) continue
      // 留下的是被接得最多的那根（同分取最早），跟字面 sweep 一个口径
      rows.sort((a, b) => (Number(b.hits) || 0) - (Number(a.hits) || 0) || String(a.id).localeCompare(String(b.id)))
      const alive = new Set(rows.map((r) => String(r.id)))
      for (let i = 0; i < rows.length; i++) {
        if (out.pairs >= limit) break
        const a = rows[i]
        if (!alive.has(String(a.id))) continue
        for (let j = i + 1; j < rows.length; j++) {
          if (out.pairs >= limit) break
          const b = rows[j]
          if (!alive.has(String(b.id))) continue
          const score = mergeScore(a.text, b.text)
          if (score < block || score >= accept) continue // 太不像，或字面已够像（字面 sweep 会合）
          out.pairs++
          let res = null
          try { res = await judge(a.text, b.text) } catch { res = null }
          if (!res || !res.same) continue
          out.same++
          const moved = foldNodeInto(db, aid, String(a.id), String(b.id), stamp)
          alive.delete(String(b.id))
          out.merged.push({ keeper: String(a.id), folded: String(b.id), score, moved: moved.length })
        }
      }
    }
  } catch { /* 判不动就当没合 */ }
  return out
}

/** 读一个 0~1 的数值参数（merge.block / merge.accept 用），读不到或越界就用默认。 */
function mergeNumOf(db, aid, key, dft) {
  try {
    const r = db.prepare('SELECT value FROM agent_params WHERE agent_id=? AND key=?').get(String(aid), String(key))
    if (!r) return dft
    let v = r.value
    try { v = JSON.parse(r.value) } catch { /* 存的是裸串 */ }
    const n = Number(v)
    return Number.isFinite(n) && n > 0 && n <= 1 ? n : dft
  } catch { return dft }
}

/** intent.merge = off / shadow / on（默认 off：跟旧行为没差）。 */
function mergeModeOf(db, aid) {
  try {
    const r = db.prepare("SELECT value FROM agent_params WHERE agent_id=? AND key='intent.merge'").get(String(aid))
    if (!r) return 'off'
    let v = r.value
    try { v = JSON.parse(r.value) } catch { /* 存的是裸串 */ }
    const mode = String(v || 'off')
    return ['off', 'shadow', 'on'].includes(mode) ? mode : 'off'
  } catch { return 'off' }
}

/**
 * 2026-11-30：挂树之后补档补桶。
 * 原因：判档在 2.5 秒预算里经常 skipped（真库 33/40），档一空，判桶也跟着不跑，
 * 节点就光着。这里让「挂树」和「判定」解耦：挂树先成，判定回来再 UPDATE。
 * 沿 leaf 的主父一路上溯得到 topDown 顺序（顶→近），按 tiers[i]/buckets[i] 写；
 * 只补空、不覆盖已有值，不新建节点。
 */
export function setChainTierBucket(db, aid, leafId, { tiers = null, buckets = null } = {}) {
  const ids = []
  let cur = leafId ? String(leafId) : ''
  const seen = new Set()
  while (cur && !seen.has(cur) && ids.length < 12) {
    seen.add(cur)
    ids.push(cur)
    cur = mainParentOf(db, aid, cur) || ''
  }
  const topDown = ids.reverse()
  // 只写「这一条路径落的那几层」：链可能更长（上面还有根/更远的线），根不归路径管，不写档。
  const n = Math.max(Array.isArray(tiers) ? tiers.length : 0, Array.isArray(buckets) ? buckets.length : 0)
  const useTop = n > 0 ? topDown.slice(Math.max(0, topDown.length - n)) : []
  let updated = 0
  for (let i = 0; i < useTop.length; i++) {
    const t = Array.isArray(tiers) && tiers[i] ? String(tiers[i]) : null
    const b = Array.isArray(buckets) && buckets[i] ? String(buckets[i]) : null
    if (!t && !b) continue
    // 2026-12-02：根是锚，比三档都高——永远不写它的档。
    // 之前它被写成 physical，挂在它下面的心理/伦理节点全成了「逆序」，一天攒出 106 条。
    try {
      const nd = db.prepare(`SELECT anchor FROM ${INTENT_TABLE} WHERE agent_id=? AND id=?`).get(String(aid), useTop[i])
      if (nd && String(nd.anchor || '') === 'root') continue
    } catch { /* 读不到就按普通节点处理 */ }
    try {
      const r = db.prepare(`UPDATE ${INTENT_TABLE} SET tier=COALESCE(tier, ?), bucket_id=COALESCE(bucket_id, ?) WHERE agent_id=? AND id=?`).run(t, b, String(aid), useTop[i])
      if (r.changes) updated++
    } catch { /* 单条失败不影响别的 */ }
  }
  return { nodes: topDown.length, updated }
}
