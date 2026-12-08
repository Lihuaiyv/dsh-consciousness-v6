/**
 * 因果库·读 · S5（2026-12-07）
 * 验：种子（稀有度 / 太新 / HIDE）/ 走边（因并列、后来最多 2 跳、成环不死、uncertain / candidate / 封口 / 悬空不读）/
 *     收口 / 冲突 / related 兜底 / 一句线（预算、砍的顺序、空不出、记到这儿 vs 搁着）/ 追问回执 / 读口账。
 */
import {
  seedsV2, traceOf, lineOf, traceText, readLineV2, recordInject, eventTrace, eventHidden, edgeHidden, READ,
} from '../src/modules/event_causal_read.js'
import { makeDb, addEvent, addEdge, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const NOW = Date.parse('2026-12-07T00:00:00Z')
const T = makeDb('read')
const { db } = T
const fr = [['user', '主人说的一句话'], ['assistant', '我回的一句话'], ['user', '再说一句'], ['assistant', '再回一句']]
const mk = (id, o = {}) => addEvent(db, { day: '2026-12-05', start: '10:00', end: '10:30', session: 's' + id, frags: fr, status: '收起', ...o, id })
const E = (o) => addEdge(db, { pull: 0.9, confidence: 0.9, reason: JSON.stringify({ why: '理由' + (o.from + o.to), frag: 'raw_' + o.to + '_0' }), evidence: '证据' + o.from + o.to, ...o })

mk('A', { title: '定新切法', cues: ['断崖规则'], day: '2026-12-03' })
mk('A2', { title: '看数据', cues: ['别的词语'], day: '2026-12-03', start: '11:00', end: '11:10' })
mk('X', { title: '调整起名和切分', cues: ['落差切分'], day: '2026-12-04' })
mk('Y', { title: '重算三天结果', cues: ['其它词汇'], day: '2026-12-05' })
mk('Z', { title: '写进文档', cues: ['又一个词'], day: '2026-12-06', start: '09:00', end: '09:10' })
mk('W', { title: '换个话题聊聊', cues: ['无关专名'], day: '2026-12-06', start: '12:00', end: '12:10' })
mk('I', { title: '孤立的一件', cues: ['孤立专名'], day: '2026-12-05' })
E({ id: 'eAX', from: 'A', to: 'X', kind: 'cause', pull: 0.9 })
E({ id: 'eA2X', from: 'A2', to: 'X', kind: 'enable', pull: 0.7 })
E({ id: 'eXY', from: 'X', to: 'Y', kind: 'cause', pull: 0.9 })
E({ id: 'eYZ', from: 'Y', to: 'Z', kind: 'resolve', pull: 0.9 })

// ---- 种子 ----
{
  const s = seedsV2(db, AID, '我想聊聊落差切分这个事', { nowMs: NOW, forgotten: new Set() })
  ok('种子：整词撞抓手，撞到 X', s.length === 1 && s[0].id === 'X' && s[0].hits.includes('落差切分'), s)
  ok('种子：没撞上 → 空；空句 → 空', seedsV2(db, AID, '今天天气不错', { nowMs: NOW, forgotten: new Set() }).length === 0 && seedsV2(db, AID, '', { nowMs: NOW }).length === 0)
  ok('种子：刚结束 30 分钟内的不算（那是复述）', seedsV2(db, AID, '落差切分', { nowMs: Date.parse('2026-12-04T10:40:00Z'), forgotten: new Set() }).length === 0 && seedsV2(db, AID, '落差切分', { nowMs: Date.parse('2026-12-04T11:10:00Z'), forgotten: new Set() }).length === 1)
  const s2 = seedsV2(db, AID, '断崖规则 和 落差切分 一起说', { nowMs: NOW, forgotten: new Set(), limit: 5 })
  ok('种子：多个按分数 / 新近排序', s2.map((x) => x.id).join() === 'X,A' || s2.map((x) => x.id).join() === 'A,X', s2.map((x) => x.id))
  ok('种子：被 HIDE 的件不出（X 的 turn 全被忘）', seedsV2(db, AID, '落差切分', { nowMs: NOW, forgotten: new Set(['turn_X_0', 'turn_X_1']) }).length === 0)
}
{
  // 稀有度：同一个抓手挂在 9 件上 → 泛词，不触发
  const t2 = makeDb('df'); const d = t2.db
  for (let i = 0; i < 9; i++) addEvent(d, { id: 'g' + i, day: '2026-12-01', session: 'g' + i, cues: ['泛泛的词语'], frags: fr })
  addEvent(d, { id: 'rare', day: '2026-12-01', session: 'r', cues: ['稀有专名甲'], frags: fr })
  ok('种子：df>8 的泛词不触发，稀有专名触发', seedsV2(d, AID, '泛泛的词语', { nowMs: NOW, forgotten: new Set() }).length === 0 && seedsV2(d, AID, '稀有专名甲', { nowMs: NOW, forgotten: new Set() }).length === 1)
  t2.close()
}
{
  const t = makeDb('dedupe'); const d = t.db
  // 两条都过 specific（不少于 3 字），短的写在前面：不去重就会算两次。
  addEvent(d, { id: 'long', day: '2026-12-01', session: 'lg', cues: ['记忆统一', '记忆统一计划'], frags: fr })
  const s = seedsV2(d, AID, '请看记忆统一计划', { nowMs: NOW, forgotten: new Set() })
  ok('种子：长抓手包住短的只算一次', s.length === 1 && s[0].hits.join() === '记忆统一计划' && s[0].score === 1, s[0])
  addEvent(d, { id: 'short', day: '2026-12-01', session: 'sh', cues: ['继续'], frags: fr })
  addEvent(d, { id: 'alnum', day: '2026-12-01', session: 'an', cues: ['v2'], frags: fr })
  const generic = seedsV2(d, AID, '继续做', { nowMs: NOW, forgotten: new Set() })
  const named = seedsV2(d, AID, '改到 v2', { nowMs: NOW, forgotten: new Set() })
  ok('种子：两字常用词不算，两字带字母数字算', generic.length === 0 && named.some((x) => x.id === 'alnum'), { generic, named })
  t.close()
}
{
  const t = makeDb('st'); const d = t.db
  addEvent(d, { id: 'open', day: '2026-12-01', session: 'o', cues: ['状态专名'], status: null, frags: fr })
  addEvent(d, { id: 'shut', day: '2026-12-01', session: 'c', cues: ['状态专名'], status: null, frags: fr, start: '12:00', end: '12:20' })
  d.prepare('INSERT INTO event_state(event_id, agent_id, day, status, updated_at) VALUES(?,?,?,?,?)').run('shut', AID, '2026-12-01', 'closed', '2026-12-01T12:20:00.000Z')
  const s = seedsV2(d, AID, '状态专名', { nowMs: NOW, forgotten: new Set(), limit: 5 })
  ok('种子：event_state 已封口的件不出，哪怕 events_v2.status 是空', s.map((x) => x.id).join() === 'open', s.map((x) => x.id))
  addEvent(d, { id: 'src', day: '2026-12-02', session: 'src', cues: ['另一专名'], frags: fr })
  addEdge(d, { id: 'eShut', from: 'shut', to: 'src', kind: 'cause', pull: 0.9, confidence: 0.9, reason: '{}' })
  const tr = traceOf(d, AID, 'src', { nowMs: NOW, forgotten: new Set() })
  ok('走边：只在 event_state 封口的因不进线', !!tr && !tr.causes.some((c) => c.ev && c.ev.id === 'shut'), tr && tr.causes.map((c) => c.ev && c.ev.id))
  t.close()
}

// ---- 走边 ----
const none = new Set()
{
  const t = traceOf(db, AID, 'X', { nowMs: NOW, forgotten: none })
  ok('走边·因：并列给出 A 和 A2，按 |pull|×置信排（A 在前）', t.causes.map((c) => c.ev.id).join() === 'A,A2', t.causes.map((c) => c.ev.id))
  ok('走边·后来：最多 2 跳 X→Y→Z', t.down.map((d) => d.ev.id).join() === 'Y,Z', t.down.map((d) => d.ev.id))
  ok('走边·现在到哪：走到的最后一件 Z；不是「记到这儿」', t.now.ev.id === 'Z' && t.openEnd === false)
  const ty = traceOf(db, AID, 'Y', { nowMs: NOW, forgotten: none })
  ok('走边·收口：Y 有 resolve 指出去 → 收口于 Z', ty.closedBy && ty.closedBy.ev.id === 'Z' && ty.closedBy.edge.kind === 'resolve')
  const tz = traceOf(db, AID, 'Z', { nowMs: NOW, forgotten: none })
  ok('走边·没有出边 = 记到这儿（openEnd），不说结束', tz.openEnd === true && tz.down.length === 0 && tz.closedBy === null)
  const ti = traceOf(db, AID, 'I', { nowMs: NOW, forgotten: none })
  ok('走边：孤立件 → 线是空的', ti && ti.causes.length === 0 && ti.down.length === 0 && lineOf(ti).text === '')
  ok('走边：件不存在 → null', traceOf(db, AID, 'nope', { nowMs: NOW, forgotten: none }) === null)
}
{
  // 成环：Z→X 反馈回路，不死循环、不重复
  addEdge(db, { id: 'eZX', from: 'Z', to: 'X', kind: 'cause', pull: 0.9, confidence: 0.9, reason: '{}' })
  const t = traceOf(db, AID, 'X', { nowMs: NOW, forgotten: none })
  ok('走边·成环：X 的后来仍是 Y,Z，不回到 X', t.down.map((d) => d.ev.id).join() === 'Y,Z', t.down.map((d) => d.ev.id))
  ok('走边·成环：Z 也成了 X 的因（反馈回路），读时照样并列给出', t.causes.some((c) => c.ev.id === 'Z'))
  db.prepare("DELETE FROM event_edges WHERE id='eZX'").run()
}
{
  addEdge(db, { id: 'eUnc', from: 'I', to: 'X', kind: 'cause', direction: 'uncertain', pull: 0.9, confidence: 0.9, reason: '{}' })
  addEdge(db, { id: 'eCand', from: 'W', to: 'X', kind: 'cause', pull: 0.9, confidence: 0.9, status: 'candidate', reason: '{}' })
  addEdge(db, { id: 'eRej', from: 'W', to: 'X', kind: 'none', pull: 0, confidence: 0.9, status: 'rejected', reason: '{}' })
  addEdge(db, { id: 'eSeal', from: 'W', to: 'X', kind: 'enable', pull: 0.9, confidence: 0.9, validTo: '2026-12-06T00:00:00Z', reason: '{}' })
  const t = traceOf(db, AID, 'X', { nowMs: NOW, forgotten: none })
  ok('不读：uncertain 方向 / candidate / rejected / 封口的边都不进因', t.causes.map((c) => c.ev.id).join() === 'A,A2', t.causes.map((c) => c.ev.id))
  for (const id of ['eUnc', 'eCand', 'eRej', 'eSeal']) db.prepare('DELETE FROM event_edges WHERE id=?').run(id)
}
{
  addEdge(db, { id: 'eDang', from: 'GHOST', to: 'X', kind: 'cause', pull: 0.95, confidence: 0.95, reason: '{}' })
  const t = traceOf(db, AID, 'X', { nowMs: NOW, forgotten: none })
  ok('悬空边（端点件不存在）读时自动没了，不炸', t.causes.map((c) => c.ev.id).join() === 'A,A2')
  db.prepare("DELETE FROM event_edges WHERE id='eDang'").run()
}
{
  // 冲突：未统一才带；sublated 了不带
  addEdge(db, { id: 'eCon', from: 'A', to: 'A2', kind: 'contradict', direction: 'both', pull: -0.7, confidence: 0.8, reason: '{}' })
  const t = traceOf(db, AID, 'A', { nowMs: NOW, forgotten: none })
  ok('冲突：未统一（resolution 空）→ 带出对手', t.conflicts.length === 1 && t.conflicts[0].ev.id === 'A2', t.conflicts.length)
  ok('冲突：不当成因 / 后来', !t.down.some((d) => d.ev.id === 'A2') && !t.causes.some((c) => c.ev.id === 'A2'))
  db.prepare("UPDATE event_edges SET resolution='sublated' WHERE id='eCon'").run()
  ok('冲突：sublated 之后不再当「未统一」', traceOf(db, AID, 'A', { nowMs: NOW, forgotten: none }).conflicts.length === 0)
  db.prepare("UPDATE event_edges SET resolution='suspended' WHERE id='eCon'").run()
  ok('冲突：suspended 仍算「未统一」', traceOf(db, AID, 'A', { nowMs: NOW, forgotten: none }).conflicts.length === 1)
  db.prepare("DELETE FROM event_edges WHERE id='eCon'").run()
}
{
  // related 兜底：只在没有强出边时出，且只取时间在它之后的
  addEdge(db, { id: 'eRel', from: 'Z', to: 'W', kind: 'related', direction: 'both', pull: 0.2, confidence: 0.8, status: 'weak', reason: '{}' })
  addEdge(db, { id: 'eRelBack', from: 'I', to: 'Z', kind: 'related', direction: 'both', pull: 0.2, confidence: 0.8, status: 'weak', reason: '{}' })
  const tz = traceOf(db, AID, 'Z', { nowMs: NOW, forgotten: none })
  ok('related 兜底：Z 无强出边 → 带后面的 W；更早的 I 不带', tz.related.map((r) => r.ev.id).join() === 'W' && tz.openEnd === true, tz.related.map((r) => r.ev.id))
  const tx = traceOf(db, AID, 'X', { nowMs: NOW, forgotten: none })
  ok('related 兜底：有强出边时不出 related', tx.related.length === 0)
  const l = lineOf(tz)
  ok('related 措辞：写明「没证据说是它引出来的」，不冒充因果', l.text.includes('没证据说是它引出来的') && l.text.includes('「换个话题聊聊」'), l.text)
  for (const id of ['eRel', 'eRelBack']) db.prepare('DELETE FROM event_edges WHERE id=?').run(id)
}

// ---- HIDE ----
{
  const fgA = new Set(['turn_A_0', 'turn_A_1'])
  ok('HIDE：件的 turn 被忘 ≥50% → 件不可见', eventHidden(db, AID, 'A', fgA) === true && eventHidden(db, AID, 'X', fgA) === false && eventHidden(db, AID, 'A', new Set()) === false)
  ok('HIDE：只忘一半以下不算（4 条里 1 个 turn 的一半=1/2 → 刚好算）', eventHidden(db, AID, 'A', new Set(['turn_A_0'])) === true && eventHidden(db, AID, 'A', new Set(['turn_other'])) === false)
  const t = traceOf(db, AID, 'X', { nowMs: NOW, forgotten: fgA })
  ok('HIDE：A 被忘 → 它不再出现在 X 的因里；A2 照常', t.causes.map((c) => c.ev.id).join() === 'A2', t.causes.map((c) => c.ev.id))
  ok('HIDE：种子被忘 → traceOf 返回 null', traceOf(db, AID, 'A', { nowMs: NOW, forgotten: fgA }) === null)
  // 证据碎片被忘：eAX 的 reason.frag = raw_X_0（X 的第一条）→ X 的 turn_X_0 被忘时，这条边不读，但 X 本身还可见（只忘了一个 turn：2/2？）
  const fgFrag = new Set(['turn_X_0'])
  const edge = db.prepare("SELECT * FROM event_edges WHERE id='eAX'").get()
  ok('HIDE：边的证据碎片所在 turn 被忘 → 这条边不读', edgeHidden(db, edge, fgFrag) === true && edgeHidden(db, edge, new Set()) === false)
  ok('HIDE：解除后自动恢复（不写库）', traceOf(db, AID, 'X', { nowMs: NOW, forgotten: new Set() }).causes.length === 2 && db.prepare("SELECT valid_to FROM event_edges WHERE id='eAX'").get().valid_to === null)
}

// ---- 一句线 ----
{
  const t = traceOf(db, AID, 'X', { nowMs: NOW, forgotten: none })
  const l = lineOf(t)
  ok('一句线：≤200 字，带括号，含因与后来', l.text.startsWith('（') && l.text.endsWith('）') && l.chars <= READ.budget && l.text.includes('因有2个') && l.text.includes('后来引出「重算三天结果」'), l)
  const one = traceOf(db, AID, 'Y', { nowMs: NOW, forgotten: none })
  const l1 = lineOf(one)
  ok('一句线：单个因 → 「接着「X」来的——理由」；resolve → 「…把它收了口」', l1.text.includes('「重算三天结果」是接着「调整起名和切分」来的——理由XY') && l1.text.includes('「写进文档」把它收了口'), l1.text)
  const lz = lineOf(traceOf(db, AID, 'Z', { nowMs: NOW, forgotten: none }))
  ok('一句线：Z 有因没后续 → 「记到这儿，后面没记下直接的后续」', lz.text.includes('记到这儿，后面没记下直接的后续'), lz.text)
ok('一句线：总是点名说的是哪件事（独立注入时不会没头没尾）', lz.text.includes('「写进文档」') && lineOf(traceOf(db, AID, 'X', { nowMs: NOW, forgotten: none })).text.includes('「调整起名和切分」'), lz.text)
  ok('一句线：搁着（很久没动、收起）→ 「之后搁着了」', lineOf(traceOf(db, AID, 'Z', { nowMs: Date.parse('2027-06-01T00:00:00Z'), forgotten: none })).text.includes('之后搁着了'))
  ok('一句线：什么都没有 → 空串', lineOf(null).text === '' && lineOf(traceOf(db, AID, 'I', { nowMs: NOW, forgotten: none })).text === '')
  const tiny = lineOf(t, { budget: 40 })
  ok('一句线：预算 40 → 不超 40 字，仍闭合', tiny.chars <= 40 && tiny.text.endsWith('）'), tiny)
}
{
  // 砍的顺序：事内转折 → related → 第二跳 → 多余的因
  const ti = makeDb('cut'); const d = ti.db
  const f = [['user', '主人说的一句话'], ['assistant', '我回的一句话'], ['user', '再说一句'], ['assistant', '再回一句'], ['user', '第三句'], ['assistant', '第三回']]
  const L = '很长很长很长很长很长很长很长的标题'
  for (const id of ['p', 'q', 'r', 's', 'u']) addEvent(d, { id, title: L + id, day: '2026-12-05', session: id, frags: f, status: '收起' })
  const dd = { agent: AID }
  addEdge(d, { from: 'p', to: 'q', kind: 'cause', reason: JSON.stringify({ why: '理由一', frag: 'raw_q_0' }) })
  addEdge(d, { from: 'q', to: 'r', kind: 'cause', reason: '{}' })
  addEdge(d, { from: 'r', to: 's', kind: 'cause', reason: '{}' })
  addEdge(d, { id: 'in1', from: 'raw_q_0', to: 'raw_q_2', kind: 'revise', level: -1, reason: JSON.stringify({ why: '中途主人纠了放宽对象', event: 'q', frag: 'raw_q_2' }) })
  const full = lineOf(traceOf(d, AID, 'q', { nowMs: NOW, forgotten: new Set() }), { budget: 400 })
  ok('事内转折：有 level −1 的边时，一句线末尾带「中途：…」', full.text.includes('中途：中途主人纠了放宽对象'), full.text)
  const cut = lineOf(traceOf(d, AID, 'q', { nowMs: NOW, forgotten: new Set() }), { budget: 60 })
  ok('砍的顺序：预算紧时先砍「中途」，因和后来还在', !cut.text.includes('中途') && cut.text.includes('接着') , cut.text)
  ti.close()
}

// ---- 真 14B 写出来的理由读给人听（试点读模拟发现的） ----
{
  const tr = makeDb('why'); const d = tr.db
  const f = [['user', '主人说的一句话'], ['assistant', '我回的一句话'], ['user', '再说一句'], ['assistant', '再回一句']]
  for (const id of ['p', 'q', 'r']) addEvent(d, { id, title: '件' + id, day: '2026-12-05', session: id, frags: f, status: '收起' })
  addEdge(d, { id: 'e1', from: 'p', to: 'q', kind: 'cause', reason: JSON.stringify({ why: 'B 开头引用了 A 末尾推荐的具体结构。', frag: 'raw_q_0' }) })
  addEdge(d, { id: 'e2', from: 'q', to: 'r', kind: 'cause', reason: JSON.stringify({ why: '追问了刚定下的阈值。', frag: 'raw_r_0' }) })
  addEdge(d, { id: 'in1', from: 'raw_q_0', to: 'raw_q_2', kind: 'revise', level: -1, reason: JSON.stringify({ why: '从 8 开始，之前的讨论被纠正。', event: 'q', frag: 'raw_q_2' }) })
  addEdge(d, { id: 'in2', from: 'raw_q_1', to: 'raw_q_3', kind: 'revise', level: -1, reason: JSON.stringify({ why: 'B 纠正了 A 的说法', event: 'q', frag: 'raw_q_3' }) })
  const lq = lineOf(traceOf(d, AID, 'q', { nowMs: NOW, forgotten: new Set() }), { budget: 400 }).text
  ok('理由里带「A / B」代号的整句不进线（读给人听没意义）', !/[AB] ?(开头|末尾|的)/.test(lq) && !lq.includes('B 开头'), lq)
  const lr = lineOf(traceOf(d, AID, 'r', { nowMs: NOW, forgotten: new Set() }), { budget: 400 }).text
  ok('干净的理由照常带，句末标点不重复（不出现「。。」）', lr.includes('——追问了刚定下的阈值') && !lr.includes('。。') && !lq.includes('。。'), { lq, lr })
  addEdge(d, { id: 'in3', from: 'raw_q_0', to: 'raw_q_3', kind: 'revise', level: -1, reason: JSON.stringify({ why: '从 8 开始，之前的讨论被纠正。', event: 'q', frag: 'raw_q_3' }) })
  const dup = lineOf(traceOf(d, AID, 'q', { nowMs: NOW, forgotten: new Set() }), { budget: 400 }).text
  ok('事内转折里理由重复（14B 常给两条一样的话）→ 只说一遍（真 worker 端到端模拟发现）', (dup.match(/从 8 开始，之前的讨论被纠正/g) || []).length === 1, dup)
  ok('事内转折里带代号的条目被丢，干净的留下，标点不重复', lq.includes('中途：从 8 开始，之前的讨论被纠正') && !lq.includes('纠正了 A'), lq)
  tr.close()
}

// ---- 入口 / 账 / 追问 ----
{
  const r = readLineV2(db, AID, '说到落差切分', { nowMs: NOW, forgotten: none })
  ok('readLineV2：话 → 种子 X → 一句线，带种子 id 和边 id 列表', r.seed === 'X' && r.text.includes('「调整起名和切分」') && r.edgeIds.includes('eAX') && r.edgeIds.includes('eXY'), r)
  const r2 = readLineV2(db, AID, '孤立专名 和 落差切分 一起', { nowMs: NOW, forgotten: none })
  ok('readLineV2：第一个种子没线可出就试下一个（孤立件 I 没边 → 用 X）', r2.seed === 'X', r2)
  ok('readLineV2：没撞上 / 空 → 空串', readLineV2(db, AID, '今天天气不错', { nowMs: NOW, forgotten: none }).text === '')
  const empty = makeDb('emp'); addEvent(empty.db, { id: 'only', cues: ['唯一专名乙'], frags: fr })
  ok('readLineV2：库里一条边都没有 → 空串（不编）', readLineV2(empty.db, AID, '唯一专名乙', { nowMs: NOW, forgotten: new Set() }).text === '')
  empty.close()
  recordInject(db, AID, r, { channel: 'chat' })
  const row = db.prepare("SELECT payload FROM events WHERE type='event.causal.inject'").get()
  ok('读口账：events 里记一条 event.causal.inject（seed / edges / chars / channel）', row && JSON.parse(row.payload).seed === 'X' && JSON.parse(row.payload).edges.length >= 2 && JSON.parse(row.payload).channel === 'chat', row)
}
{
  const w = eventTrace(db, AID, { query: '落差切分', ask: 'why', nowMs: NOW, forgotten: none })
  ok('追问·why：列出并列的因，带证据，不给「后来」', w.ok && w.text.includes('因（并列，不融合）') && w.text.includes('证据AX') && !w.text.includes('后来：'), w.text)
  const a = eventTrace(db, AID, { eventId: 'Y', ask: 'after', nowMs: NOW, forgotten: none })
  ok('追问·after：给后来，不给因', a.ok && a.text.includes('后来：') && !a.text.includes('因（并列'), a.text)
  const s = eventTrace(db, AID, { eventId: 'Y', ask: 'settled', nowMs: NOW, forgotten: none })
  ok('追问·settled：收口于 Z', s.text.includes('收口：') && s.text.includes('写进文档'), s.text)
  const o = eventTrace(db, AID, { eventId: 'X', ask: 'open', nowMs: NOW, forgotten: none })
  ok('追问·open：现在到哪 = Z', o.text.includes('现在到哪：「写进文档」'), o.text)
  const all = eventTrace(db, AID, { eventId: 'X', ask: 'all', nowMs: NOW, forgotten: none })
  ok('追问·all：≤600 字', all.text.length <= READ.traceBudget, all.text.length)
  ok('追问：没撞上 / 没有这件事 → ok=false 给人话', eventTrace(db, AID, { query: '今天天气不错', nowMs: NOW, forgotten: none }).ok === false && eventTrace(db, AID, { eventId: 'nope', nowMs: NOW, forgotten: none }).ok === false)
  ok('追问：问法乱写 → 当 all，不炸', eventTrace(db, AID, { eventId: 'X', ask: '随便', nowMs: NOW, forgotten: none }).ok)
  ok('追问：没找到直接证据 ≠ 没有（措辞）', eventTrace(db, AID, { eventId: 'I', ask: 'why', nowMs: NOW, forgotten: none }).text.includes('没找到直接证据（不等于没有）'))
}

T.close()
done()
