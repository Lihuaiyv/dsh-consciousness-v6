// W7-1 纯函数回归：六断言 / 指纹 / slotSig / 三票 / 解析。
// 运行：node test/w7-fact-candidate.test.mjs
import {
  validateCandidate, fingerprint, slotSig, voteCandidates, parseFacts,
  subjectKey, valueKey, stripSpace, resolveValidFrom,
} from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const frag = { id: 'frag_1', text: '我以后都8点起，晚上11点前睡，不喜欢太晚。' }

// 1. 正常候选：span 切出原文
{
  const start = 0
  const len = 8 // 「我以后都8点起，」= 8 字（含逗号），满足 ≥8
  const c = { frag_id: 'frag_1', start, len, occurrence: 1, subject: '我', predicate: 'time_rule', value: '8点起', kind: 'boundary', polarity: '+' }
  const v = validateCandidate(frag, c)
  check('good candidate passes', v.ok === true, v)
  check('quote is sliced from frag', v.ok && v.quote === '我以后都8点起，', v.quote)
}

// 2. 碎片 id 不匹配
check('span_mismatch on wrong frag id', validateCandidate(frag, { frag_id: 'frag_x', start: 0, len: 10 }).reason === 'span_mismatch')

// 3. 太短
{
  const start = frag.text.indexOf('8点')
  const v = validateCandidate(frag, { frag_id: 'frag_1', start, len: 2, occurrence: 1, predicate: 'time_rule', value: '8点', kind: 'boundary', polarity: '+' })
  check('quote_short under 8 chars', v.reason === 'quote_short', v)
}

// 4. 整段也要被拦（len > 80）
{
  const long = { id: 'frag_2', text: '我喜欢短句。'.repeat(30) }
  const v = validateCandidate(long, { frag_id: 'frag_2', start: 0, len: long.text.length, occurrence: 1, predicate: 'preference', value: '喜欢', kind: 'preference', polarity: '+' })
  check('len_too_long blocks whole-fragment span', v.reason === 'len_too_long', v)
}

// 5. value 不在 quote 里
{
  const v = validateCandidate(frag, { frag_id: 'frag_1', start: 0, len: 8, occurrence: 1, predicate: 'time_rule', value: '9点', kind: 'boundary', polarity: '+' })
  check('value_not_in_quote', v.reason === 'value_not_in_quote', v)
}

// 6. 锚词不再是硬断言（quote 逐字命中就够定位）
{
  const v = validateCandidate(frag, { frag_id: 'frag_1', start: 0, len: 8, occurrence: 1, subject: '我', predicate: 'preference', value: '8点起', kind: 'preference', polarity: '+' })
  check('anchor no longer blocks (quote-verified path)', v.ok === true, v)
}

// 7. 锚词重复：offset 已定死，重复不应误杀（occ 不参与断言）
{
  const dup = { id: 'frag_3', text: '我喜欢猫。也喜欢狗。' }
  const good = validateCandidate(dup, { frag_id: 'frag_3', start: 0, len: 8, occurrence: 1, subject: '我', predicate: 'preference', value: '喜欢猫', kind: 'preference', polarity: '+' })
  check('duplicate anchor still passes (offset disambiguates)', good.ok === true, good)
}

// 8. 偏好类 value 超过 20 字
{
  const longPref = { id: 'frag_4', text: '我喜欢在凌晨三点听雨声然后慢慢睡着这件事真的。' }
  const v = validateCandidate(longPref, {
    frag_id: 'frag_4', start: 0, len: longPref.text.length, occurrence: 1, subject: '我',
    predicate: 'preference', value: '喜欢在凌晨三点听雨声然后慢慢睡着这件事真的', kind: 'preference', polarity: '+',
  })
  check('value_long for preference > 20', v.reason === 'value_long', v)
}

// 9. 指纹：8/9 点不同、极性不同、valid_from 不参与
{
  const a = { subject: '我', predicate: 'time_rule', value: '8点起', polarity: '+', valid_from: '2026-12-10' }
  const b = { subject: '我', predicate: 'time_rule', value: '9点起', polarity: '+', valid_from: '2026-12-10' }
  const c = { subject: '我', predicate: 'preference', value: '喜欢猫', polarity: '+' }
  const d = { subject: '我', predicate: 'preference', value: '喜欢猫', polarity: '-' }
  const e = { ...a, valid_from: '2027-01-01' }
  check('different value -> different fp', fingerprint(a) !== fingerprint(b))
  check('different polarity -> different fp', fingerprint(c) !== fingerprint(d))
  check('valid_from does not change fp', fingerprint(a) === fingerprint(e))
}

// 10. slotSig：方向不同要分开；中文数字归一后相同
{
  check('8点起 vs 8点前 differ', slotSig('8点起') !== slotSig('8点前睡'))
  check('八点 vs 8点 same sig', slotSig('八点起') === slotSig('8点起'), [slotSig('八点起'), slotSig('8点起')])
  check('9点 vs 8点 differ', slotSig('9点起') !== slotSig('8点起'))
}

// 11. 三票：同 fp 不同 frag_id 不能合并
{
  const c1 = { fp: 'fp1', frag_id: 'f1' }
  const c2 = { fp: 'fp1', frag_id: 'f2' }
  const r = voteCandidates([[c1, c2], [c1], [c2]])
  check('union counts by (fp,frag_id)', r.union === 2, r.union)
  check('each gets 2 votes -> 100% stable', r.stableRate === 1, r.stableRate)
}

// 12. 解析：围栏 / 裸文本
{
  check('parse fenced json', (parseFacts('```json\n{"facts":[{"a":1}]}\n```') || []).length === 1)
  check('parse bare json', (parseFacts('{"facts":[]}') || []).length === 0)
  check('parse garbage -> null', parseFacts('不是 JSON') === null)
}

// 13. 归一
check('stripSpace removes all spaces', stripSpace(' 8 点 起 ') === '8点起')
check('subjectKey lowercases', subjectKey('Cat ') === 'cat')
check('valueKey converts 两->2', valueKey('两小时') === '2小时')

// 14. 真模型主路：model 给 quote（逐字复制），代码核对并反推 span
{
  const c = { frag_id: 'frag_1', quote: '我以后都8点起，', occurrence: 1, subject: '我', predicate: 'time_rule', value: '8点起', kind: 'boundary', polarity: '+' }
  const v = validateCandidate(frag, c)
  check('quote path passes', v.ok === true, v)
  check('quote path derives span', v.ok && v.quote_span[0] === 0 && v.quote_span[1] === 8, v.quote_span)
}
{
  const c = { frag_id: 'frag_1', quote: '我每天九点起', occurrence: 1, predicate: 'time_rule', value: '九点起', kind: 'boundary', polarity: '+' }
  check('quote not in frag -> quote_miss', validateCandidate(frag, c).reason === 'quote_miss')
}
{
  const dup = { id: 'frag_5', text: '我其实真的很喜欢猫，我其实真的很喜欢猫。' }
  const c = { frag_id: 'frag_5', quote: '我其实真的很喜欢猫', occurrence: 1, subject: '我', predicate: 'preference', value: '喜欢猫', kind: 'preference', polarity: '+' }
  check('duplicate quote -> quote_ambiguous', validateCandidate(dup, c).reason === 'quote_ambiguous')
  const c2 = { ...c, occurrence: 2 }
  check('duplicate quote with occurrence=2 passes', validateCandidate(dup, c2).ok === true)
}

// 15. 空主语 / 问句 / 代词：候选步就拒（不等升格门）
{
  const base = { frag_id: 'frag_1', quote: '我以后都8点起，', occurrence: 1, predicate: 'time_rule', value: '8点起', kind: 'boundary', polarity: '+' }
  check('empty subject rejected', validateCandidate(frag, { ...base, subject: '' }).reason === 'no-subject')
  check('blank subject rejected', validateCandidate(frag, { ...base, subject: '   ' }).reason === 'no-subject')
  check('pronoun subject rejected', validateCandidate(frag, { ...base, subject: '你' }).reason === 'pronoun_ambiguous')
  check('我 is allowed', validateCandidate(frag, { ...base, subject: '我' }).ok === true)
  const qfrag = { id: 'frag_q', text: '你以后都8点起吗？' }
  check('question rejected', validateCandidate(qfrag, { ...base, frag_id: 'frag_q', subject: '主人', quote: '你以后都8点起吗？', value: '8点起' }).reason === 'question')
}

// 16. 任务口令 / 命令式 / 裸数字：候选步就拒
{
  const cmd = { id: 'frag_cmd', text: '先让他确保块与块之间不要有相似，这条别丢。' }
  const dir = { id: 'frag_dir', text: '让他给中心主题的专词提取出来，别漏。' }
  const num = { id: 'frag_num', text: '阈值定在 0.08 就可以。' }
  check('command verb -> command', validateCandidate(cmd, {
    frag_id: 'frag_cmd', quote: cmd.text, occurrence: 1, subject: '我', predicate: 'decision',
    value: '先让他确保块与块之间不要有相似', kind: 'boundary', polarity: '+',
  }).reason === 'command')
  check('directive -> command', validateCandidate(dir, {
    frag_id: 'frag_dir', quote: dir.text, occurrence: 1, subject: '我', predicate: 'decision',
    value: '让他给中心主题的专词提取出来', kind: 'boundary', polarity: '+',
  }).reason === 'command')
  check('bare number -> command', validateCandidate(num, {
    frag_id: 'frag_num', quote: num.text, occurrence: 1, subject: '我', predicate: 'number',
    value: '0.08', kind: 'project', polarity: '+',
  }).reason === 'command')
  check('stable preference still passes', (() => {
    const f = { id: 'frag_p', text: '不删减不磨圆，这很重要。' }
    return validateCandidate(f, { frag_id: 'frag_p', quote: f.text, occurrence: 1, subject: '我', predicate: 'boundary', value: '不删减不磨圆', kind: 'boundary', polarity: '+' }).ok === true
  })())
}

// 17. 时间反解
{
  check('今天 -> day approx=1', (() => { const r = resolveValidFrom('我今天八点起', '2026-12-09'); return r.valid_from === '2026-12-09' && r.approx === 1 })())
  check('昨天 -> day-1 approx=0', (() => { const r = resolveValidFrom('我昨天八点起', '2026-12-09'); return r.valid_from === '2026-12-08' && r.approx === 0 })())
  check('absolute date kept', (() => { const r = resolveValidFrom('2026-11-02 八点起', '2026-12-09'); return r.valid_from === '2026-11-02' && r.approx === 0 })())
  check('no time word -> day approx=1', (() => { const r = resolveValidFrom('我八点起', '2026-12-09'); return r.valid_from === '2026-12-09' && r.approx === 1 })())
}

// M-2 指代/本轮时态：离开这一轮就仿不成立的句子，候选步拒
{
  const f1 = { id: 'frag_d1', text: '这一版的阈值先改成 0.8 再说。' }
  const f2 = { id: 'frag_d2', text: '接下来先改成 0.8。' }
  const f3 = { id: 'frag_d3', text: '刚才那个方案不要了。' }
  const mk = (f, value) => ({ frag_id: f.id, quote: f.text, occurrence: 1, subject: '我', predicate: 'decision', kind: 'project', polarity: '+', value })
  check('这一版 -> task_deixis', validateCandidate(f1, mk(f1, '这一版的阈值')).reason === 'task_deixis')
  check('接下来 -> task_deixis', validateCandidate(f2, mk(f2, '接下来')).reason === 'task_deixis')
  check('刚才 -> task_deixis', validateCandidate(f3, mk(f3, '刚才那个方案')).reason === 'task_deixis')
  const ok = { id: 'frag_ok2', text: '我以后都八点起。' }
  check('八点起 still passes', validateCandidate(ok, { frag_id: 'frag_ok2', quote: ok.text, occurrence: 1, subject: '我', predicate: 'time_rule', value: '八点起', kind: 'boundary', polarity: '+' }).ok === true)
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
