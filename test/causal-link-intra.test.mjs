/**
 * 因果库·写 · S3 件内（level −1，碎片 ↔ 碎片，只找事内转折）（2026-12-07）
 * 验：分窗 / 解析（失败≠没有转折）/ 核验 / 上限 / 去重 / 幂等 / 小件不跑 / 机器消息不编号 / 悬空扫除。
 */
import {
  INTRA, intraEligible, intraWindows, parseIntra, judgeIntra, judgeIntraDay, intraEdgesOf, sweepDangling, loadEvent, judgeTag, FAIL_MAX, intraFails, isIntraDone, pullOf,
} from '../src/modules/event_causal_link.js'
import { makeDb, addEvent, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const OPT = { judge: judgeTag(), nowIso: '2026-12-07T10:00:00.000Z' }
const PAIRS = [
  ['user', '先按块数放宽二十五个百分点来做吧'],
  ['assistant', '好的，改成单边放宽块数，跑一遍给你看。'],
  ['user', '不是块数的区间是差值的区间吧'],
  ['assistant', '你说得对，我把放宽的对象弄错了，该放宽的是落差。'],
  ['user', '嗯，那就这样定下来'],
  ['assistant', '已经改完，三天结果都对得上。'],
]
const mkEvent = (T, id, frags = PAIRS) => { addEvent(T.db, { id, day: '2026-12-05', start: '14:00', end: '15:00', frags }); return loadEvent(T.db, AID, id) }
/** responses：每次调用一个回答（字符串 / 'throw' / 转折数组），用完重复最后一个。 */
const fakeIntra = (responses) => {
  const list = Array.isArray(responses) ? responses : [responses]
  const st = { calls: 0, texts: [] }
  const complete = async ({ system, text }) => {
    st.texts.push(text)
    const v = list[Math.min(st.calls, list.length - 1)]
    st.calls++
    if (v === 'throw') throw new Error('boom')
    return typeof v === 'string' ? v : JSON.stringify({ turns: v })
  }
  return { complete, st }
}
const rows = (db) => db.prepare('SELECT * FROM event_edges WHERE level=-1 ORDER BY id').all()

// ---- 纯函数 ----
ok('是否要跑：≥6 条碎片且主人 ≥3 条', intraEligible(PAIRS.map(([role, text]) => ({ role, text }))) && !intraEligible(PAIRS.slice(0, 4).map(([role, text]) => ({ role, text }))) && !intraEligible(Array.from({ length: 8 }, () => ({ role: 'assistant', text: 'x' }))))
ok('分窗：≤60 一窗', JSON.stringify(intraWindows(60)) === '[{"lo":0,"hi":59}]' && intraWindows(1).length === 1)
{
  const w = intraWindows(130)
  ok('分窗：130 条 → 3 窗，窗长 60、重叠 10，覆盖到最后一条', w.length === 3 && w[0].hi === 59 && w[1].lo === 50 && w[1].hi === 109 && w[2].lo === 100 && w[2].hi === 129, w)
  ok('分窗：每一条至少落在一个窗里', Array.from({ length: 130 }, (_, i) => w.some((x) => i >= x.lo && i <= x.hi)).every(Boolean))
  ok('分窗：刚好 110 条 → 2 窗（最后一窗不空转）', intraWindows(110).length === 2, intraWindows(110))
}
{
  const win = { lo: 0, hi: 5 }
  ok('解析：垃圾 / 缺 turns → null（失败）', parseIntra('x', win) === null && parseIntra('{"a":1}', win) === null && parseIntra('', win) === null)
  ok('解析：turns:[] → 明确没有转折（不是失败）', JSON.stringify(parseIntra('{"turns":[]}', win)) === '{"turns":[]}')
  const p = parseIntra(JSON.stringify({ turns: [
    { from: 3, to: 5, kind: 'revise', tier: 2, confidence: 0.9, evidence: 'e', why: 'w' },
    { from: 9, to: 2, kind: 'revise' }, { from: 2, to: 2, kind: 'cause' }, { from: 1, to: 2, kind: 'continue' }, { from: 1.5, to: 2, kind: 'cause' }, { from: 0, to: 2, kind: 'cause' },
  ] }), win)
  ok('解析：序号越界 / from=to / 非因果词 / 非整数 / 0 号，静默丢掉；合法的转 0 起', p.turns.length === 1 && p.turns[0].from === 2 && p.turns[0].to === 4 && p.turns[0].kind === 'revise', p)
  const q = parseIntra(JSON.stringify({ turns: [{ from: 2, to: 1, kind: 'cause', tier: 9, confidence: 'x' }] }), win)
  ok('解析：from 比 to 晚是允许的（补记原因）；档位 / 置信度乱写 → 档 1 / 0', q.turns[0].from === 1 && q.turns[0].to === 0 && q.turns[0].tier === 1 && q.turns[0].confidence === 0, q)
}

// ---- 管线 ----
{
  const T = makeDb('i1'); const B = mkEvent(T, 'E')
  const f = fakeIntra([[{ from: 2, to: 3, kind: 'revise', tier: 2, confidence: 0.85, evidence: '不是块数的区间是差值的区间吧', why: '主人纠正放宽对象' }]])
  const r = await judgeIntra(T.db, AID, B, { ...OPT, complete: f.complete })
  const e = rows(T.db)
  ok('件内 happy：1 窗 1 次调用，写 1 行', r.calls === 1 && r.windows === 1 && e.length === 1, r)
  const x = e[0] || {}
  ok('件内 happy：level −1，from/to 是碎片 id（2 号 → 3 号），revise / forward / pull 0.7 / confirmed', x.level === -1 && x.from_id === 'raw_E_1' && x.to_id === 'raw_E_2' && x.kind === 'revise' && x.direction === 'forward' && x.pull === pullOf('revise', 2) && x.status === 'confirmed', x)
  const rs = JSON.parse(x.reason || '{}')
  ok('件内 happy：reason 记 event / frag（证据所在碎片）/ tier', rs.event === 'E' && rs.frag === 'raw_E_2' && rs.tier === 2 && rs.verify === 'ok', rs)
  ok('件内 happy：记 done 账；valid_from = 件的 end_at', isIntraDone(T.db, 'E') && x.valid_from === B.end_at)
  const again = await judgeIntra(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('件内幂等：再判 → skipped done，0 调用，行数不变', again.skipped === 'done' && again.calls === 0 && rows(T.db).length === 1)
  const mine = intraEdgesOf(T.db, AID, 'E')
  ok('件内读口：intraEdgesOf 取回这一条', mine.length === 1 && mine[0].id === x.id)
  T.close()
}
{
  const T = makeDb('i2'); const B = mkEvent(T, 'E')
  const r = await judgeIntra(T.db, AID, B, { ...OPT, complete: fakeIntra([[]]).complete })
  ok('件内：答「没有转折」→ 0 行，记 done（多数件应该是这样）', r.wrote.length === 0 && isIntraDone(T.db, 'E') && rows(T.db).length === 0, r)
  T.close()
}
{
  const T = makeDb('i3'); const B = mkEvent(T, 'E')
  const bad = fakeIntra(['抱歉我不会'])
  const r = await judgeIntra(T.db, AID, B, { ...OPT, complete: bad.complete })
  ok('件内失败：乱码 → failed，记 fail，不记 done，0 行', r.failed === 'intra' && r.attempts === 1 && !isIntraDone(T.db, 'E') && rows(T.db).length === 0, r)
  const thr = fakeIntra('throw')
  await judgeIntra(T.db, AID, B, { ...OPT, complete: thr.complete })
  await judgeIntra(T.db, AID, B, { ...OPT, complete: thr.complete })
  ok(`件内失败：${FAIL_MAX} 次后停（failed-out）`, intraFails(T.db, 'E') === FAIL_MAX)
  const r4 = await judgeIntra(T.db, AID, B, { ...OPT, complete: thr.complete })
  ok('件内 failed-out：skipped，不再调模型', r4.skipped === 'failed-out' && r4.calls === 0, r4)
  T.close()
}
{
  const T = makeDb('i4'); const B = mkEvent(T, 'E')
  const f = fakeIntra([[{ from: 2, to: 3, kind: 'revise', tier: 2, confidence: 0.9, evidence: '原文里没有的一段话十个字以上', why: '编的' }]])
  await judgeIntra(T.db, AID, B, { ...OPT, complete: f.complete })
  const x = rows(T.db)[0]
  ok('件内编造证据：candidate（不读），reason.verify=miss', x && x.status === 'candidate' && JSON.parse(x.reason).verify === 'miss' && intraEdgesOf(T.db, AID, 'E').length === 0, x)
  T.close()
}
{
  const T = makeDb('i5'); const B = mkEvent(T, 'E')
  const f = fakeIntra([[{ from: 2, to: 3, kind: 'revise', tier: 2, confidence: 0.4, evidence: '不是块数的区间是差值的区间吧', why: 'x' }]])
  await judgeIntra(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('件内模型明说没把握（0.4）：candidate', rows(T.db)[0].status === 'candidate')
  T.close()
}
{
  const T = makeDb('i5b'); const B = mkEvent(T, 'E')
  const f = fakeIntra([[{ from: 2, to: 3, kind: 'revise', tier: 2, evidence: '不是块数的区间是差值的区间吧', why: 'x' }]])
  await judgeIntra(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('件内置信度没填（解析成 0）：不拦，证据核上了就 confirmed', rows(T.db)[0].status === 'confirmed', rows(T.db)[0])
  T.close()
}
{
  // 上限 4、同一对去重（正反各给一次只算一对）
  const T = makeDb('i6'); const many = Array.from({ length: 12 }, (_, i) => [i % 2 === 0 ? 'user' : 'assistant', `第 ${i + 1} 句话里有一段足够长的原文内容`])
  const B = mkEvent(T, 'E', many)
  const turns = []
  for (let i = 1; i <= 6; i++) turns.push({ from: i, to: i + 1, kind: 'cause', tier: 2, confidence: 0.9, evidence: `第 ${i} 句话里有一段足够长的原文内容`, why: 'x' })
  turns.push({ from: 2, to: 1, kind: 'cause', tier: 2, confidence: 0.9, evidence: '第 1 句话里有一段足够长的原文内容', why: '反过来的同一对' })
  await judgeIntra(T.db, AID, B, { ...OPT, complete: fakeIntra([turns]).complete })
  ok(`件内上限：最多 ${INTRA.maxPairs} 对`, rows(T.db).length === INTRA.maxPairs, rows(T.db).length)
  ok('件内：同一对碎片（不分方向）不重复', new Set(rows(T.db).map((r) => [r.from_id, r.to_id].sort().join('|'))).size === rows(T.db).length)
  T.close()
}
{
  const T = makeDb('i7')
  const small = mkEvent(T, 'S', PAIRS.slice(0, 4))
  const f = fakeIntra([[]])
  const r = await judgeIntra(T.db, AID, small, { ...OPT, complete: f.complete })
  ok('小件：不跑（skipped small），0 调用', r.skipped === 'small' && f.st.calls === 0, r)
  T.close()
}
{
  // 机器消息不编号、不进窗
  const T = makeDb('i8')
  const withMachine = [...PAIRS.slice(0, 2), ['user', '<system-reminder>调度提醒…</system-reminder>', 'machine'], ...PAIRS.slice(2)]
  const B = mkEvent(T, 'E', withMachine)
  const f = fakeIntra([[]])
  await judgeIntra(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('机器消息（form=machine）不进件内文本，编号连续到 6', !f.st.texts[0].includes('调度提醒') && f.st.texts[0].includes('[6]') && !f.st.texts[0].includes('[7]'), f.st.texts[0])
  T.close()
}
{
  // 分窗：130 条 3 窗 3 次调用；跨窗重叠的同一对只写一次
  const T = makeDb('i9')
  const big = Array.from({ length: 130 }, (_, i) => [i % 2 === 0 ? 'user' : 'assistant', `第 ${i + 1} 条的原话内容足够长够核验`])
  const B = mkEvent(T, 'E', big)
  const same = { from: 55, to: 56, kind: 'cause', tier: 2, confidence: 0.9, evidence: '第 55 条的原话内容足够长够核验', why: '重叠区里的同一对' }
  const f = fakeIntra([[same], [same], []])
  const r = await judgeIntra(T.db, AID, B, { ...OPT, complete: f.complete })
  ok('分窗：130 条 → 3 次调用', r.calls === 3 && r.windows === 3, r)
  ok('分窗：窗间重叠区里重复给出的同一对只写 1 行', rows(T.db).length === 1, rows(T.db).length)
  ok('分窗：第二窗的文本从第 51 条起（重叠 10 条）', f.st.texts[1].startsWith('[51]'), f.st.texts[1].slice(0, 30))
  T.close()
}
{
  // 悬空扫除（level −1）
  const T = makeDb('i10'); const B = mkEvent(T, 'E')
  await judgeIntra(T.db, AID, B, { ...OPT, complete: fakeIntra([[{ from: 2, to: 3, kind: 'revise', tier: 2, confidence: 0.9, evidence: '不是块数的区间是差值的区间吧', why: 'x' }]]).complete })
  ok('悬空扫除：件还在时不动件内边', sweepDangling(T.db, AID) === 0)
  T.db.prepare("DELETE FROM event_members WHERE event_id='E'").run()
  T.db.prepare("DELETE FROM events_v2 WHERE id='E'").run()
  ok('悬空扫除：重切后两个碎片不再同属一件 → 件内边封口', sweepDangling(T.db, AID, { nowIso: '2026-12-07T12:00:00.000Z' }) === 1 && JSON.parse(rows(T.db)[0].reason).sealed === 'dangling' && rows(T.db)[0].valid_to)
  T.close()
}
{
  // 换 rubric 但新证据核不上：不能先封掉旧的 confirmed
  const T = makeDb('i11'); const B = mkEvent(T, 'E')
  const fr = T.db.prepare('SELECT id FROM fragments WHERE agent_id=? ORDER BY seq').all(AID)
  T.db.prepare(`INSERT INTO event_edges(id,agent_id,from_id,to_id,kind,direction,pull,level,confidence,evidence,reason,status,judge,valid_from,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'ee_old', AID, fr[1].id, fr[2].id, 'revise', 'forward', 0.7, -1, 0.9, '旧证据', '{}', 'confirmed', 'local:qwen2.5-14b@r0', B.end_at, OPT.nowIso, OPT.nowIso)
  await judgeIntra(T.db, AID, B, { ...OPT, complete: fakeIntra([[{ from: 2, to: 3, kind: 'revise', tier: 2, confidence: 0.9, evidence: '原文里没有的一段话十个字以上', why: '编的' }]]).complete })
  const live = T.db.prepare("SELECT status, valid_to FROM event_edges WHERE id='ee_old'").get()
  ok('件内换版本但新证据核不上：旧 confirmed 还在、读口还能看见', live && live.status === 'confirmed' && !live.valid_to && intraEdgesOf(T.db, AID, 'E').some((e) => e.id === 'ee_old'), live)
  T.close()
}
{
  // 按天跑时要把 cues 选进来，否则指纹对不上、每轮都重判
  const T = makeDb('i12'); mkEvent(T, 'E')
  T.db.prepare("UPDATE events_v2 SET cues=? WHERE id='E'").run('["专名门禁"]')
  const full = loadEvent(T.db, AID, 'E')
  await judgeIntra(T.db, AID, full, { ...OPT, complete: fakeIntra([[]]).complete })
  const f = fakeIntra([[]])
  const sum = await judgeIntraDay(T.db, AID, '2026-12-05', { ...OPT, complete: f.complete })
  ok('件内按天：指纹含 cues，内容没变就不再调模型', sum.skipped === 1 && f.st.calls === 0, { skipped: sum.skipped, calls: f.st.calls })
  T.close()
}

done()
