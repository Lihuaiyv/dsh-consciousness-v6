/**
 * 动机库的树（主干 / 枝 / 叶 / 块）——只建表，不参与任何判断。
 *
 * 2026-12-06：先立框架。设计见
 *   docs/功能/动机库/设计-主干清单-2026-12-06.md
 *   docs/功能/动机库/设计-枝挂接-2026-12-06.md
 *
 * 关系一句话：块（一天切出来的）→ 挂到枝上；枝上通主干；枝下面挂着叶（每轮的动机）。
 * 这里只负责「这些表存在」，怎么挂是别处的活。
 */

import { resolveSwitch } from './switch_read.js'

const TRUNKS = [
  ['trunk_memory', '记忆', 1, '记住什么、怎么找回来、切事、动机库、检索注入'],
  ['trunk_body', '身体', 2, '结构、感知、动作、环境、Live2D 这个壳'],
  ['trunk_drive', '驱力', 3, '饿、疼、无聊、好奇、自我维持、存活动机'],
  ['trunk_affect', '情绪与说话', 4, '情绪账、feel、说话分寸、帧与收场、语音'],
  ['trunk_self', '我是谁', 5, '性格底色（鱼格、MBTI、倾向）、语气、称呼、关系亲疏；我在哪、我会不会死'],
  ['trunk_iface', '界面与渠道', 6, 'QQ 桥、视频皮肤、网页面板、屏幕注意力'],
  ['trunk_life', '生活', 7, '作息、吃和身体、钱和东西、一起过日子'],
  ['trunk_work', '工程', 8, '门禁、文档、搬家、工具脚本'],
  ['trunk_misc', '零散', 90, '归不进上面任何一根的，挂这里；读口排最后'],
]

/** 树顶那一句，写死，谁都不许改写（2026-12-06 从 intent 搬过来）。 */
export const ROOT_TEXT = '能作为我自己继续存在'

/** 三档。off 夜里不切；shadow 和 on 都写库。进不进聊天另看 motive.four.read。 */
export const MOTIVE_MODES = ['off', 'shadow', 'on']
const FOUR_KEY = 'motive.four'

/** 常驻的枝：这几根不靠夜里聚，一开始就建好，空着也在。 */
const FIXED_BRANCHES = [
  ['misc', 'trunk_misc', '零散'],
  ['life_sleep', 'trunk_life', '作息'],
  ['life_body', 'trunk_life', '吃和身体'],
  ['life_money', 'trunk_life', '钱和东西'],
  ['life_together', 'trunk_life', '一起过日子'],
  ['self_temper', 'trunk_self', '性格底色'],
  ['self_exist', 'trunk_self', '存在'],
]

/**
 * 读开关。设置里这个代理写过，以设置为准；
 * 没写过认 flags（真库 12-11 写在这里）；都没有就是 off。
 */
export function motiveMode(db, aid) {
  return resolveSwitch(db, aid, FOUR_KEY, MOTIVE_MODES, 'off')
}

/** 写 flags 里的旧档。某个代理在设置里保存过之后，那个代理不再看这里。 */
export function setMotiveMode(db, mode) {
  const v = String(mode || '')
  if (!MOTIVE_MODES.includes(v)) return motiveMode(db)
  db.prepare('INSERT INTO flags(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(FOUR_KEY, v)
  return v
}

/**
 * 给某个代理把常驻的枝建出来（幂等）。
 * 零散那根一定要在——归不进任何一根的句子得有个盆，不然全丢了。
 */
export function ensureMotiveSeeds(db, aid) {
  const at = new Date().toISOString()
  const ins = db.prepare(`INSERT OR IGNORE INTO motive_branches(
    id, agent_id, trunk_id, name, source, created_at, last_at, days, leaf_count, status
  ) VALUES(?,?,?,?,'fixed',?,?,0,0,'open')`)
  let added = 0
  for (const [suffix, trunk, name] of FIXED_BRANCHES) {
    const r = ins.run(`br_${aid}_${suffix}`, String(aid), trunk, name, at, at)
    added += Number(r.changes || 0)
  }
  return added
}

/** 建表 + 把八根主干和零散写进去（幂等）。 */
export function ensureMotiveTreeSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS motive_trunks(
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    ord INTEGER NOT NULL,
    scope TEXT,
    created_at TEXT NOT NULL
  )`)

  db.exec(`CREATE TABLE IF NOT EXISTS motive_branches(
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    trunk_id TEXT NOT NULL,
    name TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'nightly',
    created_at TEXT NOT NULL,
    last_at TEXT NOT NULL,
    days INTEGER NOT NULL DEFAULT 0,
    leaf_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open',
    sealed_at TEXT,
    sealed_why TEXT,
    rep_ids TEXT,
    vec TEXT
  )`)
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_mbranches_live ON motive_branches(agent_id, trunk_id, status, last_at)') } catch { /* ignore */ }
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_mbranches_last ON motive_branches(agent_id, last_at)') } catch { /* ignore */ }

  // 叶 = 每轮写的那句动机。它只增不改；重复的也留，完整性优先。
  // turn_id / affair_row_id 是指向原话和原始行的针，原文不在这里再存一份。
  db.exec(`CREATE TABLE IF NOT EXISTS motive_leaves(
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    turn_id TEXT,
    affair_row_id TEXT,
    at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`)
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_mleaves_branch ON motive_leaves(branch_id, at)') } catch { /* ignore */ }
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_mleaves_day ON motive_leaves(agent_id, day)') } catch { /* ignore */ }
  // 2026-12-06：叶要能分清「当时写的」和「事后补的」。
  // source: live（当场交的）/ backfill（拿 14B 补的）/ fallback（没交，用总结后动机兜的）
  try { db.exec("ALTER TABLE motive_leaves ADD COLUMN source TEXT NOT NULL DEFAULT 'live'") } catch { /* 已有 */ }
  try { db.exec('ALTER TABLE motive_leaves ADD COLUMN model TEXT') } catch { /* 已有 */ }
  // 动机从哪儿来的（跟事行表同一格，补写时一起要）。
  try { db.exec('ALTER TABLE motive_leaves ADD COLUMN why TEXT') } catch { /* 已有 */ }
  // 2026-12-06：一句动机覆盖了哪几轮。一次总结管十轮，别把同一句铺成十条叶。
  try { db.exec('ALTER TABLE motive_leaves ADD COLUMN covers INTEGER NOT NULL DEFAULT 1') } catch { /* 已有 */ }
  try { db.exec('ALTER TABLE motive_leaves ADD COLUMN to_turn TEXT') } catch { /* 已有 */ }
  // 2026-12-11（W9）：叶要存「原样向量」——跨天比枝、切块「两边取小」都用它；切块那套预处理不能拿来跨天比。
  try { db.exec('ALTER TABLE motive_leaves ADD COLUMN vec TEXT') } catch { /* 已有 */ }
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_mleaves_source ON motive_leaves(agent_id, source)') } catch { /* ignore */ }

  // 块 = 一天里切出来的一段。记录它由哪些叶组成，方便重算和重起名。
  db.exec(`CREATE TABLE IF NOT EXISTS motive_blocks(
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    day TEXT NOT NULL,
    no INTEGER NOT NULL,
    name TEXT,
    leaf_ids TEXT,
    branch_id TEXT,
    created_at TEXT NOT NULL
  )`)
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_mblocks_day ON motive_blocks(agent_id, day, no)') } catch { /* ignore */ }

  // 2026-12-11（P2）：枝对枝的边。改归属只加边、旧边标 side，不删；主干仍单值（trunk_id）。
  db.exec(`CREATE TABLE IF NOT EXISTS motive_branch_edges(
    child_id TEXT NOT NULL,
    parent_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'main',
    created_at TEXT NOT NULL,
    PRIMARY KEY(child_id, parent_id)
  )`)
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_mbe_parent ON motive_branch_edges(parent_id, kind)') } catch { /* ignore */ }

  const ins = db.prepare('INSERT OR IGNORE INTO motive_trunks(id, name, ord, scope, created_at) VALUES(?,?,?,?,?)')
  const at = new Date().toISOString()
  for (const [id, name, ord, scope] of TRUNKS) ins.run(id, name, ord, scope, at)
}

export const MOTIVE_TRUNKS = TRUNKS
