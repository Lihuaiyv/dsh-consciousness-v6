/**
 * 因果库·写 · S2 件间管线（2026-12-07）
 * 验：happy path 写一行（每列）/ 幂等（done 账）/ 失败≠none / 证据编造 / 反事实降级 / 方向 /
 *     无序对判重 / 度上限（两端）/ 换版重判封口 / 悬空扫除 / 该判哪几天 / 范围随先写的边长出来。
 * 假模型，临时库，不联网。
 */
import { blockOf, BLOCK } from '../src/modules/queue_policy.js'
import {
  RUBRIC, judgeEvent, judgeDay, daysToJudge, sweepDangling, loadEvent, isDone, failCount, judgeTag, FAIL_MAX, CAPS, pairRows, clearShadowDone,
} from '../src/modules/event_causal_link.js'
import { makeDb, addEvent, addEdge, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const EV_B = '怎么又变多了，不是只往块数少的一侧变吗？'
const EV_A = '改成单边了，只在块数更少那一侧放宽百分之二十五'

/** 假模型：按 system 开头分发；scripts 里每种可以是函数 / 字符串 / 'throw' 数组（用一个弹一个，最后一个重复）。 */
function fake(s) {
  const calls = { triage: 0, seam: 0, cf: 0, labels: new Set(), texts: [] }
  const pick = (v, n) => { const x = Array.isArray(v) ? v[Math.min(n, v.length - 1)] : v; if (x === 'throw') throw new Error('boom'); return typeof x === 'function' ? x() : x }
  const complete = async ({ system, text, label }) => {
    calls.labels.add(label)
    if (system.startsWith('你是事件归线员')) { calls.texts.push(text); return pick(s.triage, calls.triage++) }
    if (system.startsWith('你是事件关系判断员')) return pick(s.seam, calls.seam++)
    if (system.startsWith('给你 A 和 B')) return pick(s.cf, calls.cf++)
    return ''
  }
  return { complete, calls }
}
const T1 = '{"picks":[{"n":1,"rel":"causal"}],"new_line":false}'
const SEAM_CAUSE = JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 3, confidence: 0.85, evidence: EV_B, uses: EV_A, shared: '放宽规则', side: 'B', why: 'B 开头追问 A 刚定的规则' })
const CF_GONE = '{"still":false,"why":"没有 A 不会这样问"}'
const seed = (T) => {
  const d = T.db
  addEvent(d, { id: 'A', day: '2026-12-05', start: '14:33', end: '14:43', session: 's', title: '定新切法', cues: ['断崖'], frags: [['user', '你认为哪种切法比较好？'], ['assistant', EV_A + '。新规则已经实施，放宽规则就按这个来。']] })
  addEvent(d, { id: 'B', day: '2026-12-05', start: '14:44', end: '15:59', session: 's', title: '调整起名和切分', cues: ['落差'], frags: [['user', EV_B], ['assistant', '你看得准，是我上一版写错了，放宽规则那一步漏了。']] })
  return { A: loadEvent(d, AID, 'A'), B: loadEvent(d, AID, 'B') }
}
const edges = (db) => db.prepare('SELECT * FROM event_edges ORDER BY created_at, id').all()
const OPT = { judge: judgeTag(), nowIso: '2026-12-07T10:00:00.000Z' }
const OPT_CF = { ...OPT, cf: true } // 反事实默认关（金标实测鉴别力弱、砍召回），要测它的路径显式打开

// ---- 1 第一件：没有范围，不调模型，记 done ----
{
  const T = makeDb('p1'); const { A } = seed(T)
  const f = fake({ triage: 'x', seam: 'x', cf: 'x' })
  const r = await judgeEvent(T.db, AID, A, { ...OPT, complete: f.complete })
  ok('第一件：范围空 → 0 次调用、记 done、算「新起一条线」', r.calls === 0 && r.scope === 0 && r.newLine && isDone(T.db, 'A'), r)
  ok('第一件：没有写任何边', edges(T.db).length === 0)
  T.close()
}

// ---- 2 happy path：每一列都对 ----
{
  const T = makeDb('p2'); const { A, B } = seed(T)
  const f = fake({ triage: T1, seam: SEAM_CAUSE, cf: CF_GONE })
  const r = await judgeEvent(T.db, AID, B, { ...OPT_CF, complete: f.complete })
  const e = edges(T.db)
  ok('happy：3 次调用（triage + seam + cf），写 1 行', r.calls === 3 && e.length === 1 && r.wrote.length === 1, r)
  const x = e[0] || {}
  ok('happy：from=A to=B kind=cause direction=forward level=0', x.from_id === 'A' && x.to_id === 'B' && x.kind === 'cause' && x.direction === 'forward' && x.level === 0, x)
  ok('happy：档 3 → pull 0.9，confirmed，judge 带版本', x.pull === 0.9 && x.status === 'confirmed' && x.judge === judgeTag() && x.judge.endsWith('@' + RUBRIC), x)
  const rs = JSON.parse(x.reason || '{}')
  ok('happy：reason 是 JSON，side=B，frag=B 的第一条碎片，cf=gone，rubric 对', rs.side === 'B' && rs.frag === 'raw_B_0' && rs.cf === 'gone' && rs.rubric === RUBRIC && rs.sealed === null, rs)
  ok('happy：evidence 原文留着；valid_from = B 的 end_at；valid_to 空', x.evidence === EV_B && x.valid_from === loadEvent(T.db, AID, 'B').end_at && x.valid_to === null, x)
  ok('happy：id 是 ee_ + 16 位', /^ee_[0-9a-f]{16}$/.test(x.id), x.id)
  ok('happy：B 记了 done 账，没有 fail 账', isDone(T.db, 'B') && failCount(T.db, 'B') === 0)
  ok('标签：只用 causal: 前缀，且都落夜间整理块（块 3）', [...f.calls.labels].every((l) => l.startsWith('causal:')) && [...f.calls.labels].every((l) => blockOf(l) === BLOCK.night), [...f.calls.labels])
  // 幂等
  const again = await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('幂等：同一件再判 → skipped done，0 调用，行数不变', again.skipped === 'done' && again.calls === 0 && edges(T.db).length === 1)
  T.close()
}

// ---- 2b D102：complete 返回对象 { text } 也要认 ----
{
  const T = makeDb('p2b'); const { B } = seed(T)
  const f = fake({ triage: T1, seam: SEAM_CAUSE, cf: CF_GONE })
  const wrapped = async (a) => ({ text: await f.complete(a), ms: 5, model: 'm' })
  const r = await judgeEvent(T.db, AID, B, { ...OPT, complete: wrapped })
  ok('D102：complete 返回 {text,ms,model} 对象 → 照常判出，不是 [object Object]', r.wrote.length === 1 && edges(T.db)[0].kind === 'cause', r)
  T.close()
}

// ---- 3 证据编造 / 反事实 / 明确 none ----
{
  const T = makeDb('p3'); const { B } = seed(T)
  const fab = JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 3, confidence: 0.9, evidence: '这句话原文里根本没有出现过的一整句', side: 'B', why: '编的' })
  const f = fake({ triage: T1, seam: fab, cf: CF_GONE })
  const r = await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  const x = edges(T.db)[0]
  ok('编造证据：因果族写成 candidate，不读；不调反事实（2 次调用）', x && x.status === 'candidate' && r.calls === 2 && JSON.parse(x.reason).verify === 'miss', { r, x })
  T.close()
}
{
  const T = makeDb('p3b'); const { B } = seed(T)
  const f = fake({ triage: T1, seam: SEAM_CAUSE, cf: '{"still":true,"why":"没有 A 也会这样"}' })
  await judgeEvent(T.db, AID, B, { ...OPT_CF, complete: f.complete })
  const x = edges(T.db)[0]; const rs = JSON.parse(x.reason)
  ok('反事实 still=true：保留 kind、只降置信（不当硬砍）', x.kind === 'cause' && x.status === 'confirmed' && Math.abs(x.confidence - 0.595) < 0.001 && rs.cf === 'still' && rs.note === 'cf-still->keep-kind', { x, rs })
  T.close()
}
{
  const T = makeDb('p3c'); const { B } = seed(T)
  const f = fake({ triage: T1, seam: SEAM_CAUSE, cf: '看不懂' })
  await judgeEvent(T.db, AID, B, { ...OPT_CF, complete: f.complete })
  const x = edges(T.db)[0]
  ok('反事实没给出可用输出：保留 confirmed（cf 只记 unavailable，不当否决），也不丢', x && x.status === 'confirmed' && JSON.parse(x.reason).note === 'cf-unavailable-keep' && JSON.parse(x.reason).cf === 'unavailable', x)
  T.close()
}
{
  const T = makeDb('p3d'); const { B } = seed(T)
  const f = fake({ triage: T1, seam: '{"relation":"none","why":"换题"}', cf: CF_GONE })
  const r = await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  const x = edges(T.db)[0]
  ok('明确 none：写 rejected（判过的账），pull 0，不调 cf，B 记 done', x && x.status === 'rejected' && x.kind === 'none' && x.pull === 0 && r.calls === 2 && isDone(T.db, 'B'), { x, r })
  const rr = await judgeEvent(T.db, AID, loadEvent(T.db, AID, 'B'), { ...OPT, complete: f.complete })
  ok('rejected 行不进读（liveEdges 只认 confirmed / weak）', (await import('../src/modules/event_causal_link.js')).liveEdges(T.db, AID).length === 0 && rr.skipped === 'done')
  T.close()
}
{
  // 非因果关系证据核不上 → 按没关系（rejected），不留 related
  const T = makeDb('p3e'); const { B } = seed(T)
  const f = fake({ triage: T1, seam: JSON.stringify({ relation: 'related', confidence: 0.9, evidence: '原文里没有的十个字以上的话', side: 'A', why: '同话题' }), cf: CF_GONE })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  const x = edges(T.db)[0]
  ok('related 证据核不上 → rejected（宁可少连）', x && x.status === 'rejected' && x.kind === 'none' && JSON.parse(x.reason).demotedFrom === 'related', x)
  T.close()
}
{
  const T = makeDb('p3f'); const { B } = seed(T)
  const f = fake({ triage: T1, seam: JSON.stringify({ relation: 'related', confidence: 0.3, evidence: EV_B, shared: '放宽规则', side: 'B', why: '勉强' }), cf: CF_GONE })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('related 置信度不拦（14B 对 related 常填 0，照抄 schema 示例；刹车是 shared）：置信 0.3 + 有 shared → weak', edges(T.db)[0].status === 'weak' && edges(T.db)[0].kind === 'related')
  T.close()
}

// ---- 3g 默认关反事实 + uses 把关（金标 60 对实测后的 r2/r3 设计） ----
{
  const T = makeDb('u1'); const { B } = seed(T)
  const f = fake({ triage: T1, seam: SEAM_CAUSE, cf: CF_GONE })
  const r = await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  const x = edges(T.db)[0]; const rs = JSON.parse(x.reason)
  ok('默认不调反事实：2 次调用（triage + seam），因果族 confirmed，reason.cf=null', r.calls === 2 && f.calls.cf === 0 && x.status === 'confirmed' && rs.cf === null, { r, rs })
  ok('uses 核验过：reason 记 uses_frag（A 里被用到的那一句所在碎片）和那一句', rs.uses_frag === 'raw_A_1' && rs.uses_text === EV_A, rs)
  T.close()
}
for (const [name, uses] of [['没写 uses', undefined], ['uses 是编的（A 里没有）', '这句话在 A 里根本找不到的一整句'], ['uses 抄的是 B 的话（不在 A 里）', EV_B], ['uses 太短（<8 字）', '改好了']]) {
  const T = makeDb('u2'); const { B } = seed(T)
  const seam = JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 3, confidence: 0.9, evidence: EV_B, ...(uses === undefined ? {} : { uses }), side: 'B', why: 'x' })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: fake({ triage: T1, seam, cf: CF_GONE }).complete })
  const x = edges(T.db)[0]
  ok('因果族要 uses：' + name + ' → candidate（不读），reason.uses=miss', x && x.status === 'candidate' && JSON.parse(x.reason).uses === 'miss', x)
  T.close()
}
{
  const T = makeDb('u3'); const { B } = seed(T)
  const seam = JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 2, confidence: 0.9, evidence: '怎么又变多了，不', uses: EV_A, side: 'B', why: 'x' })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: fake({ triage: T1, seam, cf: CF_GONE }).complete })
  ok('证据 8 个字（去空白后）就够；存下来的是核验过的这一段', edges(T.db)[0].status === 'confirmed' && edges(T.db)[0].evidence === '怎么又变多了，不', edges(T.db)[0])
  T.close()
}
{
  const T = makeDb('u4'); const { B } = seed(T)
  const seam = JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 3, confidence: 0.9, evidence: '主人：' + EV_B + '\n我：你看得准', uses: '我：' + EV_A, side: 'B', why: 'x' })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: fake({ triage: T1, seam, cf: CF_GONE }).complete })
  const x = edges(T.db)[0]
  ok('14B 带前缀 / 连抄几行的证据：拆段后核验通过，存干净的那一句，不存整坨', x.status === 'confirmed' && x.evidence === EV_B && !x.evidence.includes('主人：'), x)
  T.close()
}
{
  const T = makeDb('u5'); const { B } = seed(T)
  const f = fake({ triage: T1, seam: JSON.stringify({ relation: 'related', confidence: 0.8, evidence: EV_B, shared: '放宽规则', side: 'B', why: '同话题' }), cf: CF_GONE })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('related 有证据（B 开头点出共同话题的一句）→ weak，不需要 uses', edges(T.db)[0].status === 'weak' && edges(T.db)[0].kind === 'related')
  T.close()
  const T2 = makeDb('u6'); const { B: B2 } = seed(T2)
  await judgeEvent(T2.db, AID, B2, { ...OPT, complete: fake({ triage: T1, seam: JSON.stringify({ relation: 'related', confidence: 0.9, evidence: '', side: 'B', why: '同话题' }), cf: CF_GONE }).complete })
  ok('related 没写证据 → rejected（14B 对 15 对金标 none 有 11 对敢答 related，证据是唯一的刹车）', edges(T2.db)[0].status === 'rejected' && JSON.parse(edges(T2.db)[0].reason).demotedFrom === 'related', edges(T2.db)[0])
  T2.close()
}

// ---- 3g2 同会话前一件一定判；triage 又挑它也只判一次 ----
{
  const T = makeDb('pred'); const { B } = seed(T)
  addEvent(T.db, { id: 'Far', day: '2026-12-01', start: '09:00', end: '09:10', session: 'other', title: '很远的另一件', cues: ['落差切分'], frags: [['user', '另一场对话里的话'], ['assistant', '好的']] })
  T.db.prepare("UPDATE events_v2 SET cues='[\"落差切分\"]' WHERE id='B'").run()
  B.cues = '["落差切分"]'
  // triage 只挑「很远的另一件」（编号视范围而定，用函数在拿到文本后再决定）
  let numOfFar = 0
  const complete = async ({ system, text }) => {
    if (system.startsWith('你是事件归线员')) {
      const m = text.match(/#(\d+)「很远的另一件」/)
      numOfFar = m ? Number(m[1]) : 0
      return JSON.stringify({ picks: numOfFar ? [{ n: numOfFar, rel: 'related' }] : [], new_line: false })
    }
    if (system.startsWith('你是事件关系判断员')) return '{"relation":"none","why":"x"}'
    return ''
  }
  let seams = 0
  const counting = async (a) => { if (a.system.startsWith('你是事件关系判断员')) seams++; return complete(a) }
  const r = await judgeEvent(T.db, AID, B, { ...OPT, complete: counting })
  ok('同会话前一件 A 没被 triage 挑中也过接缝判：2 对（A + triage 挑的 Far）→ 2 次接缝', numOfFar > 0 && seams === 2 && r.pairs === 2 && edges(T.db).length === 2, { r, seams })
  T.close()
  const T2 = makeDb('pred2'); const { B: B2 } = seed(T2)
  let seams2 = 0
  const c2 = async ({ system }) => {
    if (system.startsWith('你是事件归线员')) return T1
    if (system.startsWith('你是事件关系判断员')) { seams2++; return '{"relation":"none","why":"x"}' }
    return ''
  }
  const r2 = await judgeEvent(T2.db, AID, B2, { ...OPT, complete: c2 })
  ok('triage 也挑了同会话前一件：只判一次（去重），不重复调用', seams2 === 1 && r2.pairs === 1, { r2, seams2 })
  T2.close()
}

// ---- 3g3 中途崩 / 部分写 / 无碎片 ----
{
  // 两个目标：第 1 个写成功，第 2 个接缝判乱码 → B 不记 done、第 1 行留着；下一轮好了只补第 2 个，第 1 个不重复
  const T = makeDb('part'); const { B } = seed(T)
  addEvent(T.db, { id: 'Far', day: '2026-12-01', start: '09:00', end: '09:10', session: 'other', title: '很远的另一件', cues: ['落差切分'], frags: [['user', '另一场对话里的话说了不少'], ['assistant', '放宽规则也提过一次呢']] })
  T.db.prepare("UPDATE events_v2 SET cues='[\"落差切分\"]' WHERE id='B'").run()
  const Bn = loadEvent(T.db, AID, 'B')
  const pickFar = async ({ system, text }) => {
    if (system.startsWith('你是事件归线员')) { const m = text.match(/#(\d+)「很远的另一件」/); return JSON.stringify({ picks: m ? [{ n: Number(m[1]), rel: 'related' }] : [], new_line: false }) }
    return ''
  }
  let n = 0
  const flaky = async (a) => {
    if (a.system.startsWith('你是事件关系判断员')) { n++; return n === 1 ? SEAM_CAUSE : '乱码' }
    return pickFar(a)
  }
  const r1 = await judgeEvent(T.db, AID, Bn, { ...OPT, complete: flaky })
  ok('部分写：第 1 对写成功、第 2 对接缝判乱码 → failed=seam，B 不记 done，第 1 行留着', r1.failed === 'seam' && !isDone(T.db, 'B') && edges(T.db).length === 1 && edges(T.db)[0].from_id === 'A', r1)
  const good = async (a) => (a.system.startsWith('你是事件关系判断员') ? '{"relation":"none","why":"x"}' : pickFar(a))
  const r2 = await judgeEvent(T.db, AID, Bn, { ...OPT, complete: good })
  ok('下一轮：只补没判过的那一对，已判的不重复，B 记 done', isDone(T.db, 'B') && edges(T.db).length === 2 && edges(T.db).filter((e) => e.from_id === 'A').length === 1, { r2, n: edges(T.db).length })
  T.close()
}
{
  // 没有任何碎片的件（event_members 空）：不炸，因果族只能 candidate
  const T = makeDb('nofrag'); const { B } = seed(T)
  T.db.prepare("DELETE FROM event_members WHERE event_id='B'").run()
  const r = await judgeEvent(T.db, AID, B, { ...OPT, complete: fake({ triage: T1, seam: SEAM_CAUSE, cf: CF_GONE }).complete })
  ok('B 没有碎片：不炸；记失败 no-fragments（不写行、不记 done）', r.failed === 'no-fragments' && edges(T.db).length === 0 && !isDone(T.db, 'B'), { r, e: edges(T.db) })
  T.close()
}

// ---- 3h shared（共同对象）：related 的刹车 ----
for (const [name, shared] of [['没写 shared', undefined], ['shared 是泛词', '问题'], ['shared 只在 A 里、B 里没有', '新规则已经实施'], ['shared 太短（1 字）', '块'], ['shared 是编的', '完全不存在的东西名字']]) {
  const T = makeDb('sh'); const { B } = seed(T)
  const seam = JSON.stringify({ relation: 'related', confidence: 0.9, evidence: EV_B, ...(shared === undefined ? {} : { shared }), side: 'B', why: '同话题' })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: fake({ triage: T1, seam, cf: CF_GONE }).complete })
  const x = edges(T.db)[0]
  ok('related 要共同对象：' + name + ' → rejected（换了话题不许连成 related）', x && x.status === 'rejected' && JSON.parse(x.reason).shared === 'miss', x)
  T.close()
}
{
  const T = makeDb('sh2'); const { B } = seed(T)
  const seam = JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 3, confidence: 0.9, evidence: EV_B, uses: '这句话在 A 里根本找不到的一整句', shared: '放宽规则', side: 'B', why: 'x' })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: fake({ triage: T1, seam, cf: CF_GONE }).complete })
  const x = edges(T.db)[0], rs = JSON.parse(x.reason)
  ok('因果族说不出 uses、但共同对象站得住 → 按它自己的判词改成 related（weak），原关系进 also，note 标出来', x.kind === 'related' && x.status === 'weak' && rs.also.includes('cause') && rs.note === 'uses-miss->related' && rs.shared === '放宽规则', { x, rs })
  T.close()
}
{
  const T = makeDb('sh3'); const { B } = seed(T)
  const seam = JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 3, confidence: 0.9, evidence: EV_B, uses: '这句话在 A 里根本找不到的一整句', shared: '问题', side: 'B', why: 'x' })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: fake({ triage: T1, seam, cf: CF_GONE }).complete })
  const x = edges(T.db)[0]
  ok('因果族 uses 没核上、共同对象也站不住 → 只留 candidate（不读）', x.kind === 'cause' && x.status === 'candidate', x)
  T.close()
}

// 置信度 0 / 没填 = 没给（14B 常这样，答对的因果里也有），不拦
{
  const T = makeDb('c0'); const { B } = seed(T)
  const seam = JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 2, evidence: EV_B, uses: EV_A, shared: '放宽规则', side: 'B', why: 'x' })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: fake({ triage: T1, seam, cf: CF_GONE }).complete })
  ok('置信度没填（解析成 0）：不拦，证据 + uses 都核上了就 confirmed', edges(T.db)[0].status === 'confirmed', edges(T.db)[0])
  T.close()
}

// ---- 4 方向 ----
for (const [name, seam, want] of [
  ['revise B_to_A：from=B（被改写的是上游）', { relation: 'revise', arrow: 'B_to_A', tier: 2, confidence: 0.8 }, { from: 'B', to: 'A', direction: 'forward' }],
  ['cause unknown：降 related（both，读得到，不占因果入度）', { relation: 'enable', arrow: 'unknown', tier: 2, confidence: 0.8 }, { from: 'A', to: 'B', direction: 'both' }],
  ['subevent B_to_A：B 是小件 → from=B', { relation: 'subevent', arrow: 'B_to_A', tier: 1, confidence: 0.9 }, { from: 'B', to: 'A', direction: 'forward' }],
  ['same：from=较早，both', { relation: 'same', arrow: 'B_to_A', tier: 1, confidence: 0.9 }, { from: 'A', to: 'B', direction: 'both' }],
]) {
  const T = makeDb('dir'); const { B } = seed(T)
  const f = fake({ triage: T1, seam: JSON.stringify({ ...seam, evidence: EV_B, uses: EV_A, shared: '放宽规则', side: 'B', why: 'x' }), cf: CF_GONE })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  const x = edges(T.db)[0] || {}
  ok('方向：' + name, x.from_id === want.from && x.to_id === want.to && x.direction === want.direction, x)
  T.close()
}
{
  const T = makeDb('conf'); const { B } = seed(T)
  const f = fake({ triage: T1, seam: JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 2, confidence: 0.3, evidence: EV_B, uses: EV_A, shared: '放宽规则', side: 'B', why: 'x' }), cf: CF_GONE })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('模型明说没把握（置信 0 < c < 0.5）：因果族只给 candidate', edges(T.db)[0].status === 'candidate')
  T.close()
}

// ---- 5 失败 ≠ none ----
{
  const T = makeDb('f1'); const { B } = seed(T)
  const dead = fake({ triage: 'throw', seam: 'throw', cf: 'throw' })
  const r1 = await judgeEvent(T.db, AID, B, { ...OPT, complete: dead.complete })
  ok('失败·triage 抛错：failed=triage，attempts=1，0 行，不记 done', r1.failed === 'triage' && r1.attempts === 1 && edges(T.db).length === 0 && !isDone(T.db, 'B'), r1)
  const ok1 = fake({ triage: T1, seam: SEAM_CAUSE, cf: CF_GONE })
  const r2 = await judgeEvent(T.db, AID, B, { ...OPT, complete: ok1.complete })
  ok('B7b：模型恢复后同一件能补判（之前没留下假 none）', r2.wrote.length === 1 && isDone(T.db, 'B') && edges(T.db).filter((e) => e.status === 'rejected').length === 0, r2)
  T.close()
}
{
  const T = makeDb('f2'); const { B } = seed(T)
  const f = fake({ triage: T1, seam: ['乱码', '乱码', '乱码', '乱码'], cf: CF_GONE })
  const r = await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('失败·接缝判乱码：failed=seam，不写 rejected，不记 done', r.failed === 'seam' && edges(T.db).length === 0 && !isDone(T.db, 'B'), r)
  await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  const r3 = await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  ok(`失败·连续 ${FAIL_MAX} 次后停（failed-out），不再调模型`, failCount(T.db, 'B') === FAIL_MAX && r3.attempts === FAIL_MAX, r3)
  const calls0 = f.calls.triage + f.calls.seam
  const r4 = await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('failed-out：skipped，0 调用', r4.skipped === 'failed-out' && f.calls.triage + f.calls.seam === calls0, r4)
  T.close()
}
{
  const T = makeDb('f3'); const { B } = seed(T)
  const f = fake({ triage: '{"picks":[],"new_line":true}', seam: '{"relation":"none","why":"换题"}', cf: 'x' })
  const r = await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('triage 明确「新起一条线」：同会话前一件仍然一定过接缝判（2 次调用），判 none → 记 rejected、算新线、记 done', r.newLine && r.calls === 2 && r.picks === 0 && r.pairs === 1 && isDone(T.db, 'B') && edges(T.db).length === 1 && edges(T.db)[0].status === 'rejected' && failCount(T.db, 'B') === 0, r)
  const g = fake({ triage: '{"picks":[{"n":99,"rel":"causal"},{"n":0}],"new_line":false}', seam: '{"relation":"none"}', cf: 'x' })
  const T2 = makeDb('f3b'); const { B: B2 } = seed(T2)
  const r2 = await judgeEvent(T2.db, AID, B2, { ...OPT, complete: g.complete })
  ok('triage 全是越界编号：记失败（不写行、不记 done）', r2.failed === 'triage' && edges(T2.db).length === 0 && !isDone(T2.db, 'B'), r2)
  T.close(); T2.close()
}

// ---- 6 无序对判重 / 换版重判 ----
{
  const T = makeDb('d1'); const { B } = seed(T)
  addEdge(T.db, { from: 'B', to: 'A', kind: 'related', direction: 'both', status: 'weak', pull: 0.2, judge: judgeTag() })
  const f = fake({ triage: T1, seam: SEAM_CAUSE, cf: CF_GONE })
  const r = await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('无序对：反方向已有同版本边 → 不再判这一对（0 次接缝调用），不重复写', f.calls.seam === 0 && edges(T.db).length === 1 && r.wrote.length === 0, { r, n: edges(T.db).length })
  T.close()
}
{
  const T = makeDb('d2'); const { B } = seed(T)
  addEdge(T.db, { id: 'old1', from: 'A', to: 'B', kind: 'related', direction: 'both', status: 'weak', pull: 0.2, judge: 'local:qwen2.5-14b@r0' })
  const f = fake({ triage: T1, seam: SEAM_CAUSE, cf: CF_GONE })
  await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  const all = edges(T.db)
  const old = all.find((e) => e.id === 'old1'); const fresh = all.find((e) => e.id !== 'old1')
  ok('换版重判：旧版边封口（valid_to + sealed=rejudged），新版边活着', old.valid_to && JSON.parse(old.reason).sealed === 'rejudged' && fresh && fresh.valid_to === null && fresh.kind === 'cause', { old, fresh })
  ok('换版重判：同一对活边始终只有一行', pairRows(T.db, AID, 'A', 'B', { onlyLive: true }).length === 1)
  T.close()
}

// ---- 7 度上限（两端都数） ----
{
  const T = makeDb('cap')
  seed(T)
  for (let i = 1; i <= CAPS.strong; i++) { addEvent(T.db, { id: 'X' + i, day: '2026-12-01', start: '0' + i + ':00', end: '0' + i + ':10', session: 'x' + i }); addEdge(T.db, { from: 'A', to: 'X' + i, kind: 'cause' }) }
  const B = loadEvent(T.db, AID, 'B')
  const f = fake({ triage: T1, seam: SEAM_CAUSE, cf: CF_GONE })
  const r = await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete })
  const x = edges(T.db).find((e) => e.to_id === 'B')
  ok(`度上限：A 已有 ${CAPS.strong} 条强边 → 新边降成 candidate（A 一端超了也算）`, x && x.status === 'candidate' && JSON.parse(x.reason).capped === true && r.wrote[0].capped === true, x)
  T.close()
}
{
  const T = makeDb('cap2')
  seed(T)
  for (let i = 1; i <= CAPS.causalIn; i++) { addEvent(T.db, { id: 'Y' + i, day: '2026-12-01', start: '0' + i + ':00', end: '0' + i + ':10', session: 'y' + i }); addEdge(T.db, { from: 'Y' + i, to: 'B', kind: 'cause' }) }
  const f = fake({ triage: T1, seam: SEAM_CAUSE, cf: CF_GONE })
  await judgeEvent(T.db, AID, loadEvent(T.db, AID, 'B'), { ...OPT, complete: f.complete })
  const x = edges(T.db).find((e) => e.from_id === 'A' && e.to_id === 'B')
  ok(`度上限：B 已有 ${CAPS.causalIn} 条因（入边）→ 第 ${CAPS.causalIn + 1} 条降成 candidate`, x && x.status === 'candidate', x)
  T.close()
}
{
  const T = makeDb('cap3')
  seed(T)
  for (let i = 1; i <= 3; i++) { addEvent(T.db, { id: 'Z' + i, day: '2026-12-01', start: '0' + i + ':00', end: '0' + i + ':10', session: 'z' + i }); addEdge(T.db, { from: 'A', to: 'Z' + i, kind: 'related', direction: 'both', status: 'weak', pull: 0.2 }) }
  const f = fake({ triage: T1, seam: JSON.stringify({ relation: 'related', confidence: 0.8, evidence: EV_B, shared: '放宽规则', side: 'B', why: 'x' }), cf: CF_GONE })
  await judgeEvent(T.db, AID, loadEvent(T.db, AID, 'B'), { ...OPT, complete: f.complete })
  ok('度上限：A 已有 3 条 related → 第 4 条 candidate', edges(T.db).find((e) => e.to_id === 'B').status === 'candidate')
  T.close()
}

// ---- 8 范围随先写的边长出来（同一天按先后判） ----
{
  const T = makeDb('grow')
  const d = T.db
  const frag = (t) => [['user', t], ['assistant', '好的，' + t]]; const G = (s) => s + '，围绕切分规则'
  addEvent(d, { id: 'G1', day: '2026-12-02', start: '01:00', end: '01:10', session: 'g', title: '第一件', frags: frag(G('开头先做第一件事情的设计')) })
  addEvent(d, { id: 'G2', day: '2026-12-02', start: '02:00', end: '02:10', session: 'g', title: '第二件', frags: frag(G('接着做第二件事情的实现')) })
  addEvent(d, { id: 'G3', day: '2026-12-02', start: '03:00', end: '03:10', session: 'g', title: '第三件', frags: frag(G('再做第三件事情的验收')) })
  const f = fake({
    triage: T1,
    seam: () => JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 2, confidence: 0.9, evidence: G('接着做第二件事情的实现'), side: 'B', why: 'x' }),
    cf: CF_GONE,
  })
  // G2 的证据在 G2 里；G3 的证据换成 G3 的
  let n = 0
  const complete = async (a) => {
    if (a.system.startsWith('你是事件关系判断员')) { n++; return JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 2, confidence: 0.9, evidence: n === 1 ? G('接着做第二件事情的实现') : G('再做第三件事情的验收'), uses: n === 1 ? G('开头先做第一件事情的设计') : G('接着做第二件事情的实现'), shared: '切分规则', side: 'B', why: 'x' }) }
    return f.complete(a)
  }
  const sum = await judgeDay(d, AID, '2026-12-02', { ...OPT, complete })
  ok('一天：3 件 → G1 无范围，G2、G3 各判 1 对，写 2 条 confirmed', sum.judged === 3 && sum.wrote === 2 && sum.byStatus.confirmed === 2, sum)
  const lastTriage = f.calls.texts[f.calls.texts.length - 1]
  ok('范围长出来：判 G3 时，G1→G2 已是一条线（triage 文本里 #1 第二件 ← #2 第一件）', /线1：#1「第二件」.*← #2「第一件」/.test(lastTriage), lastTriage)
  const again = await judgeDay(d, AID, '2026-12-02', { ...OPT, complete })
  ok('B7 重跑同一天：0 次模型调用、0 新行', again.calls === 0 && again.skipped === 3 && edges(d).length === 2, again)
  T.close()
}

// ---- 9 judgeDay：让路 / daysToJudge ----
{
  const T = makeDb('stop'); seed(T)
  const f = fake({ triage: T1, seam: SEAM_CAUSE, cf: CF_GONE })
  const sum = await judgeDay(T.db, AID, '2026-12-05', { ...OPT, complete: f.complete, canContinue: () => false })
  ok('让路：canContinue=false → stopped，什么都没判', sum.stopped && sum.judged === 0 && f.calls.triage === 0 && edges(T.db).length === 0, sum)
  T.close()
}
{
  const T = makeDb('days')
  const d = T.db
  for (const [id, day] of [['d1', '2026-12-01'], ['d2', '2026-12-02'], ['d3', '2026-12-03'], ['d4', '2026-12-04']]) addEvent(d, { id, day, session: 'q' + id })
  const setF = (day) => d.prepare('INSERT INTO flags(key,value) VALUES(?,?)').run('events.cut.v2.' + day + '.doneAt', 'x')
  setF('2026-12-02'); setF('2026-12-03'); setF('2026-12-04')
  ok('该判哪几天：要早于今天、按时间从早到晚（旧天没 doneAt 也放行）', JSON.stringify(daysToJudge(d, AID, { today: '2026-12-04' })) === '["2026-12-01","2026-12-02","2026-12-03"]', daysToJudge(d, AID, { today: '2026-12-04' }))
  ok('该判哪几天：没 doneAt 的旧天（回填天）也放行', daysToJudge(d, AID, { today: '2026-12-09' }).includes('2026-12-01'))
  d.prepare('INSERT INTO flags(key,value) VALUES(?,?)').run(`event.causal.link.${RUBRIC}.done.d2`, '{}')
  ok('该判哪几天：整天都判完的天不再出现', !daysToJudge(d, AID, { today: '2026-12-09' }).includes('2026-12-02'))
  d.prepare('INSERT INTO flags(key,value) VALUES(?,?)').run(`event.causal.link.${RUBRIC}.fail.d3`, String(FAIL_MAX))
  ok('该判哪几天：失败用尽的件不再让这天一直待判', !daysToJudge(d, AID, { today: '2026-12-09' }).includes('2026-12-03'))
  ok('该判哪几天：limit 生效', daysToJudge(d, AID, { today: '2026-12-09', limit: 1 }).length <= 1)
  T.close()
}

// ---- 10 悬空扫除 ----
{
  const T = makeDb('sweep'); seed(T)
  addEvent(T.db, { id: 'C', day: '2026-12-05', start: '16:00', end: '16:10', session: 's' })
  addEdge(T.db, { id: 'live1', from: 'A', to: 'B', kind: 'cause' })
  addEdge(T.db, { id: 'dang1', from: 'B', to: 'C', kind: 'cause' })
  T.db.prepare("DELETE FROM events_v2 WHERE id='C'").run()
  const n = sweepDangling(T.db, AID, { nowIso: '2026-12-07T11:00:00.000Z' })
  const d1 = T.db.prepare("SELECT * FROM event_edges WHERE id='dang1'").get(), l1 = T.db.prepare("SELECT * FROM event_edges WHERE id='live1'").get()
  ok('悬空扫除：端点没了的边封口 sealed=dangling，活边不动', n === 1 && d1.valid_to && JSON.parse(d1.reason).sealed === 'dangling' && l1.valid_to === null, { n, d1, l1 })
  ok('悬空扫除：再扫一次不重复封', sweepDangling(T.db, AID) === 0)
  T.close()
}

// ---- 11 队列块 ----
ok('队列块：causal: 标签归夜间整理块（块 3）', ['causal:triage', 'causal:seam', 'causal:cf', 'causal:intra'].every((l) => blockOf(l) === BLOCK.night), ['causal:triage'].map((l) => blockOf(l)))

// ---- shadow：只记账不写边 ----
{
  const T = makeDb('p_shadow')
  const { B } = seed(T)
  const f = fake({ triage: T1, seam: SEAM_CAUSE, cf: 'x' })
  const r = await judgeEvent(T.db, AID, B, { ...OPT, complete: f.complete, shadow: true, revise: true, vote: 3 })
  ok('影子：走完整判、但一条边都不写', r.calls >= 2 && edges(T.db).length === 0, r)
  ok('影子：不碰正式 done，改记 shadowdone（同一天不会重复影子判）', isDone(T.db, 'B') === false && r.shadowed === 1 && T.db.prepare("SELECT COUNT(*) n FROM flags WHERE key LIKE '%.shadowdone.%'").get().n === 1)
  ok('影子：clearShadowDone 清掉 shadowdone，正式 done 不受影响', clearShadowDone(T.db) === 1 && T.db.prepare("SELECT COUNT(*) n FROM flags WHERE key LIKE '%.shadowdone.%'").get().n === 0 && isDone(T.db, 'B') === false)
  T.close()
}

done()
