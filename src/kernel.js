import { now } from './db.js'
import { flagValue } from './modules/switch_read.js'
import { createModel } from './model.js'
import { bootstrapAlgos } from './algo/index.js'

bootstrapAlgos()
export const model = createModel()

export class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

export function err(status, code, message, details) {
  throw new ApiError(status, code, message, details)
}

export function nid(prefix) {
  return prefix + Math.random().toString(16).slice(2, 12)
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const out = fn()
    db.exec('COMMIT')
    return out
  } catch (e) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw e
  }
}

/** 可嵌套的原子块：外层已有事务时也能用（BEGIN 不能嵌套，SAVEPOINT 可以）。 */
let SP_SEQ = 0
export function savepoint(db, fn) {
  const name = 'sp_' + (++SP_SEQ)
  db.exec('SAVEPOINT ' + name)
  try {
    const out = fn()
    db.exec('RELEASE ' + name)
    return out
  } catch (e) {
    try { db.exec('ROLLBACK TO ' + name); db.exec('RELEASE ' + name) } catch { /* ignore */ }
    throw e
  }
}

export function agent(db, aid) {
  const row = db.prepare("SELECT * FROM agents WHERE id=? AND status!='soft_deleted'").get(aid)
  if (!row) err(404, 'NOT_FOUND', 'agent 不存在')
  return row
}

export function active(db, aid) {
  const row = agent(db, aid)
  if (row.status !== 'active') err(409, 'READ_ONLY', '已暂停：停注入、停写入、停主动')
  return row
}

export function event(db, aid, type, payload) {
  db.prepare('INSERT INTO events VALUES(?,?,?,?,?)')
    .run(nid('evt_'), aid, type, JSON.stringify(payload), now())
}

export function chars(text) { return new Set(String(text).match(/[\u4e00-\u9fff]|[a-zA-Z0-9]/g) || []) }

/** 参数目录：等级 + 默认值。运行时取值走 getParam（按 agent），不要改这里的默认值当实例状态。 */
export const PARAMS = {
  'memory.decay.lambda': ['C4', 0.02],
  'memory.decay.formula': ['C3', 'v1'],
  'memory.recall.floor': ['C4', 0],
  'memory.recall.weights.relation': ['C4', 0.10],
  // 心情一致：心情好更容易想起好事，低落更容易想起坏事（mood-congruent recall）
  'memory.recall.weights.mood': ['C4', 0.15],
  'memory.recall.formula': ['C3', 'v2'],
  // 空窗兜底（D10）：episode 停写后，检索不够 k 条时从 fragments 补原话（默认 off）。
  'memory.fragment.fallback': ['C4', 'off'],
  // 自己想起那行的额度（P3 预算表；之前只读不注册，writeParam 写不进去）。
  'event.inject.budget': ['C4', 400],
  // 2026-12-07：因果行单开额度（字），不占上面事件那 400（设计-因果库-存写读忘 §5.3）
  'event.causal.budget': ['C4', 200],
  // 处理层兜底（D46）：episode/manual 里有一半不是原话，是「事」的讲述；让事件也参选（默认 off）。
  'memory.event.fallback': ['C4', 'off'],
  // 夜里切事让路：最近 N 分钟有真人说话就不切（0 = 不让路）。默认 1 分钟。
  'memory.cut.pause.minutes': ['C4', 1],
  // 2026-11-24：动机与计划（plan）总闸。off（默认）= 完全不动，只建表；
  // on 才做「轮头请交动机+待办 / 落后提醒 / 待办清空后触发收口」。
  'motivation.on': ['C4', 'off'],
  // 强度：remind=只提示词 / record=只记账 / block=真拒（默认）。
  // 2026-11-24：替代原来的 motivation.force / motivation.close.gate 两个死开关。
  'motivation.mode': ['C4', 'block'],
  // 收尾清单：声明收口后按顺序要点名做的工具，JSON 数组。默认只有 emotion 一项。
  'motivation.close.list': ['C4', '["emotion"]'],
  // 2026-11-24 主人：情绪整块总闸。off = preStep 不判、不发反射、不收尾记账（情绪先不管）。
  'affect.on': ['C4', 'on'],
  // v4 影子精修：on = 回复后用本地模型再算一版事帧（异步、不阻塞，source=model）；默认 off 先攒规则数据。
  'affect.engine.shadow.model': ['C4', 'off'],
  // 判断层走谁：host = 宿主模型（准，慢一点，默认）；local = 本地 14b（快，偏钝）。
  'affect.engine.shadow.judge': ['C4', 'host'],
  // 精修用哪个本地模型。质量优先用 14b（异步、不阻塞，慢一点没关系；8b 在「冲谁」上会飘）。
  'affect.engine.shadow.model.name': ['C4', 'qwen2.5:14b-instruct'],
  // 事层走谁（2026-11-17）：host = 宿主模型（快、准，按 token 计小钱，默认）；local = 本地 14B。
  'affect.engine.shadow.topic': ['C4', 'host'],
  // 2026-11-22 删了九个死参数：s/n/d 的 base/k（六只，transmitters 旧路从来只吃传进来的 opts，
  // 没人从参数读）、angle.sigma / word.sigma（实际读的是 affect.v4.sigma）、geo（查表几何已废，
  // v4Opts 不读）。全仓 grep 只有注册表自己提到它们。
  // 一级标签并列门槛：第一角与第二角权重差小于它 → label 写「说不清」（0.03 = 3 个百分点）。
  'affect.v4.label.tie': ['C4', 0.03],
  // 事帧上下文三行（2026-11-22）：隔多久 / 这件事第几轮 / 我上一轮什么状态。
  // 2026-11-22 主人定：有用的默认开。所以判断层现在会读这三行（以及事层缺失提示、带角色的原话）。
  // 要退回影子期：affect.v4.frame.ctx=off（判断输入与 11-22 之前逐字一致）。
  'affect.v4.frame.ctx': ['C4', 'on'],
  // 情绪增量模式（2026-11-18）：delta = 判断层给增量、先回落再加（默认）；off = 旧逻辑，位置直落。
  'affect.v4.dyn': ['C4', 'delta'],
  // 每轮吸收系数 k：一句事只推一小步。k 是 S 的兜底，ks/kn/kdu/kdd 按轴分开。
  'affect.v4.dyn.k': ['C4', 0.35],
  // 三条轴的增量三套算法（2026-11-18 主人定）：S 累积但越靠边越推不动；N 尖峰包络不叠；D 慢涨快跌。
  // 2026-11-21：ks 0.35→0.45。判断层给的增量实测在 0.3~0.6 之间；按 0.35 算一句只推 0.10~0.21，
  // 所有情绪挤在 0.45~0.55 分不开（「被夸」和「被嫌」落同一个位置）。0.45 让一句推 0.14~0.27，能拉开，
  // 又不会两句就顶到 1（试过 0.55，两句就夹到顶了）。
  'affect.v4.dyn.ks': ['C4', 0.45],
  // N 用 0.85：包络不叠，但单次冲击要能顶到 1（0.15+0.85×1），否则「惊」这个角永远出不来。
  'affect.v4.dyn.kn': ['C4', 0.85],
  'affect.v4.dyn.kdu': ['C4', 0.25],
  'affect.v4.dyn.kdu.rebound': ['C4', 0.5],
  'affect.v4.dyn.kdd': ['C4', 0.3],
  // 情绪惯性（2026-11-21）：一轮里 S 最多挪多少。负性偏差——坏消息砸得深（0.35），
  // 好消息回暖慢（0.18）。一步通天的存在级事件不受这两条限制。
  'affect.v4.dyn.step.up': ['C4', 0.18],
  'affect.v4.dyn.step.down': ['C4', 0.35],
  // 三条轴各有各的回落速度（2026-11-18 主人定）。全局 hold/tau 只作兜底，按轴的优先。
  // 2026-11-21 修正：hold 0.5（小时）是 30 分钟维持窗。对话里一句接一句，间隔往往只有几十秒，
  // settle() 每轮都判定「还在维持窗内」直接 return cur——**安和欲在一个会话里一次都不回落**，只往上叠。
  // 这就是「三四句话把 s 推到 0.22 就再也回不来、后面中性的话全落低安区」的唯一根因。
  // 一句话的效应不用 hold 保：tau 本身就是慢的，一秒散不掉。所以 hold 一律归 0，回落交给 tau。
  'affect.v4.dyn.hold': ['C4', 0],
  'affect.v4.dyn.tau': ['C4', 0.6],
  // S（心情 / 现状）：不设维持窗；36 分钟常数回落。
  // 2026-11-21：从 1.2h 收到 0.6h——会话里一句接一句时，1.2h 等于「这一整段都回不来」，
  // 连着一串负面之后聊闲天，s 会一直钉在低处。36 分钟能在一段闲聊里缓回来一半。
  'affect.v4.dyn.s.hold': ['C4', 0],
  'affect.v4.dyn.s.tau': ['C4', 0.6],
  // N（意外 / 警觉）：快。NE 半衰期一两分钟；原来 0.5 小时，一句「被惊到」要半小时才淡，拖累后面所有句。
  'affect.v4.dyn.n.hold': ['C4', 0],
  'affect.v4.dyn.n.tau': ['C4', 0.05],
  // D（奔头 / 想要）：多巴胺报一下就过去，6 分钟常数。原来 2 小时太久——
  // 一段对话里「想要的没了」累积下来，d 会一路掉到 0.1，挑出来的全是轻视 / 愣神 / 无所事事。
  'affect.v4.dyn.d.hold': ['C4', 0],
  'affect.v4.dyn.d.tau': ['C4', 0.1],
  // 饱和疲劳（分钟）：S/D 连续贴顶/贴底超过这么久才触发回落；不做每轮微漏（0 = 关）。
  'affect.v4.dyn.fatigue': ['C4', 45],
  // 戏剧性：靠边打折力度（0.35 = 大事件推得动一点；越大越磨圆）。
  // 靠边打折：0.35→1.0。0.9 时 s 仍然能被连续 14 句暖话从 0.29 推到 0.95，
  // 而真实的人陪着一整天，安最多到 0.7~0.75；0.9 以上那种「爆满」在现实里几乎不出现。
  // 1.0 让「离中点 0.5」处彻底推不动，配合软顶 0.95。
  'affect.v4.dyn.edge': ['C4', 1.0],
  // 极端事件「一步通天」：on = 判断层标 existence 且 |Δ| ≥ 阈值时一步到顶/到底；off = 只走增量。
  'affect.v4.dyn.shock': ['C4', 'on'],
  'affect.v4.dyn.shock.threshold': ['C4', 0.9],
  // 通天之后维持多久（小时）/ 疲劳窗拉多长（分钟）：重击要在谷底待一会儿。
  'affect.v4.dyn.shock.hold': ['C4', 1],
  'affect.v4.dyn.shock.fatigue': ['C4', 90],
  // 底色跨会话（2026-11-18）：底色 = 现有慢情绪 affect_v3.slow，只给起点和余温。
  'affect.v4.cross': ['C4', 'on'],
  // slow(-1~1) → 起点 S / D 的比例（S0=0.5+s×slow，D0=0.5+d×slow）；N 固定 0.15 不跨会话。
  'affect.v4.cross.s': ['C4', 0.55],
  'affect.v4.cross.d': ['C4', 0.45],
  // 会话结束（静默 idleMin 分钟）时，余温渗回慢情绪：权重、单次上限、单日累计上限、存在级会话额外上限。
  'affect.v4.cross.w': ['C4', 0.2],
  'affect.v4.cross.max': ['C4', 0.10],
  'affect.v4.cross.day': ['C4', 0.20],
  'affect.v4.cross.shock': ['C4', 0.05],
  'affect.v4.cross.idleMin': ['C4', 90],
  // 超过这么多小时的旧会话不再补渗余温（防止一次把历史倒进来）。
  'affect.v4.cross.maxAgeH': ['C4', 24],
  // 余温隔夜再结算时，按这个半衰期折。默认 4，和现在一样。
  'affect.v4.cross.halfH': ['C4', 4],
  'memory.retrieve.formula': ['C3', 'v2'],
  // 召回增强：off = 纯词法；low = 只在低置信时叫模型（默认）；always = 每轮都叫。
  'memory.retrieve.expand': ['C4', 'low'],
  // pre-step 最多等预取多久（毫秒）；等不到就先用词法结果，不阻塞这一轮。
  'memory.retrieve.expand.wait': ['C4', 250],
  // 向量通道：auto = 有向量才用；off = 关。
  'memory.retrieve.vector': ['C4', 'auto'],
  // 图扩散：回看/深查最多走几跳（S1 恒 1 跳），二跳按 decay 打折（0.45 × 0.65 ≈ 0.29，过不了 S1 门）。
  'memory.recall.link.hops': ['C4', 2],
  'memory.recall.link.decay': ['C4', 0.65],
  // 类型权重：事实 > 评价 > 自省（只影响排序，不影响准入）。
  'memory.recall.typeweights': ['C4', 'on'],
  // 写入侧闸门：摘要的重要度交给模型判（on/off），低于 floor 的落库但进深查层。
  'memory.write.reflect_judge': ['C4', 'on'],
  'memory.write.reflect_floor': ['C4', 0.7],
  // 每轮摘要要不要直接写进 T1 事实区（默认 off）。
  // 关掉后摘要只留在 T2 纪要里，记忆库不再被「用户关心什么」的旁白占位。
  // 2026-11-03 从 on 改成 off：实测 1792 条里 789 条是这种第三人称旁白，占 44%。
  'memory.write.summary_to_t1': ['C4', 'off'],
  // 已经写进库里的历史旁白要不要参与常规注入（默认 off）。
  // 关掉只是不往提示里塞，数据仍在库里，深查 / 时间轴照样翻得到。
  'memory.inject.user_summary': ['C4', 'off'],
  // 她自己的事（P1）：off 时抽取只写对方的事，夜间也不写「今天我怎么过的」。
  'memory.write.self': ['C4', 'on'],
  // 防「祥林嫂」：同一件自己的事 N 小时内已经露过 max 次，这一轮就换一条；0 = 关。
  'memory.self.repeat_hours': ['C4', 24],
  'memory.self.repeat_max': ['C4', 2],
  // 一天最多写几条「我自己」：防自恋式刷屏（每轮最多 3 条 + 生活流 + 夜间一条）。
  'self.per_day': ['C4', 8],
  // 分时段配额：每 window_hours 小时最多 per_window 条。别让早上的话把一整天的额度一次用完，
  // 晚上反而一条都留不下（2026-11-04 实测：一天被「天上限」挡了 408 次，多半是晚上攒的）。
  'self.per_window': ['C4', 2],
  'self.window_hours': ['C4', 3],
  // 进热层的规矩：time=先到先得（旧行为）；score=按分量选人，低分先落冷等结算。
  'self.admission': ['C4', 'time'],
  'self.admission.min_score': ['C4', 0.35],
  // 额度满了还值得破例的分数线：真正想明白的事，最多超出额度两条也要进来。
  'self.admission.bypass_score': ['C4', 0.6],
  // 按分量换人：到点把冷层里分高的换上来；差多少才换、一次换几条。
  'self.settle': ['C4', 'on'],
  'self.settle.every_hours': ['C4', 3],
  'self.settle.gap': ['C4', 0.15],
  'self.settle.max_move': ['C4', 2],
  // 当天额度跟着实际浮动：保底 4，聊得多/被挡得多往上加，封顶 16。
  'self.quota.auto': ['C4', 'on'],
  'self.quota.base': ['C4', 4],
  'self.quota.max': ['C4', 16],
  // 拿不准的句子（通篇没有「我」、又不明显是垃圾）要不要叫模型判一句。
  'memory.write.self.judge': ['C4', 'on'],
  // 一天最多问模型判多少条：超了就直接落冷层，宁可少记也不乱烧。
  'memory.write.self.judge.per_day': ['C4', 60],
  // 夜间把当天自己的事合成一条「今天我怎么过的」；没素材就不写。
  'memory.write.self.daily': ['C4', 'on'],
  // 夜里再写一条「今晚想明白的一件事」：和流水账分开；当天自己的事少于 min_items 就不写。
  'memory.write.self.insight': ['C4', 'on'],
  'memory.self.insight.min_items': ['C4', 2],
  // 认自己：把反复出现的模式攒成一句「我好像就是这样」；至少 min_days 个不同日期才写。
  'memory.self.pattern': ['C4', 'on'],
  'memory.pattern.min_days': ['C4', 3],
  'memory.pattern.per_night': ['C4', 2],
  'memory.pattern.window_days': ['C4', 30],
  // 模式在每轮注入里单独占一格（0 = 关），免得它跟流水账抢同一个名额。
  'memory.inject.pattern_quota': ['C4', 1],
  // 深翻（「我去翻翻」）：问「记不记得」或常规注入为空时，往前翻一次旧账。
  // 翻到的条目在注入里标成「刚翻出来的」，不冒充一直记着。k 是这一次最多带几条。
  'memory.inject.deep': ['C4', 'on'],
  'memory.deep.k': ['C4', 3],
  // 主动消息走 QQ（dsh-qq-onebot-bridge 的 ctx.qqBridge.sendText）。
  // 先把开关和主人的 QQ 号配上；没配就退回宿主会话那条路。
  'qq.push.enable': ['C4', 'off'],
  'qq.push.target': ['C4', ''],
  // 原文层分龄：深查时默认只翻最近 N 天的对话原文（0 = 不限）；
  // 查询里有「最早/一开始/很久以前」这类词时自动放开（retrieve.oldAccountQuery）。
  'memory.recall.archive.days': ['C4', 30],
  'memory.inject.pool': ['C4', 50],
  'memory.inject.budget': ['C4', 800],
  // 记忆汇流 · 留底（P1）：每轮一条轻截面；每 N 轮一条重截面；注入块原文另存。
  // scene.archive=off 时一行都不写，行为与接上之前一致。
  'scene.archive': ['C4', 'on'],
  'scene.snapshot.every': ['C4', 20],
  'scene.snapshot.max_per_day': ['C4', 48],
  // 记忆汇流 · 她自己发起（P4）：默认关；三个数在这里调
  // 留底保留：0 = 永不删（主人 11-10 定的：盘够，照片一直留着）
  'scene.retain.days': ['C4', 0],
  'scene.retain.max_archive': ['C4', 0],
  'confluence.self': ['C4', 'off'],
  'confluence.strength': ['C4', 0.35],
  'confluence.gap_days': ['C4', 7],
  'confluence.self_per_day': ['C4', 1],
  // 行为示例：把「语气：可爱粘人」这种标签补成几条具体反应（on/off）。
  // off 时与改造前逐字一致，方便对照与回滚。
  'memory.inject.examples': ['C4', 'on'],
  // 焦点：欠账类开环（答应过/提醒的事）在注入里改成「你现在最在意的其实是这件事」，
  // 让「该提的事」有主次，而不是所有开环一个口气。off 时与改前逐字一致。
  'memory.inject.focus': ['C4', 'on'],
  // 潜台词：心里想说但没说出口的一层（冲突 / 压火 / 低信任），24h 内最多一次。
  // off 时不注入；它只让语气偏一点，不要求说出来。
  'memory.inject.subtext': ['C4', 'on'],
  // 先拼装、后落账：主动消息 / 开环 / 潜台词 / 自发浮现只有真的进了注入文本才记账。
  // off 时逐字回旧版（取到即落账），方便对照与回滚。
  'memory.inject.commit_after_pack': ['C4', 'on'],
  // 记忆来源徽章：我自己看到的 / 从聊天里记下的 / 我自己想的；off 时只保留旧 life 徽章。
  'memory.inject.provenance': ['C4', 'on'],
  // 旧说法被挤出正桌时，注入末尾留一句「还有 N 条在账本里」；off 时完全不留痕。
  'memory.inject.ejected_note': ['C4', 'on'],
  // 她自己的回话进关系账：先记「关系余量」并在下一轮只影响语气；off 时不记不注入。
  'relation.selfresidue': ['C4', 'on'],
  // 余量夜间结算到三轴：默认 off，先 shadow 观察一周；打开后每天最多结算一次。
  'relation.selfresidue.settle': ['C4', 'off'],
  // 收尾：本地深夜 + 今天聊够了 + 对方没在提问时，给一句「想收尾」的念头。
  // off 时不注入；它只是材料，不替她决定说还是不说。
  'life.closing': ['C4', 'on'],
  // 生活流（2026-11-03 开大）：每天几次 / 最小间隔 / 全局预算 / 夜里只「想一想」/ 分享冷却。
  'life.per_day': ['C4', 4],
  'life.min_gap_hours': ['C4', 1.5],
  'life.global_per_day': ['C4', 24],
  'life.night_think': ['C4', 'on'],
  'life.share_gap_days': ['C4', 1.5],
  'life.subject_pool': ['C4', 60],
  'life.line_count': ['C4', 1],
  // 每轮注入给她自己的事留几个硬名额（0 = 关）。用户条目一千多条，
  // 不设名额的话她自己那几十条永远挤不进前 6。
  'memory.inject.self_quota': ['C4', 1],
  // 她自己的事在 48 小时内算「还热」（排序微调，0 = 关）。
  'memory.inject.self_fresh': ['C4', 0.5],
  // 记忆的时间与清晰度标签：（3 天前）/（3 个月前，有点糊）。off 时与改造前逐字一致。
  'memory.inject.age': ['C4', 'on'],
  // 内容级模糊：30 天以上的旧事，括号 / 数字 / 引号原话会被删掉（只删不改）。
  // 钉住的、重要度 ≥0.7、冲突类不参与；off 时只贴标签、正文一字不动。
  'memory.inject.fade': ['C4', 'on'],
  // 2026-11-14：加热的触发条件。
  //   off（默认，旧路）：塞进提示词就 touch 一次；
  //   shadow：不加热，只把「本该加哪几条」记进 events，先看一天；
  //   on：只有回复里真说出口（2-gram 覆盖 ≥0.3）的那几条才 touch。
  // 必须先有这条目录项，getParam 才读得到实例覆盖值——否则写进 agent_params 也不生效。
  // 见 docs/计划-热度按用上记-2026-11-14.md
  'memory.heat.on_use': ['C4', 'off'],
  // G1「某天当时」：总开关；时间轴按 said（说话时间）还是 recorded（入库时间）切；
  // auto=on 才会在问句带过去时间时往每轮注入补「那时」段（会占上下文，默认关）。
  'memory.asof': ['C4', 'on'],
  'memory.asof.axis': ['C4', 'said'],
  'memory.asof.auto': ['C4', 'off'],
  // 注入行护照（S1）：旧条带「哪天的、后来有没有更新」；off 时回到无护照。
  'memory.passport': ['C4', 'on'],
  // 弱标（同主题但不同 key、只标不挤）：**已证伪，冻结，不要开**。
  // 开过一回，8 条提示全是「同主题」词撞车（「oneLine」能撞出五条互不相干的结论）。
  // 参数留着只为回放 D 组能复现历史对照；注入口子默认关，别再拿它当判定。
  'memory.passport.weak': ['C4', 'off'],
  // 非槽位旧条目（反思 / 情景 / 评价）超过三天时带一句「这是哪天的判断」；off 时不贴。
  'memory.passport.statement': ['C4', 'on'],
  // 旧条挤出（S3）：同主题已有更晚说法时，旧的说法不进正桌；off 时只标不挤。
  'memory.stale.eject': ['C4', 'on'],
  // 写侧分工（S4）：时间顺序明确的「没做完 → 做好了」走取代，不再开冲突卡；默认只观测。
  'memory.write.stale_supersede': ['C4', 'off'],
  // 模型窄门（记忆时态）：只在「结构指得出候选、规则判不了」时问模型一次。
  // 总开关默认关；off 时判定逻辑一行都不执行，行为与改造前完全一致。
  // 事实库旧路径，已经停了（2026-11-22 主人定）：
  // off = 抽取（ingest）不跑、每轮原话不进 memory_items、judge/gate 连影子也不判。
  // 要恢复旧行为：改成 on（或在实例参数里覆盖）。
  'memory.legacy.fact': ['C4', 'off'],
  // W7 事实候选影子（2026-12-10，地基 §11）：off = 夜间整步跳过、不写 flags、不调模型。
  'memory.facts.candidate.shadow': ['C4', 'off'],
  'memory.facts.candidate.samples': ['C4', 1],
  'memory.facts.candidate.daily_max': ['C4', 20],
  'memory.facts.candidate.maxchars': ['C4', 6000],
  'memory.facts.candidate.retain_days': ['C4', 7],
  // 动机四层。off 夜里不切；shadow / on 都写库，不因为这一档进聊天。
  // 目录默认 off。flags 里若已有合法档、这个代理还没在设置里改过，页面和夜里都认 flags。
  // 设置保存过之后以设置为准。
  'motive.four': ['C4', 'off'],
  // 聊天里出不出「这一阵」。off 不出；on 才出（点到，或夜里新枝/封口，一天一根枝一次）。
  'motive.four.read': ['C4', 'off'],
  // off 一行；on 拆成「现在 / 往上」两行。
  'motive.read.twoLine': ['C4', 'off'],
  // off 不查、照写；shadow 照写，账上记对不上的条数；on 对不上的叶子不写。
  'motive.anchor.check': ['C4', 'shadow'],
  // 多父加边还没做。设置页不显示；接口拒绝修改，避免当成已经生效。
  'motive.multiparent': ['C4', 'off'],
  // 事实进提示词要 v2=on。自标夜里写入看 promote，不看这一键。
  'memory.facts.v2': ['C4', 'off'],
  'memory.facts.explicit': ['C4', 'off'],
  // 自标事实：shadow = 聊天当时只把 mark_fact 记进 flags，不写记忆；off = 工具直接拒。
  // 夜里会不会写进事实库，只看下面 promote，不看这一键。
  'memory.facts.selfmark': ['C4', 'shadow'],
  // 自标/判账 flags 保留天数（默认 7，和候选影子一致）。
  'memory.facts.selfmark.retain_days': ['C4', 7],
  // 自标升格：off 不写；dry 只把计划记进 flags；on 夜里把判成 keep 的写进 fact_struct。默认 on（12-11 定的完整接）。
  'memory.facts.selfmark.promote': ['C4', 'on'],
  // 读口权重（2026-12-11）：off=旧顺序；shadow=只记「按 quality 会选谁」不改注入；on=quality DESC + 下限。
  'memory.facts.quality.read': ['C4', 'shadow'],
  // 读口下限（on 时进副句的最低分；两组自标对分后 0.5 比 0.6 稳）。
  'memory.facts.quality.min': ['C4', 0.5],
  'memory.facts.time.approx_max': ['C4', 0.3],
  // 事实被注入时记一次命中（A-MEM 的 retrieval_count；只写计数，不改内容）。默认关。
  'memory.facts.touch': ['C4', 'off'],
  // 允许自动改状态的关系白名单（只认 supersede/refine；conflict 永远不进来）。
  'memory.facts.auto': ['C4', 'supersede'],
  'memory.judge.enable': ['C4', 'off'],
  // 判定形态：pair = v1 四档配对；pick = v3 有界指认（从候选里选被否定的）。
  'memory.judge.mode': ['C4', 'pair'],
  // 写入门控怎么用判定：off 不判 / shadow 只记事件与缓存、不改记忆 / on 才允许取代。
  'memory.judge.gate': ['C4', 'shadow'],
  // 夜间批量判定（仍受 enable 总闸控制）。
  'memory.judge.nightly': ['C4', 'on'],
  // 动机库夜整理（2026-11-25）：沉没 / 孤儿 / 同义候选 / 环体检。只动 status 和记账。
  // 默认 off——等影子跑过、主人看过数字再开。
  'intent.nightly': ['C4', 'off'],
  // 承（carry）：off 走旧行为（当 new）/ shadow 只记 intent.carry.would / on 才真挂旧线。
  // 设计：docs/功能/7-记忆统一-v2-主线/设计-承-机制-2026-11-26.md
  'intent.carry': ['C4', 'off'],
  // 写库（2026-11-27 主人）：write=写版就落；close=只在收口落；off=完全不落（2026-11-29 加）。
  // 现在默认 close；主人在树关着的时候用 off：只校验、只存草稿，一个节点都不写。
  'intent.land.mode': ['C4', 'close'],
  // 2026-11-29：因果促成影子。off=不跑，shadow=只记账，on=断点按层拦（还没接）。
  'intent.upwalk': ['C4', 'shadow'],
  // 读口（2026-11-30）：off 不读 / shadow 只记账不进提示词 / on 才把「手头」摆进去。
  // 能进的句子先被 promptIntentLine 挡住（没核过的上层和终点都不进），所以默认 on。退路写成 off。
  'intent.inject': ['C4', 'on'],
  'intent.inject.budget': ['C4', 320],
  // 往上推（2026-11-29）：off 旧规则 / shadow 照收但记 intent.climb.would / on 才真拦。
  // on 时两条硬规则：路径至少两层；顶段必须标 root（承认这一层就是终极）。
  'intent.climb': ['C4', 'shadow'],
  // 上推判官（2026-11-29）：off 不判 / shadow 只记账 / on 以后才拦。
  'intent.judge': ['C4', 'shadow'],
  // 写版时的判档总闸（2026-11-30）：off 不判 / shadow 只记账 / on 跨两档才拦。
  // 必须登记：之前只在库里有值、没进目录，getParam 读成 undefined → 永远吃默认 shadow，
  // 主人把它关成 off 也关不掉，判档照样在交版前跑满几秒（真机 5 秒超时的根子之一）。
  'intent.tier': ['C4', 'shadow'],
  // 2026-12-03：动机库树入口（plan_note 的 step/chain、climb_chain、hang_chain）总闸。
  // off 时三种入口全部拒绝，只留普通计划；计划功能不受影响。
  'intent.tools': ['C4', 'on'],
  // 2026-12-02：分阶段下，收口这一版只要三层齐（推到终点）就顺手把链挂树。
  // off = 回到「单独一版带根来挂」。
  'intent.stage.auto-hang': ['C4', 'on'],
  // 2026-12-02：后补写档逐段保留。on（默认）= 判档回头时只丢接不上的那几段；
  // off = 旧行为：档序一有回头就整条不写。
  'intent.tier.backfill.partial': ['C4', true],
  // 判官的三个旋钮（2026-11-29）：必须登记，getParam 只认登记过的键——
  // 之前只写进库里没登记，读出来是 undefined，档位一直悄悄用默认 high。
  'intent.judge.effort': ['C4', 'low'],
  'intent.judge.maxTokens': ['C4', 12000],
  'intent.judge.model': ['C4', ''],
  // 同义合并的三个旋钮（2026-11-29）：一样必须登记，否则 getParam 读不到、只能吃默认。
  'intent.merge': ['C4', 'off'],
  'intent.merge.vec': ['C4', 'shadow'],
  'intent.merge.vecMin': ['C4', 0.72],
  'intent.merge.vecTop': ['C4', 3],
  // 2026-11-29 主人：合并判据也用向量——向量到这个分才真合，字面只当兜底。
  'intent.merge.vecMerge': ['C4', 0.92],
  // 每天最多判多少对（成本闸）。
  'memory.judge.daily_max': ['C4', 40],
  // 写入门控单次超时（毫秒）：判不出来就退回现状，不阻塞写入。
  'memory.judge.timeout_ms': ['C4', 6000],
  // 两次模型调用之间的最小间隔（毫秒）：抽取高峰时别把宿主模型打满。
  'memory.judge.min_interval_ms': ['C4', 800],
  // 日模型调用硬顶（提炼 / 聚类 / 日记 / 蒸馏 / 抽取共用）。默认 16；写成 0 才不限额。
  'memory.llm.daily_cap': ['C4', 16],
  // 日记单独立额：一天最多几次模型调用留给写日记（分主题 / 选场 / 成文 / 质检 / 补写）。
  // 跟总顶分开数——抽取再忙也挤不掉日记。默认 8；写成 0 才不限额。
  'memory.llm.diary_cap': ['C4', 8],
  // 纪要蒸馏开关，以及蒸馏自己的日顶。总顶见底或蒸馏满额时，同日抽取应延后。
  'memory.episode.distill': ['C4', 'on'],
  'memory.episode.distill.daily_cap': ['C4', 6],

  // 断言状态（记忆时态 v3）：off 不跑 / shadow 只写 claim / on 才允许按核对结果作废。
  'memory.claim.enable': ['C4', 'off'],
  // 每晚最多核对多少条 pending（真库现在 251 条，按 40/晚分批）。
  'memory.claim.daily_max': ['C4', 40],
  // 至少放几天再核对：刚写下的 pending 先别急着判。
  'memory.claim.min_age_days': ['C4', 3],
  // 单次核对超时（毫秒）。
  'memory.claim.timeout_ms': ['C4', 6000],
  // loop 关闭时是否联动记忆：off 不联动 / shadow 只写 claim / on 同时作废。
  'memory.claim.loop_link': ['C4', 'shadow'],
  // 注入侧「还挂着」是否改弱提示：off 保持原样（A 组回放不变）/ on 换成「当时还没做，之后没再确认」。
  'memory.claim.inject': ['C4', 'off'],
  // 模糊最多用几档：1 只删括号 / 2 再删数字 / 3 再删引号原话。默认 3（到头）。
  'memory.fade.max_level': ['C4', 3],
  // 复习抵年龄：被想起过的旧事糊得慢一点（有效年龄 = 真实年龄 ÷ 复习系数，下限 50%）。
  'memory.fade.rehearsal': ['C4', 'on'],
  // 说话模式：auto = 按最近一句判闲聊/干活；chat / work 强制。
  // 干活时不开文体约束——不然改代码会写成小作文。
  'style.mode': ['C4', 'auto'],
  // 文体清单：off 不写、soft 三条（默认）、strong 再加顺序词和小节标题。
  'style.guard': ['C4', 'soft'],
  // 颜文字口径：auto = 按通道（QQ 带，电脑端/微信不带）；on / off 强制。
  // 主人 2026-11-07 定的：电脑端先默认干净，QQ 默认有。
  'style.kaomoji': ['C4', 'auto'],
  // 冲突开案后要不要真的开口问：on = 排一条主动消息问「到底是哪个」；off = 只记进面板。
  'memory.conflict.ask': ['C4', 'on'],
  // 11-10：字面规则挑出来的冲突，先交判官判（取代/补充/无关/不确定），判之前不动手。
  // off = 退回老路：直接开「等你拍板」的卡并排问句。
  'memory.conflict.judge': ['C4', 'on'],
  // 「浮上来」三条通道（配额制）：相关度照旧，额外给重要度锚点 / 24h 新近 / 开环固定名额。
  // 没有这几条，重要但跟这句话无关的东西永远过不了相关度门。
  'memory.float.enable': ['C4', 'on'],
  // 2026-11-15：锚点名额冷却（小时）。同一条记忆在窗口内被名额拉过一次，就不再参与挑选；
  // 0 = 关掉（回到旧行为：钉住的那条每轮都占第一个名额）。
  // 必须在目录里登记，否则 getParam 读不到实例覆盖值。见 docs/功能/1-记忆-读与联想/计划-锚点名额冷却-2026-11-15.md
  'memory.float.anchor.cooldown': ['C4', 24],
  'memory.float.anchor': ['C4', 1],
  'memory.float.fresh': ['C4', 1],
  'memory.float.fresh_hours': ['C4', 24],
  'memory.float.loop': ['C4', 1],
  // 同一条开环几小时内只提一次（防每轮复读）。
  'memory.float.loop.throttle': ['C4', 6],
  // 累计重要性到多少分，把这一窗的流水账压成一条反思。
  'memory.reflect.acc': ['C4', 5.0],
  // ---- 日记 v2：选料 → 原话 → 两段式成文 ----
  // 总开关。off = 回到 v1（当天纪要整包 + 模板兜底），用于对照与回滚。
  'memory.diary.v2': ['C4', 'on'],
  // 2026-12-03（主人）：工作模式继续当旧东西的阀门，但日记单独放行。
  // off = 回到老行为（工作模式下跳过日记）；on = 工作模式照写。（写日记这一步不再受工作模式影响）
  'memory.diary.in_work': ['C4', 'on'],
  // 一篇日记写几件事（1–6）。有几件写几件，不必凑数；超过 6 件就只留最重的。
  'memory.diary.scenes': ['C4', 6],
  // 场景分下限（0–10）。低于它的不选；全低就只写 1 场，按「平常的一天」写。
  'memory.diary.scene.min': ['C4', 3.0],
  // auto = 候选≥6 且有模型时，多调一次小模型选场；off = 纯规则；失败自动回落规则。
  'memory.diary.scene.model': ['C4', 'auto'],
  'memory.diary.select.max_chars': ['C4', 1200],
  // 每个场景抽多少原话（字符 / 轮数上限）。一场长讨论要是只抽几句散点，
  // 日记就只剩一两句话——所以给足原话，让前因后果能连起来。
  // 判据是「对话有没有断」：没断就整段给，不按窗口切。
  'memory.diary.raw.per_scene': ['C4', 8000],
  'memory.diary.raw.max_turns': ['C4', 200],
  // 成文目标和上限（字）。不硬卡：一件小事就短，几件事分开写就长。太短会被打回重写。
  'memory.diary.max_chars': ['C4', 2500],
  // 写不成进待补队列；重试到上限才落素材卡（source='stub'），素材卡之后仍可被重写。
  'memory.diary.retry.max_attempts': ['C4', 12],
  'memory.diary.retry.interval_min': ['C4', 30],
  'memory.diary.stub': ['C4', 'on'],
  // 2026-12-08（W2#6）：工作模式走短版（件标题 + 摘要拼，不调模型）。
  // off（默认）= 工作日照旧写原版；on = 工作日写短版，日常日仍原版。短版和原版共用 version 链。
  'memory.diary.short.work': ['C4', 'off'],
  // 2026-12-08（复查）：短版（source='short'）要不要在模型可用时升级成原版。
  // on（默认）= repairOldDiaries 把最近 repairDays 天内的短版也列入重写；off = 只修 rules/stub。
  'memory.diary.short.upgrade': ['C4', 'on'],
  // 夜间自动重写旧 rules/stub 篇的回看天数。
  'memory.diary.repair.days': ['C4', 7],
  // day = 用当天最强情绪写；live = 用此刻。补写时 day 更不容易错位。
  'memory.diary.mood': ['C4', 'day'],
  // 预取向量的等待上限（毫秒）：bge-m3 冷启动经常超过 150ms。
  'memory.retrieve.vector.wait': ['C4', 400],
  'memory.auto': ['C4', true],
  // 网页这边说完一句，顺手把这句话推到 QQ（走 OneBot 发，外发收不回来，默认关）。
  // 只推「网页起的」回合：这段会话本身就是 QQ 来的（conversation_id 以 qq: 开头）不推，免得一句变两句。
  'qq.relay.enable': ['C4', 'off'],
  // 推过去的单条上限（字）；整段太长就截断，别把一条消息撑成小说。
  'qq.relay.max_chars': ['C4', 800],
  // QQ 桥接（dsh-qq-onebot-bridge）适配总开关。off = 完全不介入，行为和没装一样。
  // 开着才会认 QQ 会话、给它们挂人格包、把 QQ 对话写进记忆。
  'qq.bridge.enable': ['C4', 'off'],
  // 主人 QQ 号，逗号分隔（只填私聊号）。用来区分「主人」和「陌生人」：
  // 桥接插件的 sessionId 是 sha256(chatKey) 前 24 位，只能拿号码正向算去比对，反推不回来。
  'qq.bridge.owner_qq': ['C4', ''],
  // QQ 对话要不要回流进记忆（chat_turns / fragments / 关系账本）。
  // off 时只注入人格、不记东西；陌生人只会落在 chat_turns，不进长期记忆。
  'qq.bridge.ingest': ['C4', 'on'],
  // 桥接插件的会话映射表（key → sessionId，它自己会写 `qq-sessions.json`）。
  // 填了才认得出群号和陌生人：sessionId 里的 hash 是单向的，光凭主人号只能认主人自己。
  // 空 = 去桥接插件配置的工作目录找 qq-sessions.json，找不到就退化成只认主人。
  'qq.bridge.sessions_file': ['C4', ''],
  // 认人硬闸：客人（陌生人私聊 / 群聊）的会话里 memory_search 直接拒。
  // 主人判定跟 QQ 桥接同一套（qq.bridge.owner_qq + qq.owner）；网页/本机一律算主人。
  // off = 完全不管，行为和没这层一样（排查用）。
  'gate.guest.enable': ['C4', 'on'],
  // 概览「嘀咕」：聊完后专用一次模型调用，只给人看、不进 memory_items；关则跳过调用
  'ui.mutter.enabled': ['C4', true],
  'persona.step_cap': ['C0', 0.15],
  'persona.learn_rate': ['C4', 0.05],
  // 五轴证据累加：窗口内同向证据 ≥ min 条、平均强度 ≥ strength，才推一次轴
  'persona.evidence.window': ['C4', 20],
  'persona.evidence.min': ['C4', 3],
  'persona.evidence.strength': ['C4', 0.25],
  // MBTI（四轴）效应挡位：off = 完全不介入；shadow = 只算不用（只更新数字）；on = 影响情绪强度与表达（默认）
  'persona.axes.mode': ['C4', 'on'],
  'affect.decay': ['C4', 0.4],
  // 感受快照：把「上一句的原话 + 当时算出来的数」带回提示词。off = 逐字回到没有它的时候。
  'affect.inject.snapshot': ['C4', 'on'],
  // 多旧就不带了：超过这个钟点（默认 12）算「上一回」，不再当「刚才那一刻」。
  'affect.inject.snapshot.hours': ['C4', 12],
  // 判断层拆两段（2026-11-24）：on = 0 里发反射、settle 收尾；off = 还在 preStep 里等整份 JUDGE_SYS。
  // 这个键必须先在 PARAMS 里声明——getParam 对没声明的键一律返回 undefined（2026-11-14 踩过同一个坑：
  // 库里写了值，代码读出来永远是 undefined，于是开关「看起来关了/开了」其实没动）。
  'affect.v4.judge.split': ['C4', 'off'],
  // 判断层单独的思考档（2026-11-24）。聊天仍用会话里选的档（现在是 high）。
  // 不传时宿主会填模型默认档 high，判断层就把额度想光。low 是轻一档，只作用于这一次调用。
  // 这个键必须在 PARAMS 里：getParam 对没声明的键一律返回 undefined，库里写了也读不到。
  'affect.v4.judge.effort': ['C4', 'low'],
  // 判断层额度（2026-11-26 补声明）：以前是死键——库里写了也读不到，代码写死 3000。
  // 现在真读；默认 3000 不动。压它不会让它少想，只会把额度想光、正文写不出来（11-24 实测 ok=0）。
  'affect.v4.judge.maxTokens': ['C4', 3000],
  // 总结那块的思考档（2026-11-25）。总结走 chat（不是 completeStrict），原来根本没传档，
  // 宿主一律填默认 high——真库 467 次 summarize 平均 5 秒、最长 24.8 秒。low 先试，
  // 回归方式：写回 'high' 或写空串（空串 = 不传档 = 宿主默认）。
  'affect.v4.summary.effort': ['C4', 'low'],
  // 说话那一刻的感觉（feel 工具）：注入开关 / 两条闸。
  // inject=off 就逐字回到没有这条通路的时候；min.gap 是两次记录之间最少隔几秒（防流水账）。
  'affect.feel.inject': ['C4', 'on'],
  'affect.feel.min.gap': ['C4', 12],
  // 换落点：最近几条 feel 的落点（身体/视线/物件/话）连着落在同一类，就提一句换一样。
  // window = 往回看几条；repeat = 连续几条同类才提示。只提示，不拦。
  'affect.feel.anchor.window': ['C4', 5],
  'affect.feel.anchor.repeat': ['C4', 3],
  // 多旧就不带了：超过这个钟点（默认 2）算「上回」，不再冒充「我刚说完」。
  'affect.feel.hours': ['C4', 2],
  // 记忆出生时挂最近一条 feel 的窗口（分钟）：超窗不挂，免得把很久以前的感觉追认给这条记忆。
  'feel.attach.window': ['C4', 30],
  // 回读自己那句话的开关：off 就完全不碰快情绪（自我回读零件）。
  'affect.selfread': ['C4', 'on'],
  // 慢情绪能离水位多远（硬限幅）：0 = 不限。0.2 = 再高兴/再难受，也不许离开水位超过两格十分之一，
  // 免得一串密集对话把它灌成一根柱子。
  'affect.slow.band': ['C4', 0.2],
  // 说话分寸的模型判断（影子）：off = 完全不问模型，逐字回到只有规则档的时候。
  'affect.speech.shadow': ['C4', 'on'],
  // 2026-11-22 主人：关系评价（appraiseWithEdges）先停——它每轮调一次宿主。
  // off 时 v4 情绪链照跑；但它的收尾也是「近十轮收拢」唯一的入口，所以「事」会停更。要用改 on。
  'affect.appraise.edges': ['C4', 'off'],
  // 感受行的词表生成：off = 用回那 24 句模板；voice_hours = 一句生成的话保鲜多久（小时内不重复生成）。
  'affect.speech.voice': ['C4', 'on'],
  'affect.speech.voice_hours': ['C4', 12],
  // 两句之间至少隔几分钟（心情变了也要等一等）：防止一轮一句、白白烧调用。
  'affect.speech.voice_gap_min': ['C4', 30],
  // 上一句摘要（C，2026-11-15）：off = 不压也不读，逐字回到「36 字截断」那版。
  // chars = 压到多少字以内（是上限，不是指标）；只有超过这个字数的回复才调模型。
  'presence.summary': ['C4', 'on'],
  'presence.summary.chars': ['C4', 24],
  // 宿主模型压不出来时换哪个本地模型（走本机 ollama；默认 qwen3:14b，和切事那套一致）。
  'presence.summary.local_model': ['C4', 'qwen2.5:14b-instruct'],
  // 「这会儿心情」和「上一句落在我身上的样子」并成一句（B 项，2026-11-16）。
  // off = 回到两条各说各的（旧样子）。
  'affect.inject.merge': ['C4', 'on'],
  // 两版分寸的盲评（规则 vs 模型）：auto = 走 DSH 的模型服务（默认）；same = 用回话那个模型自评（标独立=false，只当参考）；off = 不评。
  'affect.speech.judge': ['C4', 'auto'],
  // 评委用 DSH 的哪个模型。留空 = 跟当前默认模型一样（等于自评）；写另一个模型 id 才是真独立。
  'affect.speech.judge.model': ['C4', ''],
  // 评委两次之间至少隔几分钟（别一轮一问）。
  'affect.speech.judge.min_gap_min': ['C4', 3],
  // 咽回去的那半句（P3）：影子期只落库、不回读。off = 不落库。
  'affect.unsaid': ['C4', 'on'],
  'affect.mapping': ['C3', 'v1'],
  'affect.dynamics.formula': ['C3', 'v1'],
  // 关系动力学：v1 = 事件 → 三轴（9 号文档）；v0 = 关闭，不动关系
  'relation.dynamics.formula': ['C3', 'v1'],
  // 评价口径：v1=旧（任务相关性）；concern=关切（P1，任务顺不顺不算）
  'affect.appraise.formula': ['C3', 'concern'],
  // 三递质引擎 v4（2026-11-16）：off = 旧路（默认）；on = 切生效（影子期还不做，先留着）。
  'affect.engine': ['C3', 'off'],
  // v4 影子账开关：on = 每轮往 affect_v4_shadow 记一条（只记不生效）；off = 完全不写。
  // 影子默认开：它不读回、不进提示词，开着的风险只是多一行账。
  'affect.engine.shadow': ['C4', 'on'],
  // 事件闸门：on = 事件才改主情绪（默认）；shadow = 只记录不接管
  'affect.gate.mode': ['C4', 'on'],
  // 过闸线。0.10 比影子期松一档：句子还是任务话就过不去，语气一变就能进
  'affect.gate.theta': ['C4', 0.10],
  // 快情绪回落：τ（分钟）+ 伸展指数。τ=20、shape=1.5 → 46 秒几乎不动，5 分钟剩 0.43，1 小时 0.03
  'affect.fast.tau': ['C4', 20],
  'affect.fast.shape': ['C4', 1.5],
  // 慢情绪（v4）：事件当场推一下，平时只往水位回落——不再追「这一小时快情绪的平均值」。
  // 旧版（α=0.09 / β=0.11）把一次冲击摊成六十分之一，一整天只抖 0.03，图上看着是平的。
  // η = 一次事件的推力：s += η·(这次快情绪 − s)，差最多到 2 → 一次最多推 0.24。
  // β = 回水位的速率（每小时）。τ=4h → β=ln2/4≈0.173；4h 是血清素那条线的半衰期。
  // 挤在一起的事件按次数打折：5 分钟窗口里第 n 次，冲击除以 1+0.3n（第 5 下没第 1 下响）。
  'affect.slow.eta': ['C4', 0.12],
  'affect.slow.beta': ['C4', 0.1733],
  'affect.slow.sat.window': ['C4', 5],
  'affect.slow.sat.k': ['C4', 0.3],
  // 相处状态 duty：一整天只在被安排活，这件事本身要留痕，但它不是哪一句话的情绪。
  // 每条 task/directive 加 add（0.01：我们一天几百条，加 0.1 五条就顶格、没有区分度），
  // 按 tau 小时衰减，chat/relation 只保留 relief 成。超过 threshold 才开始压：
  // 目标 = b − bias×(duty − threshold)，满格压 (1−0.4)×0.5 = 0.30。
  'affect.duty.add': ['C4', 0.01],
  'affect.duty.tau': ['C4', 1.5],
  'affect.duty.threshold': ['C4', 0.4],
  'affect.duty.relief': ['C4', 0.3],
  'affect.duty.bias': ['C4', 0.5],
  // 事后复查（影子）：判过的过几个钟头重判一遍，只记「变没变」，不改历史、不碰当下。
  // 每天最多 4 条、每条至少隔 6 小时、两小时内不重复撞模型。0 = 整个关掉。
  'affect.review.enabled': ['C4', 1],
  // 共情怎么接（2026-11-03 加）。v1 = 老行为，只有同向跟着走；v2 = 三种接收方式：
  //   同向 share  = 普通情况下被带动（κ 从 0.25 降到 0.15，别一拽就到底）
  //   反向 hold   = 你沉到 -0.35 以下、我还在 -0.1 以上站得住时，把接收只留三成
  //                 （不是清零——清零会变成冷漠，那是 2026-11-03 第一版踩过的坑）
  //   衰减 dampen = 两边同号且都超过 0.5，接收打五折，免得互相点着
  // 改回 v1 只需要把 mode 写成 v1，方程立刻回到老样子。
  // 2026-11-03 晚：主人说 0.15 让共情占比掉太多（模拟里 −76%），调回 0.19。
  'affect.empathy.mode': ['C4', 'v2'],
  'affect.empathy.share': ['C4', 0.19],
  'affect.empathy.hold': ['C4', 0.35],
  'affect.empathy.dampen': ['C4', 0.5],
  'affect.empathy.invert.below': ['C4', -0.35],
  'affect.empathy.invert.stand': ['C4', -0.1],
  'affect.event.surface': ['C4', 'on'],
  'affect.appraise.sec': ['C4', 'record'],
  'expression.affect.weight': ['C4', 0.25],
  // 自己沉下去的察觉（第三层，情绪调节）：
  //   低于水位超过 drown.th 就算在沉，连续沉够 drown.hours 才认。
  //   认了只做一件事：回水位快一点（beta × beta.mul）。不改判断、不伪造正向情绪。
  //   为什么不一低就扶——一低就扶等于替她决定「你不该难受」。
  'affect.regulate.enabled': ['C4', 1],
  'affect.regulate.drown.th': ['C4', 0.15],
  // 绝对低线：水位本身偏低时（比如 -0.32）「低于水位 0.15」几乎要摸到 -1 才成立，
  // 根本触不到。所以再加一条：慢情绪本身就低过 -0.30 也算在沉。两条满足一条即可。
  'affect.regulate.drown.abs': ['C4', 0.30],
  'affect.regulate.drown.hours': ['C4', 3],
  'affect.regulate.beta.mul': ['C4', 1.2],
  // 触发词账本反哺：同一个词被复查证明判歪过 min.flips 次、且比例到 rate，
  // 以后遇到它把关切度打个折（rel.mul=0.9）。只降一成，不是「判它没事」。
  'affect.trigger.enabled': ['C4', 1],
  'affect.trigger.min.flips': ['C4', 3],
  'affect.trigger.rate': ['C4', 0.5],
  'affect.trigger.rel.mul': ['C4', 0.9],
  // 恢复速度分正负：坏情绪退得快（neg=0.5 → 用时 ×0.5），好情绪留得久（pos=1.5 → 用时 ×1.5）。
  // 两个都给 1 就是「好坏一样快」。2026-11-02 之前是反的（neg 1.4 / pos 0.8）：那阵子一次被凶能压半天。
  // 读参数的下限放到 0.2，嫌不够短直接往下调，不用动代码。
  'affect.recover.neg': ['C4', 0.5],
  'affect.recover.pos': ['C4', 1.5],
  // 恢复还要看是「哪一种」坏：说不清的闷（lost/confused）拖得久，被凶一下（irritated）反而散得快，
  // 高兴（joy/curious）散得最快，平静（calm/peaceful）居中。值是「用时倍数」，都在 1 就是只分正负。
  'affect.recover.deep': ['C4', 1.3],
  'affect.recover.sharp': ['C4', 0.9],
  'affect.recover.bright': ['C4', 0.8],
  'affect.recover.soft': ['C4', 1],
  // 底色自己的波浪（叠在段式慢波上）：日节律 + 累积负荷。
  // 日节律：一天一个来回，相位随 agent 定；0 = 关。
  'affect.baseline.circadian': ['C4', 0.06],
  // 激素纹：水位上的脉冲（一两个小时一个尖，有大小、有安静的时候）+ 1/f 漂移，
  // 刻意不平滑——真实激素不是一条漂亮的正弦。0 = 退回旧的三层平滑底色。
  'affect.baseline.rough': ['C4', 0.08],
  // 长周期：十几到三十几天一个来回，一天里根本看不出来（要拉「一月」才看得到）。
  'affect.baseline.cycle': ['C4', 0.07],
  // 累积负荷（allostatic load）：一直偏着，水位本身被拖走；没刺激就代谢回来。
  // gain 大 / tau 长 = 几天缓不过来；都小 = 没心没肺。
  'affect.baseline.load.gain': ['C4', 0.01],
  'affect.baseline.load.tau': ['C4', 168],
  // 睡眠：两段对话之间的夜里长空档。睡着时回落更快（λ × 这个倍数），醒来重置一部分。
  // lambda=1 等于「睡着和醒着一样慢」，重置=0 等于「醒来不重置」，两个都给 0/1 就是旧行为。
  'affect.sleep.lambda': ['C4', 1.5],
  'affect.sleep.reset': ['C4', 0.06],
  // 不可逆的那一层：水位的随机游走。sd 是稳态标准差（0 = 关，退回纯函数底色），
  // tau 是「走散了多久会被拉回来」的时标（小时）。带状态、存库，重算不会变回原样。
  'affect.walk.sd': ['C4', 0.03],
  'affect.walk.tau': ['C4', 36],
  // 节律被经历改写：深夜（23:00–06:00）还在说话，日节律的相位就往后挪一点（分钟/次，一小时最多一次），
  // 平时按 tau 小时慢慢收回。nightShift=0 = 相位永远不动（旧行为）。
  'affect.circ.nightShift': ['C4', 12],
  'affect.circ.cap': ['C4', 180],
  'affect.circ.tau': ['C4', 72],
  // 快慢耦合：同一句刺激，水位低的时候反应更大、水位高的时候更扛得住。
  // 0 = 关掉（谁说的话都一样重，旧行为）；0.5 = 水位差 1 倍时反应差 ±50%。
  'affect.couple.gain': ['C4', 0.5],
  // 负面打折：难听的话只按这个比例落到强度与愉悦轴上（1 = 原样）。
  // 只折「这一下有多重」，不折闸门——是先被惹到、再决定生多大气，不是干脆没脾气。
  'affect.neg.scale': ['C4', 0.65],
  // 自发扰动：很久没人说话的时候，偶尔自己心里动一下（没来由的烦 / 松一口气）。
  // rate = 每 24 小时几次；idle = 至少要空多久才掷；mag = 那一下的强度。rate=0 关掉。
  'affect.spont.rate': ['C4', 0.6],
  'affect.spont.idle': ['C4', 3],
  'affect.spont.mag': ['C4', 0.12],
  // 事件生命周期：同一段情绪几分钟内再来一句话 → 复现（重新点亮并加强）；刚散场又来 → 不应期打折
  'affect.event.renew': ['C4', 20],
  'affect.event.boost': ['C4', 0.2],
  'affect.event.refractory': ['C4', 2],
  // 上升段：事件不是瞬间到顶，先走 attackStart 那一小步（占这一跳的比例），再用 attack 分钟爬满峰值
  'affect.event.attack': ['C4', 3],
  'affect.event.attackStart': ['C4', 0.5],
  'affect.event.attackShape': ['C4', 1.5],
  'condition.coef': ['C4', 2.5],
  // 驱力的设定点不在这里：它们是 drive_state.setpoint 里自己长出来的基线（见 deficit@v2）
  // v3 = v2 + 五维「重要度」权重（性格 × 价值观，Σw=5），2026-10-30 起为默认
  'drive.deficit.formula': ['C3', 'v3'],
  // 重要度开关：off 时 w ≡ 1，等价于 v2 口径
  'drive.need.weights': ['C3', 'on'],
  // 胃口倍率：0.08 的整体想多要多少。1 = 原值，2 = 两倍（2026-10-30 起默认 2）
  'drive.setpoint.appetite': ['C4', 2],
  // 满足度日回落：0.12 = 八天掉光；太慢会让缺口永远被抹平
  'drive.decay.lambda': ['C4', 0.12],
  // 主动开口门槛：0 = 跟着档位走（D0 不开口 / D1 0.22 / D2 0.15 / D3 0.10）；>0 则强制这个固定值
  'proactive.min_deficit': ['C4', 0],
  // 情绪 → 驱力：on = 过闸的情绪事件结算进满足度；off = 只记不结算
  'drive.affect.coupling': ['C3', 'on'],
  // P2 传感器 v3：shadow = 只算不接管（默认，先并行 48h 对照）；on = 替换满足度；off = 不算
  'drive.sensor.v3': ['C3', 'shadow'],
  // P3 浏览入口：on = act_browse 抓完自动落 browse_items；off = 关上这条输入线
  'drive.browse.ingest': ['C3', 'on'],
  'guard.budget.c3': ['C0', 2],
  // ---------- 心里的一句话（src/modules/mindstate.js）----------
  // 上下文水位：到 ratio 就提一句「该记了」；window=0 表示不猜窗口，只用宿主给的 requestContext。
  'mind.meter.enable': ['C4', 'on'],
  'mind.meter.ratio': ['C4', 0.6],
  'mind.meter.window': ['C4', 0],
  // 复盘欠债：上次整理过了 hours 小时、之后又攒够 min_turns 条才提醒一次；同一句 cooldown 小时冷却。
  'mind.review.enable': ['C4', 'on'],
  'mind.review.hours': ['C4', 20],
  'mind.review.min_turns': ['C4', 20],
  'mind.review.cooldown_hours': ['C4', 6],
}

function parseStored(raw, fallback) {
  if (raw == null) return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/** 读实例参数；无覆盖则回落目录默认值 */
const warnedParams = new Set()
export function getParam(db, aid, key) {
  const spec = PARAMS[key]
  if (!spec) {
    // 2026-12-08（W0#12）：未登记的键只警告一次——写错键名会静默走默认，以前查不出来。
    try {
      const k = String(key)
      if (!warnedParams.has(k)) {
        warnedParams.add(k)
        const row = db.prepare('SELECT value FROM agent_params WHERE agent_id=? AND key=?').get(aid, k)
        if (row) console.warn('[param] 未登记的键被读取：' + k)
      }
    } catch { /* 读不到 agent_params 就只是没警告 */ }
    return undefined
  }
  try {
    const row = db.prepare('SELECT value FROM agent_params WHERE agent_id=? AND key=?').get(aid, key)
    if (row) return parseStored(row.value, spec[1])
  } catch { /* 表未建时回落默认 */ }
  // 没在设置里写过：动机这几档若 flags 里有旧值，页面要显示正在跑的那一档，不能显示目录默认。
  const legacy = flagValue(db, key)
  if (legacy !== undefined) return legacy
  return spec[1]
}

/** 只读实例覆盖值；没有覆盖返回 undefined（要区分「显式改过」时用它，别用 getParam）。 */
/** 实例全部参数快照（含默认） */
export function getAllParams(db, aid) {
  const out = {}
  for (const key of Object.keys(PARAMS)) out[key] = getParam(db, aid, key)
  return out
}

/** 持久化实例参数（不校验等级；调用方负责） */
export function writeParam(db, aid, key, value) {
  if (!PARAMS[key]) err(404, 'NOT_FOUND', '参数不存在')
  db.prepare(`INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
    .run(aid, key, JSON.stringify(value), now())
  return value
}

/** 批量写入（规则版本激活 / 批准提案） */
export function writeParams(db, aid, map) {
  if (!map || typeof map !== 'object') return 0
  let n = 0
  for (const [k, v] of Object.entries(map)) {
    if (!PARAMS[k]) continue
    writeParam(db, aid, k, v)
    n++
  }
  return n
}

export function paramsList(db, aid) {
  agent(db, aid)
  return Object.entries(PARAMS).map(([k, [level]]) => ({
    key: k, value: getParam(db, aid, k), level, direct: level === 'C4',
  }))
}

/** 设置页能改的档。不在表里的值直接拒绝，避免写成一个谁都不认的词。 */
const SWITCH_ENUM = {
  'motive.four': ['off', 'shadow', 'on'],
  'motive.four.read': ['off', 'on'],
  'motive.read.twoLine': ['off', 'on'],
  'motive.anchor.check': ['off', 'shadow', 'on'],
  'memory.facts.v2': ['off', 'on'],
  'memory.facts.explicit': ['off', 'on'],
  'memory.facts.selfmark': ['off', 'shadow', 'on'],
  'memory.facts.selfmark.promote': ['off', 'dry', 'on'],
  'memory.facts.candidate.shadow': ['off', 'on'],
  'memory.facts.quality.read': ['off', 'shadow', 'on'],
  'memory.facts.touch': ['off', 'on'],
  'memory.judge.enable': ['off', 'shadow', 'on'],
}

export function setParam(db, aid, key, body) {
  active(db, aid)
  if (!PARAMS[key]) err(404, 'NOT_FOUND', '参数不存在')
  const [level, def] = PARAMS[key]
  const before = getParam(db, aid, key)
  const val = body.value === undefined ? def : body.value
  // 枚举参数先校验：写个拼错的挡位不至于静默退回 shadow
  if (key === 'persona.axes.mode' && !['off', 'shadow', 'on'].includes(String(val))) {
    err(400, 'INVALID_ARGUMENT', 'persona.axes.mode 只能是 off / shadow / on')
  }
  if (key === 'affect.gate.mode' && !['shadow', 'on'].includes(String(val))) {
    err(400, 'INVALID_ARGUMENT', 'affect.gate.mode 只能是 shadow / on')
  }
  if (key === 'affect.engine.shadow.topic' && !['host', 'local'].includes(String(val))) {
    err(400, 'INVALID_ARGUMENT', 'affect.engine.shadow.topic 只能是 host / local')
  }
  if (key === 'motive.multiparent') {
    err(400, 'INVALID_ARGUMENT', '多父还没接线，这个开关不生效，所以不能改')
  }
  const switchEnum = SWITCH_ENUM[key]
  if (switchEnum && !switchEnum.includes(String(val))) {
    err(400, 'INVALID_ARGUMENT', key + ' 只能是 ' + switchEnum.join(' / '))
  }
  if (level === 'C0') err(409, 'GUARDRAIL', 'C0 参数只能由人离线修改', { level })
  if (level === 'C3' || level === 'C1' || level === 'C2') {
    err(409, 'PROPOSAL_REQUIRED', level + ' 参数不能直改，请发起提案', {
      draft: {
        change_class: level, target: key, before, after: val,
        requires: ['G5_EVIDENCE', 'G6_REVERSIBLE', 'G7_HUMAN'],
      },
    })
  }
  writeParam(db, aid, key, val)
  const cid = nid('chg_')
  db.prepare('INSERT INTO changes VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(cid, null, aid, key, JSON.stringify(before), JSON.stringify(val), now(), 'user', 'user', 'manual', null, null)
  return { change_id: cid, value: val }
}

export function modelStatus() {
  return model.status()
}

export const METRICS = [
  ['memory.recall_hit', '召回命中率 Recall@5'], ['memory.ndcg5', '排序质量 nDCG@5'],
  ['memory.false_recall', '误召回率'], ['memory.time_consistency', '时间一致性'],
  ['memory.cross_session', '跨会话召回'], ['memory.conflict', '冲突检出率 / 解决率'],
  ['memory.inject_usage', '注入利用率'], ['memory.forgetting_fit', '遗忘曲线拟合 R²'],
  ['memory.core_token', '注入 token 占用'],
  ['persona.identity_blind', '同一性盲测'], ['persona.role_knowledge', '角色知识准确率'],
  ['persona.style_consistency', '语气 / 风格一致率'], ['persona.value_drift', '价值观权重月漂移'],
  ['persona.taboo_violation', '禁忌违反率'], ['persona.relation_consistency', '对同一人的态度一致性'],
  ['persona.manual_conflict', '手写区与自动区冲突率'], ['persona.relation_explain', '关系三维更新可解释率'],
  ['affect.label_kappa', '标签一致率（Cohen κ）'], ['affect.intensity_mae', '强度误差 MAE'],
  ['affect.cause_accuracy', '诱因归因准确率'], ['affect.fast_slow_fit', '快 / 慢情绪分离拟合 R²'],
  ['affect.overload', '过载检测 precision / recall'], ['affect.reestimate_agree', '手动重估一致率'],
  ['affect.inertia_anomaly', '情绪惯性异常率'], ['affect.stream_lag', '工况断流告警延迟'],
  ['drive.baseline_error', '缺口基线回归误差'], ['drive.band_switch', '档位切换'],
  ['drive.saturation', '饱和率'], ['drive.proactive_answer', '主动回应率'],
  ['drive.intrude_accept', '主动打扰接受率'], ['drive.gap_behavior', '缺口—行为一致性'],
  ['drive.block_explain', '令牌与冷却拦截可解释'], ['drive.dormant_resume', '休眠恢复正确率'],
  ['self.gate_distribution', '闸门拒绝码分布'], ['self.shadow_accuracy', '影子预测准确率'],
  ['self.pass_rate', '提案通过率'], ['self.rollback_rate', '回滚率'],
  ['self.regression_rate', '变更后回归率'], ['self.mttr', 'MTTR'],
  ['self.audit_complete', '审计完整率'], ['self.revertible', '单字段可回滚率'],
  ['self.shadow_coverage', '影子覆盖率'],
  ['sys.model_switch', '换模型回归通过率'], ['sys.algo_switch', '换算法回归通过率'],
  ['sys.inject_latency', '注入延迟 p95'], ['sys.cache_hit', '前缀缓存命中'],
  ['sys.crash_recovery', '崩溃恢复成功率'], ['sys.backup_drill', '备份恢复演练通过'],
  ['exp.first_screen', '30 秒说清它是谁'], ['exp.two_clicks', '两次点击找到注入来源'],
  ['exp.trust_score', '周问卷信任度'],
  ['affect.read_accuracy', '读你准确率（你亲手纠正）'],
]

// ---------------- 学习开关与冷却（kernel 持有 flags，避免模块循环依赖） ----------------
export const LEARNING_DEFAULTS = { c4Auto: true, personaLearn: true, cooldownRounds: 6 }
export function getLearningPrefs(db, aid) {
  try {
    const row = db.prepare('SELECT value FROM flags WHERE key=?').get('learning:' + aid)
    return { ...LEARNING_DEFAULTS, ...(row ? JSON.parse(row.value) : {}) }
  } catch { return { ...LEARNING_DEFAULTS } }
}
export function setLearningPrefs(db, aid, body) {
  const cur = getLearningPrefs(db, aid)
  const next = {
    c4Auto: body.c4Auto === undefined ? cur.c4Auto : !!body.c4Auto,
    personaLearn: body.personaLearn === undefined ? cur.personaLearn : !!body.personaLearn,
    cooldownRounds: Math.max(0, Math.min(200, Number(body.cooldownRounds ?? cur.cooldownRounds))),
  }
  db.prepare('INSERT INTO flags(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('learning:' + aid, JSON.stringify(next))
  return next
}

export function getFlag(db, key) {
  const r = db.prepare('SELECT value FROM flags WHERE key=?').get(key)
  return r ? r.value : null
}
export function setFlag(db, key, value) {
  db.prepare('INSERT INTO flags(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value))
}
export function clearFlag(db, key) {
  db.prepare('DELETE FROM flags WHERE key=?').run(key)
}


