/**
 * 因果库·写 · S1 核心纯函数（2026-12-07）
 * 验：词表 / pull 档位 / 方向 / 解析（失败≠none）/ 证据核验（去空白）/ 接缝 / alive / 落差一刀 / 范围（入口+扩散+按线分组）。
 * 临时库，不联网，不碰真库。
 */
import {
  CAUSAL, KINDS, TIER_PULL, SCOPE, normKind, pullOf, parseJson, orient, verifyEvidence, verifyStrictSide, seamOf, aliveScore, cliffCut,
  buildScope, diffuse, verifyShared, longestRun, loadEvent, parseTriage, parseSeam, parseCf, triageText,
  sentenceAround, locateAnchor, sharedCandidates, parseStage1, seamText, buildRow, judgePairLink,
  sentenceCandidates, parsePick, parseSuggest, suggestLink, votePair,
} from '../src/modules/event_causal_link.js'
import { makeDb, addEvent, addEdge, checker, AID } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('core')
const { db } = T

// ---- 词表 / pull ----
ok('词表：因果六 + same_as/subevent/related/none，没有 continue', CAUSAL.length === 6 && KINDS.length === 10 && !KINDS.includes('continue'))
ok('同义：same → same_as，sub → subevent', normKind('same') === 'same_as' && normKind(' SUB ') === 'subevent')
ok('pull：cause 档 3 = 0.9，档 2 = 0.7，档 1 = 0.5', pullOf('cause', 3) === 0.9 && pullOf('enable', 2) === 0.7 && pullOf('resolve', 1) === 0.5)
ok('pull：contradict 取负', pullOf('contradict', 2) === -0.7)
ok('pull：related 0.2 / same 1 / subevent 0.6 / none 0', pullOf('related') === 0.2 && pullOf('same') === 1 && pullOf('subevent') === 0.6 && pullOf('none') === 0)
ok('pull：档位乱写按档 1', pullOf('cause', 9) === TIER_PULL[1] && pullOf('cause', 'x') === TIER_PULL[1])

// ---- 解析：失败 ≠ none ----
ok('parseJson：夹杂文字也能抠出对象', parseJson('好的：{"a":1} 完毕')?.a === 1)
ok('parseJson：对象 / 数组 / 空 / 垃圾', parseJson({ text: '{"a":2}' })?.a === 2 && parseJson('[1,2]') === null && parseJson('') === null && parseJson('not json') === null)
ok('parseSeam：垃圾 → null（失败，不是 none）', parseSeam('抱歉我不能') === null && parseSeam('') === null && parseSeam(undefined) === null)
ok('parseSeam：关系词不在词表 → null', parseSeam('{"relation":"continue"}') === null)
ok('parseSeam：明确 none → {relation:none}', parseSeam('{"relation":"none","why":"换题"}')?.relation === 'none')
{
  const s = parseSeam(JSON.stringify({ relation: 'CAUSE', arrow: 'A_to_B', tier: 3, confidence: 5, evidence: ' 这是一句整话 ', side: 'b', why: 'x', also: ['subevent', 'cause', 'none', 'bogus'] }))
  ok('parseSeam：大小写 / 置信度夹到 1 / side 大写 / also 去重去 none 去非法', s && s.relation === 'cause' && s.confidence === 1 && s.side === 'B' && s.evidence === '这是一句整话' && JSON.stringify(s.also) === '["subevent"]', s)
  const s2 = parseSeam('{"relation":"enable","tier":7,"arrow":"sideways","confidence":"abc"}')
  ok('parseSeam：档位 / arrow / 置信度乱写 → 档 1 / unknown / 0', s2 && s2.tier === 1 && s2.arrow === 'unknown' && s2.confidence === 0, s2)
}
ok('parseCf：必须有布尔 still', parseCf('{"still":true}')?.still === true && parseCf('{"still":"yes"}') === null && parseCf('x') === null)

// ---- 方向 ----
ok('orient：none → null', orient('none', 'A_to_B', 'a', 'b') === null)
ok('orient：cause A_to_B → a→b forward', JSON.stringify(orient('cause', 'A_to_B', 'a', 'b')) === '{"from":"a","to":"b","direction":"forward"}')
ok('orient：revise B_to_A → b→a forward（被改写的是上游）', JSON.stringify(orient('revise', 'B_to_A', 'a', 'b')) === '{"from":"b","to":"a","direction":"forward"}')
ok('orient：因果族 unknown → 较早→较晚 uncertain', JSON.stringify(orient('cause', 'unknown', 'a', 'b')) === '{"from":"a","to":"b","direction":"uncertain"}')
ok('orient：related / same_as / contradict 一律较早→较晚 both（不管 arrow）', ['related', 'same_as', 'contradict'].every((k) => { const o = orient(k, 'B_to_A', 'a', 'b'); return o.from === 'a' && o.to === 'b' && o.direction === 'both' }))
ok('orient：subevent B_to_A → b→a（B 是小件）', orient('subevent', 'B_to_A', 'a', 'b').from === 'b')

// ---- 证据核验 ----
const fa = [{ id: 'fa1', text: '我把窗口\n固定成 五句，门禁绿了。' }, { id: 'fa2', text: '另一段' }]
const fb = [{ id: 'fb1', text: '怎么又变多了，不是只往块数少的一侧变吗？' }]
ok('核验：空白 / 换行不同也算逐字命中', verifyEvidence('我把窗口固定成五句，门禁绿了。', fa, fb).frag === 'fa1')
ok('核验：命中在 B，side=B', (() => { const v = verifyEvidence('怎么又变多了，不是只往块数少的一侧变吗？', fa, fb); return v.ok && v.side === 'B' && v.frag === 'fb1' })())
ok('核验：不足 10 字（去空白后）不成立', verifyEvidence('固定成五句', fa, fb).ok === false && verifyEvidence('我 把 窗 口', fa, fb).ok === false)
ok('核验：原文里没有 → 不成立', verifyEvidence('这句话原文里根本没有出现过的', fa, fb).ok === false)
ok('核验：只改一个字也不成立（不是模糊匹配）', verifyEvidence('我把窗口固定成六句，门禁绿了。', fa, fb).ok === false)
{
  // 真 14B 的抄法（金标 60 对实测只有 27% 整句通过）：带「主人：/我：」前缀、带「…」、连抄几行
  const fr = [{ id: 'f1', text: '怎么又变多了，不是只往块数少的一侧变吗？' }, { id: 'f2', text: '好的，我把阈值改成三成，已经改好了。' }]
  const v1 = verifyEvidence('主人：怎么又变多了，不是只往块数少的一侧变吗？', [], fr)
  ok('核验·前缀：带「主人：」前缀也认，存下来的是去掉前缀的那一句', v1.ok && v1.frag === 'f1' && !v1.evidence.includes('主人：'), v1)
  const v2 = verifyEvidence('…我把阈值改成三成，已经改好了。 主人：怎么又变多了，不是只往块数少的一侧变吗？', [], fr)
  ok('核验·拼接：「…」和角色前缀把两句连在一起抄，拆开后命中其中一句', v2.ok && ['f1', 'f2'].includes(v2.frag), v2)
  const v3 = verifyEvidence('我：好的，我把阈值改成三成，已经改好了。\n主人：这是模型自己编的一整句话完全不在原文里', [], fr)
  ok('核验·拆段：只要有一段（≥10 字）真在原文里就算引过原话，编的那段不算', v3.ok && v3.frag === 'f2', v3)
  ok('核验·拆段不放水：每一段都不在原文里 → 不成立', verifyEvidence('我：完全编出来的第一整句话\n主人：完全编出来的第二整句话', [], fr).ok === false)
  ok('核验·拆段不放水：段太短（<10 字）的不算', verifyEvidence('我：阈值改成三成\n主人：改好了', [], fr).ok === false)
}
{
  // 共同对象（related 的刹车）
  const A = [{ id: 'a', text: '我把抽屉格的词补全了，每片最少三格。' }]
  const B = [{ id: 'b', text: '抽屉格怎么还有空着的？' }]
  ok('共同对象：两边原话里都有「抽屉格」→ ok', verifyShared('抽屉格', A, B).ok === true && verifyShared(' 抽 屉 格 ', A, B).text === '抽屉格')
  ok('共同对象：只在一边有 → 不成立', verifyShared('每片最少', A, B).ok === false && verifyShared('空着的', A, B).ok === false)
  ok('共同对象：泛词（模型 / 代码 / 问题…）不算', ['模型', '代码', '问题', '主人'].every((w) => verifyShared(w, [{ text: w }], [{ text: w }]).ok === false))
  ok('共同对象：1 字 / 太长（>24）/ 空 → 不成立', verifyShared('格', A, B).ok === false && verifyShared('抽', [{ text: '抽屉' }], [{ text: '抽屉' }]).ok === false && verifyShared('', A, B).ok === false && verifyShared('长'.repeat(25), [{ text: '长'.repeat(25) }], [{ text: '长'.repeat(25) }]).ok === false)
  ok('共同对象：2 字概念名可以（判边 / 重载 / v2）', verifyShared('v2', [{ text: '用 v2 跑' }], [{ text: 'v2 好了' }]).ok === true && verifyShared('判边', [{ text: '判边跑完了' }], [{ text: '再看判边' }]).ok === true)
  ok('parseSeam：带出 uses / shared', (() => { const s = parseSeam('{"relation":"cause","uses":"A 里那句","shared":"抽屉格","evidence":"x"}'); return s.uses === 'A 里那句' && s.shared === '抽屉格' })())
}
{
  // 最后一道：抄着抄着开始续写 / 改写，取最长逐字连续段（≥8 字且 ≥ 证据 30%）
  const fr2 = [{ id: 'f1', text: '怎么又变多了，不是只往块数少的一侧变吗？' }]
  const long = '怎么又变多了，不是只往块数少的一侧变吗？然后我自己续写了一大段原文里根本没有的内容'
  const v1 = verifyEvidence(long, [], fr2)
  ok('核验·续写：前面逐字、后面自己续写 → 取最长逐字连续段，存的是那一段', v1.ok && v1.evidence === '怎么又变多了，不是只往块数少的一侧变吗？', v1)
  const mostly = '这是一大段完全自己编的话。。。怎么又变多了，不是。。。后面还是自己编的话，编了很长很长很长很长很长很长很长很长很长很长很长'
  ok('核验·续写不放水：连续命中 < 8 字，或不到证据长度 30% → 不成立', verifyEvidence(mostly, [], fr2).ok === false && verifyEvidence('怎么又变多了，不是只往块数少的一侧变吗？' + '编'.repeat(80), [], fr2).ok === false)
  ok('longestRun：基本功', longestRun('abcdefg', 'xxcdefyy') === 'cdef' && longestRun('', 'x') === '' && longestRun('abc', 'xyz') === '')
}
ok('核验：两边都有时优先模型自称的 side', verifyEvidence('同样的一整句话在两边', [{ id: 'x', text: '同样的一整句话在两边' }], [{ id: 'y', text: '同样的一整句话在两边' }], { side: 'B' }).frag === 'y')

// ---- 严格侧核验（W4.6/D，2026-12-09）：只在指定那一侧找，不跨侧兜底 ----
{
  const A = [{ id: 'fa1', text: '我把窗口固定成五句，门禁绿了。' }]
  const B = [{ id: 'fb1', text: '怎么又变多了，不是只往块数少的一侧变吗？' }]
  const inA = '我把窗口固定成五句，门禁绿了。'
  const inB = '怎么又变多了，不是只往块数少的一侧变吗？'
  // 对照：老 verifyEvidence 会回头查 A，所以 A 侧的证据「核得上」——但严格侧不行
  ok('严格侧·对照：老核验会回头查 A（这就是 E10 没测到的原因）', verifyEvidence(inA, A, B, { side: 'B' }).ok === true && verifyEvidence(inA, A, B, { side: 'B' }).side === 'A')
  ok('严格侧：证据只在 A、不在 B → 不成立，不回头兜底', verifyStrictSide(inA, B).ok === false)
  ok('严格侧：证据在 B → 成立，side 恒为 B，frag 指到 B 的碎片', (() => { const v = verifyStrictSide(inB, B); return v.ok && v.side === 'B' && v.frag === 'fb1' })())
  ok('严格侧：空碎片 / 空证据不炸', verifyStrictSide('', B).ok === false && verifyStrictSide(inB, []).ok === false)
  ok('严格侧：分段命中仍复用老逻辑（抄了前缀 + 多行也能找到 B 里那段）', verifyStrictSide('主人：怎么又变多了，不是只往块数少的一侧变吗？', B).ok === true)
}

// ---- 接缝 ----
{
  const long = '头'.repeat(1200) + '尾'.repeat(1200)
  const s = seamOf([{ role: 'user', text: '主人末' }, { role: 'assistant', text: long }], [{ role: 'user', text: long }, { role: 'assistant', text: 'B 后话' }], { chars: 1500, per: 700 })
  ok('接缝：A 保尾（尾字在、头字不在）', s.tail.includes('尾') && !s.tail.includes('头') && s.tail.includes('…'))
  ok('接缝：B 保头（头字在、尾字不在）', s.head.includes('头') && !s.head.includes('尾'))
  ok('接缝：每侧不超过 chars 太多（含角色前缀 / 省略号）', s.tail.length <= 1500 + 40 && s.head.length <= 1500 + 40, { t: s.tail.length, h: s.head.length })
  ok('接缝：角色名 主人 / 我，A 先主人后我', s.tail.startsWith('主人：主人末') && s.tail.includes('\n我：…'), s.tail.slice(0, 30))
  const e = seamOf([], [])
  ok('接缝：空碎片不炸', e.tail === '' && e.head === '')
}

// ---- alive / 落差一刀 ----
{
  const tMs = Date.parse('2026-11-20T12:00:00Z')
  const recent = aliveScore({ status: '挂着', end_at: '2026-11-20T11:00:00Z' }, tMs)
  const old = aliveScore({ status: '收起', end_at: '2026-10-01T11:00:00Z' }, tMs)
  const mid = aliveScore({ status: null, end_at: '2026-11-13T12:00:00Z' }, tMs)
  ok('alive：挂着且刚结束 > 空状态一周前 > 收起且很久', recent > mid && mid > old, { recent, mid, old })
  ok('alive：时间坏了不炸', Number.isFinite(aliveScore({ status: null, end_at: 'oops' }, tMs)))
  const cut = cliffCut([{ id: 'a', score: 0.95 }, { id: 'b', score: 0.9 }, { id: 'c', score: 0.3 }, { id: 'd', score: 0.28 }])
  ok('落差一刀：截在 0.9 → 0.3 之间', cut.map((x) => x.id).join() === 'a,b', cut)
  ok('落差一刀：都差不多（落差<0.05）全留', cliffCut([{ id: 'a', score: 0.5 }, { id: 'b', score: 0.49 }, { id: 'c', score: 0.48 }]).length === 3)
  ok('落差一刀：单个 / 空', cliffCut([{ id: 'a', score: 0.1 }]).length === 1 && cliffCut([]).length === 0)
  ok('落差一刀：不改原数组顺序', (() => { const arr = [{ id: 'x', score: 0.1 }, { id: 'y', score: 0.9 }]; cliffCut(arr); return arr[0].id === 'x' })())
}

// ---- 范围 ----
const mk = (id, o = {}) => addEvent(db, { id, ...o })
// 冷启动：会话 s1 里 e1<e2<e3，会话 s2 里 e4；B 在 s1 之后
mk('e1', { day: '2026-11-20', start: '01:00', end: '01:10', session: 's1', cues: ['因果库'], status: '收起', frags: [['user', '先做因果库设计'], ['assistant', '好']] })
mk('e2', { day: '2026-11-20', start: '02:00', end: '02:10', session: 's1', cues: ['门禁红'], status: null, frags: [['user', '门禁红了'], ['assistant', '修']] })
mk('e3', { day: '2026-11-20', start: '03:00', end: '03:10', session: 's1', cues: ['无关词'], frags: [['user', '随便聊'], ['assistant', '好']] })
mk('e4', { day: '2026-11-20', start: '03:30', end: '03:40', session: 's2', cues: ['抽屉格'], frags: [['user', 'x'], ['assistant', 'y']] })
mk('B1', { day: '2026-11-20', start: '04:00', end: '04:10', session: 's1', cues: ['因果库'], frags: [['user', '再推因果库'], ['assistant', 'ok']] })
{
  const B = loadEvent(db, AID, 'B1')
  const sc = buildScope(db, AID, B)
  const ids = [...sc.events.keys()]
  ok('范围·冷启动：同会话前一件 e3 是入口', ids.includes('e3'), ids)
  ok('范围·冷启动：抓手撞中 e1', ids.includes('e1'), ids)
  ok('范围·冷启动：B 自己不在范围里', !ids.includes('B1'))
  ok('范围·冷启动：没有边，每件各是一条单件线', sc.lines.every((l) => l.members.length === 1))
  ok('范围·冷启动：只含比 B 早的件', ids.every((i) => sc.events.get(i).start_at < B.start_at))
  const first = loadEvent(db, AID, 'e1')
  const sc0 = buildScope(db, AID, first)
  ok('范围：第一件之前什么都没有 → 空范围', sc0.n === 0 && sc0.lines.length === 0)
}

// 有边：A1→A2→A3 强链（pull 0.9），B2 的抓手撞 A1；还有 R1 -related- R2 -related- R3 -related- R4 一串话题线
mk('A1', { day: '2026-11-10', start: '01:00', end: '01:10', session: 'sa', cues: ['切分规则'], status: '收起', frags: [['user', 'a'], ['assistant', 'b']] })
mk('A2', { day: '2026-11-10', start: '02:00', end: '02:10', session: 'sa', cues: ['其它'], status: '收起', frags: [['user', 'a'], ['assistant', 'b']] })
mk('A3', { day: '2026-11-10', start: '03:00', end: '03:10', session: 'sa', cues: ['别的'], status: '收起', frags: [['user', 'a'], ['assistant', 'b']] })
addEdge(db, { from: 'A1', to: 'A2', kind: 'cause', pull: 0.9 })
addEdge(db, { from: 'A2', to: 'A3', kind: 'enable', pull: 0.9 })
for (const [i, id] of ['R1', 'R2', 'R3', 'R4'].entries()) mk(id, { day: '2026-11-11', start: `0${i + 1}:00`, end: `0${i + 1}:10`, session: 'sr' + i, cues: [], status: '收起', frags: [['user', 'a'], ['assistant', 'b']] })
addEdge(db, { from: 'R1', to: 'R2', kind: 'related', pull: 0.2, direction: 'both', status: 'weak' })
addEdge(db, { from: 'R2', to: 'R3', kind: 'related', pull: 0.2, direction: 'both', status: 'weak' })
addEdge(db, { from: 'R3', to: 'R4', kind: 'related', pull: 0.2, direction: 'both', status: 'weak' })
mk('B2', { day: '2026-11-20', start: '10:00', end: '10:10', session: 'sz', cues: ['切分规则'], frags: [['user', 'q'], ['assistant', 'w']] })
{
  const B = loadEvent(db, AID, 'B2')
  const sc = buildScope(db, AID, B, { params: { maxLines: 100 } })
  const line = sc.lines.find((l) => l.members.some((m) => m.id === 'A1'))
  ok('范围·强链：A1→A2→A3 归成同一条线', line && line.members.map((m) => m.id).join() === 'A1,A2,A3', line && line.members.map((m) => m.id))
  ok('范围·强链：线头是最晚的 A3，展示 A3 ← A2 ← A1', line && line.shown.map((m) => m.id).join() === 'A3,A2,A1', line && line.shown.map((m) => m.id))
  ok('范围·强链：入口命中 A1（抓手），沿强边扩散带到 A3', sc.events.has('A3') && sc.events.has('A2'))
  const rLines = sc.lines.filter((l) => l.members.some((m) => m.id.startsWith('R')))
  ok('范围·related：不并线（每件各一条线）', rLines.every((l) => l.members.length === 1), rLines.map((l) => l.members.length))
}
{
  // 扩散（纯函数）
  const E = (from, to, kind, pull = 0.2) => ({ from_id: from, to_id: to, kind, pull })
  const rel = diffuse(new Map([['R1', 1]]), [E('R1', 'R2', 'related'), E('R2', 'R3', 'related'), E('R3', 'R4', 'related')])
  ok('扩散·related 串：R1 入口 → R2、R3 进，R4 不进（0.6、0.36、0.216<0.25）', rel.has('R2') && rel.has('R3') && !rel.has('R4'), [...rel])
  const strong = diffuse(new Map([['A', 1]]), [E('A', 'B', 'cause', 0.9), E('B', 'C', 'cause', 0.9), E('C', 'D', 'cause', 0.9), E('D', 'E', 'cause', 0.9)])
  ok('扩散·强因果链走得远：0.9 连乘 4 跳仍在线上（0.656≥0.25）', strong.has('E'), [...strong])
  const weakStrong = diffuse(new Map([['A', 1]]), [E('A', 'B', 'cause', 0.5), E('B', 'C', 'cause', 0.5), E('C', 'D', 'cause', 0.5)])
  ok('扩散·pull 0.5 的链：2 跳到 0.25 还在，3 跳 0.125 停', weakStrong.has('C') && !weakStrong.has('D'), [...weakStrong])
  const dirs = diffuse(new Map([['B', 1]]), [E('A', 'B', 'cause', 0.9), E('B', 'C', 'cause', 0.9)])
  ok('扩散·方向：顺着下游 0.9，逆着上游 0.63', Math.abs(dirs.get('C') - 0.9) < 1e-9 && Math.abs(dirs.get('A') - 0.63) < 1e-9, [...dirs])
  const loop = diffuse(new Map([['A', 1]]), [E('A', 'B', 'cause', 0.9), E('B', 'A', 'cause', 0.9)])
  ok('扩散·成环不死循环，且入口自己 = 入口分', loop.get('A') === 1 && loop.has('B'))
  const two = diffuse(new Map([['A', 1], ['Z', 0.4]]), [E('A', 'B', 'cause', 0.9), E('Z', 'B', 'cause', 0.9)])
  ok('扩散·多入口取到达分最大的一个', Math.abs(two.get('B') - 0.9) < 1e-9, [...two])
  ok('扩散·没有边 / 入口为空', diffuse(new Map([['A', 1]]), []).size === 1 && diffuse(new Map(), [E('A', 'B', 'cause')]).size === 0)
  const same = diffuse(new Map([['A', 1]]), [E('A', 'B', 'same_as', 1), E('B', 'C', 'same_as', 1)])
  ok('扩散·same_as 不衰减', same.get('C') === 1)
}
{
  const B = loadEvent(db, AID, 'B2')
  const small = buildScope(db, AID, B, { params: { maxLines: 3 } })
  ok('范围·安全帽：超过 maxLines 截断并标 capped', small.capped === true && small.lines.length === 3)
  const big = buildScope(db, AID, B, { params: { maxLines: 100 } })
  ok('范围·安全帽：没超不标 capped', big.capped === false)
}
{
  // 强边方向：uncertain 的强边不算「出过边」，线头仍是活入口
  const B = loadEvent(db, AID, 'B2')
  const sc = buildScope(db, AID, B, { params: { maxLines: 100 } })
  ok('范围：每条线 shown 至少 1 件、最多 5 件', sc.lines.every((l) => l.shown.length >= 1 && l.shown.length <= 5))
  ok('范围：events 里的件都在某条线的 shown 里', [...sc.events.keys()].every((id) => sc.lines.some((l) => l.shown.some((m) => m.id === id))))
}
{
  // 封口的边不参与
  const s2 = makeDb('sealed')
  const d = s2.db
  const m2 = (id, o = {}) => addEvent(d, { id, ...o })
  m2('P', { day: '2026-11-10', start: '01:00', end: '01:10', session: 'p', cues: ['稀有专名'], status: '收起' })
  m2('Q', { day: '2026-11-10', start: '02:00', end: '02:10', session: 'q', status: '收起' })
  addEdge(d, { from: 'P', to: 'Q', kind: 'cause', pull: 0.9, validTo: '2026-11-12T00:00:00Z' })
  m2('Bz', { day: '2026-11-20', start: '10:00', end: '10:10', session: 'z', cues: ['稀有专名'] })
  const sc = buildScope(d, AID, loadEvent(d, AID, 'Bz'), { params: { maxLines: 100 } })
  const lineP = sc.lines.find((l) => l.members.some((m) => m.id === 'P'))
  ok('范围：封口（valid_to）的边不并线', lineP && lineP.members.length === 1, lineP && lineP.members.length)
  s2.close()
}

// ---- triage 文本 / 解析 ----
{
  const B = loadEvent(db, AID, 'B2')
  const sc = buildScope(db, AID, B, { params: { maxLines: 100 } })
  const tx = triageText({ ...B, firstUser: '开头那句主人话' }, sc)
  ok('triage 文本：编号从 1 连续，数量 = 各线展示件数之和，文本里每个编号都出现', (() => {
    const total = sc.lines.reduce((s, l) => s + l.shown.length, 0)
    return [...tx.nums.keys()].every((n, i) => n === i + 1) && tx.nums.size === total && [...tx.nums.keys()].every((n) => tx.text.includes('#' + n + '「'))
  })())
  ok('triage 文本：含「线1：」、B 的标题、开头主人话', tx.text.includes('线1：') && tx.text.includes(B.title) && tx.text.includes('开头那句主人话'))
  ok('parseTriage：合法', JSON.stringify(parseTriage('{"picks":[{"n":2,"rel":"causal"}],"new_line":false}', 5)) === '{"picks":[{"n":2,"rel":"causal"}],"newLine":false}')
  ok('parseTriage：越界 / 重复 / 非整数丢掉，最多 4 个', (() => { const r = parseTriage('{"picks":[{"n":9},{"n":1},{"n":1},{"n":1.5},{"n":2},{"n":3},{"n":4},{"n":5},{"n":0}],"new_line":false}', 5); return r.picks.map((p) => p.n).join() === '1,2,3,4' })())
  ok('parseTriage：明确答「新起一条线」= 成功（不是失败）', (() => { const r = parseTriage('{"picks":[],"new_line":true}', 5); return r && r.picks.length === 0 && r.newLine === true })())
  ok('parseTriage：垃圾 / 缺字段 → null（失败）', parseTriage('我不知道', 5) === null && parseTriage('{"foo":1}', 5) === null && parseTriage('', 5) === null)
}

// ---- 「模型指位置、代码取原话」+ P2 二维（W4.6，2026-12-09） ----
{
  const fa = [{ id: 'fa1', text: '我把抽屉格的词改好了。然后去吃饭。' }]
  const fb = [{ id: 'fb1', text: '抽屉格怎么还有空的？' }]
  ok('指位置：锚点在 A 里 → 取到含它的整句（逐字）', (() => {
    const h = sentenceAround(fa, '抽屉格的词')
    return h && h.frag === 'fa1' && h.text.includes('抽屉格的词') && h.text.includes('改好了')
  })())
  ok('指位置：锚点跨句 → 取窗口，仍含锚点且逐字', (() => {
    const h = sentenceAround([{ id: 'f2', text: '第一句话在这里。第二句有锚点ABC。第三句。' }], '句有锚点AB')
    return h && h.text.includes('句有锚点AB')
  })())
  ok('指位置：锚点不在这一侧 → null', sentenceAround([{ id: 'fb1', text: '抽屉格怎么还有空的？' }], '吃饭') === null && sentenceAround(fa, '') === null)
  ok('指位置：指定 A 找不到会回头找 B，并记下实际在哪侧', (() => {
    const loc = locateAnchor('抽屉格怎么还有空的', 'A', fa, fb)
    return loc.ok && loc.side === 'B' && loc.frag === 'fb1'
  })())
  ok('共同对象候选：两边都真有的具体词进候选', (() => {
    const c = sharedCandidates(fa, fb)
    return Array.isArray(c) && c.length >= 1 && c.some((x) => x.text.includes('抽屉格'))
  })())
  ok('共同对象候选：只有泛词 → 空（泛词根本不进候选）', sharedCandidates([{ id: 'x', text: '模型' }], [{ id: 'y', text: '模型' }]).length === 0)
  ok('共同对象候选：两边没有共同片段 → 空', sharedCandidates([{ id: 'x', text: '抽屉格改好了' }], [{ id: 'y', text: '去看海' }]).length === 0)

  ok('parseStage1：causal / related / none 都认，编号一并带回', (() => {
    const a = parseStage1('{"relation":"causal","shared_n":2,"anchor":"abc"}')
    const b = parseStage1('{"relation":"related","shared_n":0}')
    const c = parseStage1('{"relation":"none"}')
    return a && a.relation === 'causal' && a.sharedN === 2 && a.evidence === 'abc' && b && b.relation === 'related' && c && c.relation === 'none'
  })())
  ok('parseStage1：垃圾 / 词表外 → null（失败，不是 none）', parseStage1('x') === null && parseStage1('{"relation":"continue"}') === null && parseStage1('{"relation":""}') === null)

  ok('parseSeam：锚点字段 anchor 落成 evidence，shared_n 带回', (() => {
    const s = parseSeam('{"relation":"cause","arrow":"A_to_B","tier":2,"anchor":"抽屉格的词","side":"a","shared_n":3}')
    return s && s.evidence === '抽屉格的词' && s.side === 'A' && s.sharedN === 3
  })())
  ok('接缝文本：带候选时把编号列出来', (() => {
    const t = seamText({ title: 'A', summary: '' }, { title: 'B', summary: '' }, { tail: '', head: '' }, '', [{ text: '抽屉格' }, { text: '阈值' }])
    return t.includes('共同对象候选') && t.includes('1) 抽屉格') && t.includes('2) 阈值')
  })())

  const A1 = { id: 'a1', end_at: '2026-12-01T10:00:00Z' }
  const B1 = { id: 'b1', end_at: '2026-12-01T11:00:00Z' }
  const jr = { relation: 'related', arrow: 'unknown', tier: 1, confidence: 0.5, evidence: 'x', uses: '', shared: 'y', why: 'w', also: [] }
  const base = { A: A1, B: B1, judged: jr, uses: undefined, cf: undefined, judge: 'j@t', nowIso: 'x', aid: 'g' }
  ok('P2：loose 时 related 证据核不上 → weak（不再一条读不到）', (() => {
    const r = buildRow({ ...base, verify: { ok: false }, shared: { ok: false }, looseRelated: true, support: 'none' })
    return r.kind === 'related' && r.status === 'weak' && JSON.parse(r.reason).verify === 'miss'
  })())
  ok('P2：不开 loose 时保持原行为（related 证据核不上 → rejected）', buildRow({ ...base, verify: { ok: false }, shared: { ok: false } }).status === 'rejected')
  ok('P2：loose 时 related 共同对象核不上 → weak + shared:miss', (() => {
    const r = buildRow({ ...base, verify: { ok: true, evidence: 'x' }, shared: { ok: false }, looseRelated: true })
    return r.kind === 'related' && r.status === 'weak' && JSON.parse(r.reason).shared === 'miss'
  })())
  // ---- P3 两次判（先有没有关系，再是哪一族） ----
  {
    const A3 = { id: 'a9', title: 'A', summary: 's1', start_at: '2026-12-01T09:00:00Z', end_at: '2026-12-01T10:00:00Z' }
    const B3 = { id: 'b9', title: 'B', summary: 's2', start_at: '2026-12-01T10:30:00Z', end_at: '2026-12-01T11:00:00Z' }
    const fa3 = [{ id: 'fa1', text: '我把抽屉格的词改好了，去吃饭。' }]
    const fb3 = [{ id: 'fb1', text: '抽屉格怎么还有空的？' }]
    const calls = []
    const complete = async (a) => {
      calls.push(a.label)
      if (a.label === 'causal:stage1') return '{"relation":"causal","anchor":"抽屉格","side":"B","shared_n":1}'
      return '{"relation":"cause","arrow":"A_to_B","tier":2,"anchor":"抽屉格","side":"B","uses":"我把抽屉格的词改好了，去吃饭。","shared_n":1}'
    }
    const j = await judgePairLink({ A: A3, B: B3, fragsA: fa3, fragsB: fb3, complete, aid: 'g', twoStage: true, pointThenTake: true })
    ok('两次判：先问关系、再问族（正是 2 次调用）', calls.length === 2 && calls[0] === 'causal:stage1' && calls[1] === 'causal:seam')
    ok('两次判：锚点取原话 + uses 整句命中 → cause confirmed，evidence 是整句', j.row.status === 'confirmed' && j.row.kind === 'cause' && j.row.evidence.includes('抽屉格'))
    const calls2 = []
    const complete2 = async (a) => { calls2.push(a.label); return '{"relation":"related","anchor":"抽屉格","side":"B","shared_n":1}' }
    const j2 = await judgePairLink({ A: A3, B: B3, fragsA: fa3, fragsB: fb3, complete: complete2, aid: 'g', twoStage: true })
    ok('两次判：第一问说 related 就不再问族（只 1 次调用，省一半）', calls2.length === 1 && j2.calls === 1)
    ok('两次判：related + 候选编号 → weak，共同对象来自候选', j2.row.kind === 'related' && j2.row.status === 'weak' && JSON.parse(j2.row.reason).shared === '抽屉格')
  }
  // ---- P1b：uses 抄不出时「摆候选句、只选编号」（W4.6） ----
  {
    const A4 = { id: 'a9', title: 'A', summary: 's1', start_at: '2026-12-01T09:00:00Z', end_at: '2026-12-01T10:00:00Z' }
    const B4 = { id: 'b9', title: 'B', summary: 's2', start_at: '2026-12-01T10:30:00Z', end_at: '2026-12-01T11:00:00Z' }
    const fa4 = [{ id: 'fa1', text: '第一句是别的事。我把抽屉格的词改好了，去吃饭。' }]
    const fb4 = [{ id: 'fb1', text: '抽屉格怎么还有空的？' }]
    const cands = sentenceCandidates(fa4)
    ok('候选句：按句切、带碎片 id、A 尾部优先', cands.length === 2 && cands[1].frag === 'fa1' && cands[1].text.includes('抽屉格的词'))
    ok('候选句：太短的句子不进候选', sentenceCandidates([{ id: 'z', text: '好。' }]).length === 0)
    ok('parsePick：编号合法才收，0 表示没有', (() => { const a = parsePick('{"n":2}', 3); const b = parsePick('{"n":0}', 3); return a && a.n === 2 && b && b.n === 0 && parsePick('{"n":9}', 3) === null && parsePick('x', 3) === null })())

    const calls = []
    const complete = async (a) => {
      calls.push(a.label)
      if (a.label === 'causal:uses-pick') return '{"n":2}'
      return '{"relation":"cause","arrow":"A_to_B","tier":2,"anchor":"抽屉格","side":"B","uses":"一句话都不在原文里呀","shared_n":1}'
    }
    const j = await judgePairLink({ A: A4, B: B4, fragsA: fa4, fragsB: fb4, complete, aid: 'g', pointThenTake: true, usesPick: true })
    ok('uses 补选：抄不出整句时多问一次，选中的候选句原样当 uses', calls.includes('causal:uses-pick') && j.uses.ok && j.uses.evidence.includes('我把抽屉格的词改好了') && j.row.status === 'confirmed')

    const calls0 = []
    const complete0 = async (a) => { calls0.push(a.label); if (a.label === 'causal:uses-pick') return '{"n":0}'; return '{"relation":"cause","arrow":"A_to_B","tier":2,"anchor":"抽屉格","side":"B","uses":"一句话都不在原文里呀","shared_n":1}' }
    const j0 = await judgePairLink({ A: A4, B: B4, fragsA: fa4, fragsB: fb4, complete: complete0, aid: 'g', pointThenTake: true, usesPick: true })
    ok('uses 补选：答 0 → uses 没核上，按既有规则降 related weak（不硬连成因果）', calls0.includes('causal:uses-pick') && j0.row.status === 'weak' && j0.row.kind === 'related')

    // 精度护栏：选中的那句必须和 B 有真共同的具体词，否则不算（防「随便挑一句」）
    const fb5 = [{ id: 'fb2', text: '完全不相干的一句话呢？' }]
    const complete5 = async (a) => { if (a.label === 'causal:uses-pick') return '{"n":2}'; return '{"relation":"cause","arrow":"A_to_B","tier":2,"anchor":"完全不相干","side":"B","uses":"一句话都不在原文里呀","shared_n":0}' }
    const j5 = await judgePairLink({ A: A4, B: B4, fragsA: fa4, fragsB: fb5, complete: complete5, aid: 'g', pointThenTake: true, usesPick: true })
    ok('uses 补选·护栏：挑的那句和 B 没有共同具体词 → 不算（不确认因果）', !j5.uses.ok && j5.row.status !== 'confirmed')
  }
  // ---- v2：整段抽 / 修正 / 自一致性（W4.6） ----
  {
    const A6 = { id: 'a9', title: 'A', summary: 's1', start_at: '2026-12-01T09:00:00Z', end_at: '2026-12-01T10:00:00Z' }
    const B6 = { id: 'b9', title: 'B', summary: 's2', start_at: '2026-12-01T10:30:00Z', end_at: '2026-12-01T11:00:00Z' }
    const fa6 = [{ id: 'fa1', text: '我把抽屉格的词改好了，去吃饭。' }]
    const fb6 = [{ id: 'fb1', text: '抽屉格怎么还有空的？' }]

    const s1 = parseSuggest('{"links":[{"kind":"cause","uses_anchor":"抽屉格的词","b_anchor":"抽屉格"},{"kind":"bogus","uses_anchor":"x","b_anchor":"y"}]}')
    ok('整段抽解析：只留词表内的、带锚点的链接', s1 && s1.links.length === 1 && s1.links[0].kind === 'cause')
    ok('整段抽解析：垃圾 / 空 links → null 或 none', parseSuggest('x') === null && parseSuggest('{"links":[]}').none === true)

    const sg = await suggestLink({ A: A6, B: B6, fragsA: fa6, fragsB: fb6, complete: async () => '{"links":[{"kind":"cause","uses_anchor":"抽屉格的词","b_anchor":"抽屉格"},{"kind":"related","uses_anchor":"根本不在原文的话","b_anchor":"抽屉格"}]}' })
    ok('整段抽：锚点回原文取整句，核不上的链接丢掉', sg.judged.relation === 'cause' && sg.judged.uses.includes('我把抽屉格的词改好了') && sg.judged.evidence.includes('抽屉格怎么还有空的') && sg.calls === 1)

    const jl = await judgePairLink({ A: A6, B: B6, fragsA: fa6, fragsB: fb6, complete: async () => '{"links":[{"kind":"cause","uses_anchor":"抽屉格的词","b_anchor":"抽屉格"}]}', aid: 'g', listwise: true })
    ok('整段抽接线：cause → confirmed，evidence/uses 都是整句原话', jl.row.status === 'confirmed' && jl.row.kind === 'cause' && jl.row.evidence.includes('抽屉格怎么还有空的'))

    const callsR = []
    const completeR = async (a) => { callsR.push(a.label); if (a.label === 'causal:uses-pick') return '{"n":1}'; return '{"relation":"cause","arrow":"A_to_B","tier":2,"anchor":"抽屉格怎么还有空的？","side":"B","uses":"这句原文里根本没有","shared_n":1}' }
    const jr2 = await judgePairLink({ A: A6, B: B6, fragsA: fa6, fragsB: fb6, complete: completeR, aid: 'g', revise: true })
    ok('修正：uses 核不上时带原因再问一次，挑中候选句 → confirmed', callsR.includes('causal:uses-pick') && jr2.row.status === 'confirmed' && jr2.row.reason.includes('改好了'))

    const seq = [
      '{"relation":"cause","arrow":"A_to_B","tier":2,"anchor":"抽屉格怎么还有空的？","side":"B","uses":"我把抽屉格的词改好了，去吃饭。","shared_n":1}',
      '{"relation":"cause","arrow":"A_to_B","tier":2,"anchor":"抽屉格怎么还有空的？","side":"B","uses":"我把抽屉格的词改好了，去吃饭。","shared_n":1}',
      '{"relation":"related","anchor":"抽屉格怎么还有空的？","side":"B","shared_n":1}',
    ]
    let k = 0
    const jv = await judgePairLink({ A: A6, B: B6, fragsA: fa6, fragsB: fb6, complete: async () => seq[Math.min(k++, seq.length - 1)], aid: 'g', vote: 3 })
    ok('自一致性：3 次里 2 次说因果 → 取多数，确认因果', jv.calls === 3 && jv.row.status === 'confirmed' && jv.row.kind === 'cause')

    let m = 0
    const seq2 = [
      '{"relation":"cause","arrow":"A_to_B","tier":2,"anchor":"抽屉格","side":"B","uses":"我把抽屉格的词改好了，去吃饭。","shared_n":1}',
      '{"relation":"related","anchor":"抽屉格","side":"B","shared_n":1}',
    ]
    const jv2 = await judgePairLink({ A: A6, B: B6, fragsA: fa6, fragsB: fb6, complete: async () => seq2[Math.min(m++, seq2.length - 1)], aid: 'g', vote: 2 })
    ok('自一致性：平票 → 取保守（不确认因果）', jv2.calls === 2 && jv2.row.status !== 'confirmed')
  }
}

T.close()
done()
