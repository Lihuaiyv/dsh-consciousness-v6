/**
 * 新考卷打假：塞一个坏版本进实现，看考卷拦不拦。
 * 用法：node scripts/exam-sabotage-parts.mjs
 *
 * 两个坏版本：
 *   - 召回：把证据门放到 0（什么都放进来）；
 *   - 情绪评价：不再看「是不是冲我来的」（没点名的批评也算到她头上）。
 * 后面陆续补了：衰减忘太快、温度没迟滞、驱力迟滞失效 / 永不休眠、关系没上限 / 伤不再比暖快、
 * 写入闸不判旁白 / 低分也占热层、注入丢保不丢边、说话分寸没迟滞、开环到期门、日记回声门、情绪动力衰减、感受 AI 味闸。
 * 每个都要让对应考卷至少红一条；全拦住才 exit 0。
 * 改了 retrieve / appraise 的实现或考卷的 import 写法，这里也要跟着改。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const CASES = [
  {
    name: '召回：门放到 0',
    impl: 'src/modules/retrieve.js',
    exam: 'test/exam-recall.test.mjs',
    from: 'const gateVal = opt.keepAll ? 0.05 : GATE[scene]',
    to: 'const gateVal = 0',
    importFrom: "'../src/modules/retrieve.js'",
    importTo: "'../src/modules/retrieve.sabotage-0.js'",
  },
  {
    name: '情绪评价：不看是不是冲我来的',
    impl: 'src/algo/appraise.js',
    exam: 'test/exam-appraise.test.mjs',
    from: 'const neg = directed && critic && !praise',
    to: 'const neg = critic && !praise',
    importFrom: "'../src/algo/appraise.js'",
    importTo: "'../src/algo/appraise.sabotage-1.js'",
  },
  {
    name: '记忆衰减：可提取性忘得更快',
    impl: 'src/modules/tiers.js',
    exam: 'test/exam-tiers.test.mjs',
    from: 'return 1 / (1 + age / (9 * s))',
    to: 'return 1 / (1 + age / (3 * s))',
    importFrom: "'../src/modules/tiers.js'",
    importTo: "'../src/modules/tiers.sabotage-2.js'",
  },
  {
    name: '温度：去掉迟滞（降档立刻生效）',
    impl: 'src/modules/temps.js',
    exam: 'test/exam-tiers.test.mjs',
    from: 'const rising = RANK[want] > RANK[cur]',
    to: 'const rising = true',
    importFrom: "'../src/modules/temps.js'",
    importTo: "'../src/modules/temps.sabotage-3.js'",
  },
  {
    name: '驱力：迟滞失效（掉一点就降档）',
    impl: 'src/algo/deficit.js',
    exam: 'test/exam-drive.test.mjs',
    from: 'if (D < exit[id]) cur--',
    to: 'if (D < exit[id] + 0.1) cur--',
    importFrom: "'../src/algo/deficit.js'",
    importTo: "'../src/algo/deficit.sabotage-4.js'",
  },
  {
    name: '驱力：永远不休眠',
    impl: 'src/modules/drive.js',
    exam: 'test/exam-drive.test.mjs',
    from: 'const dormant = last ? Date.now() - Date.parse(last) > 14 * 86400000 : false',
    to: 'const dormant = false',
    importFrom: "'../src/modules/drive.js'",
    importTo: "'../src/modules/drive.sabotage-5.js'",
  },
  {
    name: '关系：单次变化不再设上限',
    impl: 'src/algo/reldyn.js',
    exam: 'test/exam-relation.test.mjs',
    from: 'dc = clamp(dc, -cap, cap)',
    to: 'dc = clamp(dc, -1, 1)',
    importFrom: "'../src/algo/reldyn.js'",
    importTo: "'../src/algo/reldyn.sabotage-6.js'",
  },
  {
    name: '关系：伤不再比暖快（对称）',
    impl: 'src/algo/reldyn.js',
    exam: 'test/exam-relation.test.mjs',
    from: 'rNeg: 0.12,',
    to: 'rNeg: 0.01,',
    importFrom: "'../src/algo/reldyn.js'",
    importTo: "'../src/algo/reldyn.sabotage-7.js'",
  },
  {
    name: '写入闸：旁白不再判（转述混进她自己的事）',
    impl: 'src/modules/memory_source.js',
    exam: 'test/exam-writegate.test.mjs',
    from: '  return NARRATION.some((re) => re.test(t))',
    to: '  return false',
    importFrom: "'../src/modules/memory_source.js'",
    importTo: "'../src/modules/memory_source.sabotage-8.js'",
  },
  {
    name: '写入闸：低分也占热层（按分量选人失效）',
    impl: 'src/modules/memory_source.js',
    exam: 'test/exam-writegate.test.mjs',
    from: '  if (verdict.keep && String(admission) === \'score\' && score < Number(minScore)) {',
    to: '  if (false) {',
    importFrom: "'../src/modules/memory_source.js'",
    importTo: "'../src/modules/memory_source.sabotage-9.js'",
  },
  {
    name: '注入：丢弃次序反过来（先丢最保的）',
    impl: 'src/modules/pack.js',
    exam: 'test/exam-inject.test.mjs',
    from: "const DROP_ORDER = ['T4', 'T2', 'T3', 'T1', 'buffer']",
    to: "const DROP_ORDER = ['buffer', 'T1', 'T3', 'T2', 'T4']",
    importFrom: "'../src/modules/pack.js'",
    importTo: "'../src/modules/pack.sabotage-10.js'",
  },
  {
    name: '注入：软收口失效（一律硬切加省略号）',
    impl: 'src/modules/pack.js',
    exam: 'test/exam-inject.test.mjs',
    from: 'if (SOFT_BOUNDARY.test(chars[i])) { cut = i; break }',
    to: 'if (false) { cut = i; break }',
    importFrom: "'../src/modules/pack.js'",
    importTo: "'../src/modules/pack.sabotage-11.js'",
  },
  {
    name: '说话分寸：低落压不过外向（低落也多说一句）',
    impl: 'src/algo/expression.js',
    exam: 'test/exam-expression.test.mjs',
    from: "if (e >= 0.65 && sentences < 4 && i <= 0.6 && level !== 'quiet') sentences += 1",
    to: 'if (e >= 0.65 && sentences < 4 && i <= 0.6) sentences += 1',
    importFrom: "'../src/algo/expression.js'",
    importTo: "'../src/algo/expression.sabotage-12.js'",
  },
  {
    name: '说话分寸：迟滞失效（慢情绪一动就换脸）',
    impl: 'src/modules/expression_state.js',
    exam: 'test/exam-expression.test.mjs',
    from: 'if (Math.abs(slow - Number(prev.slow)) < 0.08) level = prev.level',
    to: 'if (Math.abs(slow - Number(prev.slow)) < 0) level = prev.level',
    importFrom: "'../src/modules/expression_state.js'",
    importTo: "'../src/modules/expression_state.sabotage-13.js'",
  },
  {
    // 主动开口的卷子从 features 拿全部名字；这里只换 decideSpeak 的来源，其余照旧。
    // 变异点：气头门拆掉（气头上还开口）。
    name: '主动开口：气头上也开口（气头门失效）',
    impl: 'src/parts/speak/judge.js',
    exam: 'test/exam-speak.test.mjs',
    from: "const hot = !!af0 && ['irritated', 'frustrated'].includes(String(af0.primary_label)) && Number(af0.intensity) > 0.68",
    to: 'const hot = false',
    importFrom: "import { decideSpeak, proactiveTriggerOf, setProactivePrefs, budgetGet, proactiveSpend, addProactiveSpend } from '../src/features.js'",
    importTo: "import { proactiveTriggerOf, setProactivePrefs, budgetGet, proactiveSpend, addProactiveSpend } from '../src/features.js'\nimport { decideSpeak } from '{MUTANT}'",
  },
  {
    // 变异点：把「通道优先」拆掉，永远落到主人（回到各写各的旧路子）。
    name: '认人：通道绑了别人也认成主人（通道门失效）',
    impl: 'src/modules/who.js',
    exam: 'test/exam-who.test.mjs',
    from: '  if (byChannel) return { ...byChannel, source: \'channel\' }',
    to: '  if (false && byChannel) return { ...byChannel, source: \'channel\' }',
    importFrom: "'../src/modules/who.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：到期的判据拔掉——所有挂着的事都不冒头。
    name: '开环：到期也不冒出来（到期门失效）',
    impl: 'src/parts/loops/index.js',
    exam: 'test/exam-loops.test.mjs',
    from: '    const ready = (Number.isFinite(due) && due <= at) || (Number.isFinite(stale) && stale <= at)',
    to: '    const ready = false',
    importFrom: "'../src/modules/loops.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：抄回来的提示词原句不再拦（回声门失效）。
    name: '日记：抄提示词不拦（回声门失效）',
    impl: 'src/modules/diary.js',
    exam: 'test/exam-diary.test.mjs',
    from: '  if (/你在写这一天的日记|只写材料里出现|不要用 Markdown/.test(s)) return true',
    to: '  if (false && /你在写这一天的日记|只写材料里出现|不要用 Markdown/.test(s)) return true',
    importFrom: "'../src/modules/diary.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：衰减完反而把强度抬高（衰减不落）。
    name: '情绪动力：衰减反而抬高（衰减不落）',
    impl: 'src/parts/affect/index.js',
    exam: 'test/exam-affect-apply.test.mjs',
    from: '    .run(out.intensity, moodAlias, now(), aid)',
    to: '    .run(Math.min(1, Number(r.intensity) + 0.15), moodAlias, now(), aid)',
    importFrom: "'../src/parts/affect/index.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：AI 味闸失效——「感觉」这类词也放进来。
    name: '感受：AI 味闸失效（「感觉」也放进来）',
    impl: 'src/modules/feel.js',
    exam: 'test/feel-tool.test.mjs',
    from: "  for (const w of FEEL_BANNED) if (t.includes(w)) return { reason: 'ai-word', word: w }",
    to: "  for (const w of FEEL_BANNED) if (false) return { reason: 'ai-word', word: w }",
    importFrom: "'../src/modules/feel.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：夜里也出门（夜间门失效）——半夜爬起来去翻网。
    name: '生活流：夜里也出门（夜间门失效）',
    impl: 'src/modules/life.js',
    exam: 'test/exam-life.test.mjs',
    from: "  if (typeof browse === 'function' && !subj.repeat && !night) {",
    to: "  if (typeof browse === 'function' && !subj.repeat) {",
    importFrom: "'../src/modules/life.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：单次改动上限放到 0.5——语气一暖就把快情绪推得很高。
    name: '自我回读：单次改动的上限失守（越暖推得越狠）',
    impl: 'src/modules/self_read.js',
    exam: 'test/exam-selfread.test.mjs',
    from: 'delta = Math.round(CLAMP(delta, -0.02, 0.02) * 1000) / 1000',
    to: 'delta = Math.round(CLAMP(delta, -0.5, 0.5) * 1000) / 1000',
    importFrom: "'../src/modules/self_read.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：没素材也硬写——宁可编一条「今天我怎么过的」也不让空着。
    name: '自我记忆：没素材也硬写（空素材门失效）',
    impl: 'src/modules/self_memory.js',
    exam: 'test/exam-selfmemory.test.mjs',
    from: "  if (!material) return { skipped: 'no_material' }",
    to: '  if (false) return { skipped: \'no_material\' }',
    importFrom: "'../src/modules/self_memory.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：两条也算一批——没重复也硬合并。
    name: '记忆整理：两条也算一批（够批门失效）',
    impl: 'src/modules/consolidate.js',
    exam: 'test/exam-consolidate.test.mjs',
    from: '    if (members.length < 3) { seed.used = true; continue }',
    to: '    if (members.length < 1) { seed.used = true; continue }',
    importFrom: "'../src/modules/consolidate.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：完全重复也新建——同一个抽屉里塞两条一样的话。
    name: '记忆存储：重复也新建（去重门失效）',
    impl: 'src/modules/memory.js',
    exam: 'test/exam-memorystore.test.mjs',
    from: "  if (kind === 'duplicate') {",
    to: '  if (false) {',
    importFrom: "'../src/modules/memory.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：有轮次号也重放——同一轮同一角色写两条。
    name: '归档：同一轮重放也新建（按轮去重失效）',
    impl: 'src/modules/archive.js',
    exam: 'test/exam-archive.test.mjs',
    from: '    if (same) return { id: same.id, seq: Number(same.seq), duplicate: true }',
    to: '    if (false) return { id: same.id, seq: Number(same.seq), duplicate: true }',
    importFrom: "'../src/modules/archive.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：空文本也放行——没法发的空消息也去撞通道。
    name: '发信：空文本也放行（空消息门失效）',
    impl: 'src/modules/actions/channels.js',
    exam: 'test/exam-send.test.mjs',
    from: "  if (!text.trim()) throw new Error('要发的内容是空的')",
    to: '  if (false) throw new Error(\'要发的内容是空的\')',
    importFrom: "'../src/modules/actions/channels.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：块数组里只认非文本块——文字全被跳过。
    name: '收信·认件：只认非文本块（文本块被跳过）',
    impl: 'src/host/events.js',
    exam: 'test/exam-inbox.test.mjs',
    from: "    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')",
    to: "    .filter((b) => b && b.type !== 'text' && typeof b.text === 'string')",
    importFrom: "'../src/host/events.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：采样率不查了——四万四的音频也当能识别，平台那边直接 Invalid speech WAV。
    name: '听见：采样率不查（什么率都放过去）',
    impl: 'src/parts/ear/probe.js',
    exam: 'test/exam-ear.test.mjs',
    from: '  if (sampleRate !== 16000) return { ok: false, reason: `采样率 ${sampleRate}，需要 16000`, sampleRate }',
    to: '  if (false) return { ok: false, reason: `采样率 ${sampleRate}，需要 16000`, sampleRate }',
    importFrom: "'../src/parts/ear/probe.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：空文本当成功——没人说话也交一行空字出去，后面只能对着空白回。
    name: '听见：空文本当成功（没听出字也交差）',
    impl: 'src/parts/ear/engine.js',
    exam: 'test/exam-ear.test.mjs',
    from: "  if (text === '') throw new Error('DSH 语音服务返回了空文本（可能是录音太短或没人说话）')",
    to: '  if (false) throw new Error(\'DSH 语音服务返回了空文本（可能是录音太短或没人说话）\')',
    importFrom: "'../src/parts/ear/engine.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：不看字节——服务回的 HTML 错误页也当声音交出去，主人听到一片安静。
    name: '出声：不看字节（错误页也当声音交）',
    impl: 'src/parts/mouth/index.js',
    exam: 'test/exam-mouth.test.mjs',
    from: "  if (!sniffed) throw new Error('嗓子回的不是音频（多半是错误页），不敢交出去')",
    to: '  if (false) throw new Error(\'嗓子回的不是音频（多半是错误页），不敢交出去\')',
    importFrom: "'../src/parts/mouth/index.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：缺参考音频也硬发——本机嗓子克隆不出来，请求发出去只会等到超时。
    name: '出声：缺参考音频也硬发（配置体检失效）',
    impl: 'src/parts/mouth/index.js',
    exam: 'test/exam-mouth.test.mjs',
    from: "    if (!c.ttsLocalRefAudio) return '本机嗓子缺参考音频（ttsLocalRefAudio）：没它克隆不出声音'",
    to: '    if (false) return \'本机嗓子缺参考音频（ttsLocalRefAudio）：没它克隆不出声音\'',
    importFrom: "'../src/parts/mouth/index.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：不限额也当满了——顶是 0 时本来一直许，这下一次都不许。
    name: '模型预算：不限额也拦住（日顶门反了）',
    impl: 'src/modules/llm_budget.js',
    exam: 'test/exam-budget.test.mjs',
    from: '  if (!snap.cap) return { ok: true, ...snap }',
    to: '  if (false) return { ok: true, ...snap }',
    importFrom: "'../src/modules/llm_budget.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：过线也不写字母——0.60 已经偏出来了，页面上仍当中间。
    name: '鱼格：过线也不写字母（显示门失效）',
    impl: 'src/modules/traits.js',
    exam: 'test/exam-traits.test.mjs',
    from: '      show = shownLean >= SHOW_LEAN',
    to: '      show = false',
    importFrom: "'../src/modules/traits.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：召回命中不设线——一半也算过。考卷盯着七成这条。
    name: '验收：召回命中不设线（七成门失效）',
    impl: 'src/modules/eval.js',
    exam: 'test/exam-eval.test.mjs',
    from: "{ key: 'memory.recall_hit', op: 'gte', threshold: 0.7, label: '召回命中率 Recall@5' },",
    to: "{ key: 'memory.recall_hit', op: 'gte', threshold: 0, label: '召回命中率 Recall@5' },",
    importFrom: "'../src/modules/eval.js'",
    importTo: "'{MUTANT}'",
  },
  {
    // 变异点：空批次也往下写——本来该当场拒绝。
    name: '三观账本：空批次也收下（空批门失效）',
    impl: 'src/modules/sangguan/ledger.js',
    exam: 'test/exam-sgledger.test.mjs',
    from: "  if (!Array.isArray(events) || !events.length) invalid('事件批次不能为空')",
    to: "  if (false) invalid('事件批次不能为空')",
    importFrom: "'../src/modules/sangguan/ledger.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '三观环：工程句套上我看重也放行（立场闸失效）',
    impl: 'src/modules/sangguan/gates.js',
    exam: 'test/sangguan-loop.test.mjs',
    from: '  if (STANCE_WORD.test(t)) return tech >= 2 ? \'not_stance\' : null',
    to: '  if (STANCE_WORD.test(t)) return null',
    importFrom: "'../src/modules/sangguan/gates.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '自修改：没解锁也放行（第三道闸失效）',
    impl: 'src/modules/selfmod.js',
    exam: 'test/exam-selfmod.test.mjs',
    from: '      if (!unlocked[tokenKey]) {',
    to: '      if (false) {',
    importFrom: "'../src/modules/selfmod.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '备份恢复：版本不对也收下（版本门失效）',
    impl: 'src/modules/ops.js',
    exam: 'test/exam-backup.test.mjs',
    from: "  if (manifest.schema_version !== 1) err(400, 'SCHEMA_MISMATCH', 'schema_version 不匹配')",
    to: "  if (false) err(400, 'SCHEMA_MISMATCH', 'schema_version 不匹配')",
    importFrom: "'../src/modules/ops.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '待发队列：投过的还能再标投递（只动 pending 失效）',
    impl: 'src/modules/proactive.js',
    exam: 'test/proactive-queue.test.mjs',
    from: "UPDATE proactive SET state='delivered', delivered_at=NULL WHERE id=? AND state='pending'",
    to: "UPDATE proactive SET state='delivered', delivered_at=NULL WHERE id=?",
    importFrom: "'../src/modules/proactive.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '动机库：太短的段也放过（段长门失效）',
    impl: 'src/modules/intent.js',
    exam: 'test/intent.test.mjs',
    from: "    if (n < 4 || n > 60) return { ok: false, reason: 'seg-length:' + (i + 1) }",
    to: "    if (n < 0 || n > 60) return { ok: false, reason: 'seg-length:' + (i + 1) }",
    importFrom: "'../src/modules/intent.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '切事：线索只留一个（至少两个失效）',
    impl: 'src/modules/event_cut_v4.js',
    exam: 'scripts/check-event-cut-v2.mjs',
    from: '  if (out.length >= 2) return out.slice(0, 3)',
    to: '  if (out.length >= 0) return out.slice(0, 1)',
    importFrom: "'../src/modules/event_cut_v4.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '帧：站队标签改掉（站队没被叫到）',
    impl: 'src/modules/frame_shadow.js',
    exam: 'test/frame-chain.test.mjs',
    from: "label: 'frame:write-assign'",
    to: "label: 'frame:write-assign-x'",
    importFrom: "'../src/modules/frame_shadow.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '判断层：谁造成的改了安（by 渗进位置）',
    impl: 'src/modules/affect_v4_shadow.js',
    exam: 'scripts/check-affect-cross.mjs',
    from: '  const delta = deltasOf(judgment)',
    to: '  const delta = deltasOf(judgment); if (String(judgment && judgment.by) === \'me\') delta.s += 0.2',
    importFrom: "'../src/modules/affect_v4_shadow.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '判边：模型返回整包当字符串（取文本失效）',
    impl: 'src/modules/event_causal.js',
    exam: 'scripts/check-event-causal.mjs',
    from: '  if (out && typeof out === \'object\') return String(out.text ?? \'\')',
    to: '  if (out && typeof out === \'object\') return String(out)',
    importFrom: "'../src/modules/event_causal.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '模型通道：并发写成 2（单槽失效）',
    impl: 'src/modules/local_gateway.js',
    exam: 'test/local-gateway.test.mjs',
    from: '  concurrency: 1,',
    to: '  concurrency: 2,',
    importFrom: "'../src/modules/local_gateway.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '抽取管线：短句门槛放到 60（正常句也当太短）',
    impl: 'src/modules/pair_judge.js',
    exam: 'test/pair-judge.test.mjs',
    from: '  if (String(old.text || \'\').trim().length < 6 || String(newer.text || \'\').trim().length < 6) {',
    to: '  if (String(old.text || \'\').trim().length < 60 || String(newer.text || \'\').trim().length < 60) {',
    importFrom: "'../src/modules/pair_judge.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '冷热库：硬顶不再停（到了次数还往下切）',
    impl: 'src/modules/event_split.js',
    exam: 'scripts/check-event-batch.mjs',
    from: '      if (calls >= maxCalls) { stopped = \'cap\'; return { stop: true } }',
    to: '      if (false) { stopped = \'cap\'; return { stop: true } }',
    importFrom: "'../src/modules/event_split.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '三观引擎：一夜审议不再封顶（N_delib 失效）',
    impl: 'src/modules/sangguan/deliberate.js',
    exam: 'test/sangguan-s5.test.mjs',
    from: '    if (did.length + skipped.length >= cap) break',
    to: '    if (false) break',
    importFrom: "'../src/modules/sangguan/deliberate.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '时效：非法操作也记上一笔（操作表失效）',
    impl: 'src/modules/timeline.js',
    exam: 'test/g1-1-timeline.test.mjs',
    from: '  if (!aid || !memId || !OPSET.has(op)) return null',
    to: '  if (!aid || !memId) return null',
    importFrom: "'../src/modules/timeline.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: 'QQ桥：总闸关了仍挂段（开关失效）',
    impl: 'src/modules/qq_bridge.js',
    exam: 'test/qq-feel-prompt.test.mjs',
    from: '      if (String(paramOf(\'qq.bridge.enable\') ?? \'off\') !== \'on\') return { sections: [] }',
    to: '      if (false) return { sections: [] }',
    importFrom: "'../src/modules/qq_bridge.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '世界与人生：旧价值观表又把世界观带偏',
    impl: 'src/modules/worldview.js',
    exam: 'test/sangguan-vdef-2.test.mjs',
    from: '        .run(aid, item.key, item.weight, JSON.stringify({ items: item.evidence, habit: item.habit }), out.updated_at)',
    to: '        .run(aid, item.key, item.weight + (db.prepare(\'SELECT COUNT(*) n FROM persona_values WHERE agent_id=?\').get(aid).n ? 0.2 : 0), JSON.stringify({ items: item.evidence, habit: item.habit }), out.updated_at)',
    importFrom: "'../src/modules/worldview.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '检索工具：说法不再封顶（四种失效）',
    impl: 'src/modules/recall_tool.js',
    exam: 'test/recall-tool.test.mjs',
    from: 'const MAX_PHRASINGS = 4',
    to: 'const MAX_PHRASINGS = 40',
    importFrom: "'../src/modules/recall_tool.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '心事匣：超长也收下（120 字门失效）',
    impl: 'src/modules/heartnote.js',
    exam: 'test/heart-note.test.mjs',
    from: 'const NOTE_MAX_CHARS = 120',
    to: 'const NOTE_MAX_CHARS = 10000',
    importFrom: "'../src/modules/heartnote.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '上一句：太短也收下（短句门失效）',
    impl: 'src/modules/last_sentence.js',
    exam: 'test/presence-summary.test.mjs',
    from: '  if (n < 4) return { ok: false, reason: \'short\' }',
    to: '  if (false) return { ok: false, reason: \'short\' }',
    importFrom: "'../src/modules/last_sentence.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '语感句：「感觉」不再拦（禁词少一个）',
    impl: 'src/modules/speech_words.js',
    exam: 'test/speech-words.test.mjs',
    from: 'export const VOICE_BANNED = [\'感觉\', \'情绪\', \'情感\']',
    to: 'export const VOICE_BANNED = [\'情绪\', \'情感\']',
    importFrom: "'../src/modules/speech_words.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '关系余量：差一点也记成偏冷（门槛失效）',
    impl: 'src/modules/self_residue.js',
    exam: 'test/self-residue.test.mjs',
    from: '  if (delta <= -0.45) return \'cold\'',
    to: '  if (delta <= 0.45) return \'cold\'',
    importFrom: "'../src/modules/self_residue.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '情绪事件：开关关掉仍冒（总闸失效）',
    impl: 'src/modules/emotion_event.js',
    exam: 'test/emotion-event.test.mjs',
    from: '  if (p.enabled === false) return false',
    to: '  if (false) return false',
    importFrom: "'../src/modules/emotion_event.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '关系抽取：小区也当人（停用词少一个）',
    impl: 'src/modules/relations_extract.js',
    exam: 'test/relations-read.test.mjs',
    from: '  \'小时\', \'小心\', \'小区\', \'小事\', \'小声\', \'小米\', \'小说\', \'小组\', \'小数\', \'小孩\', \'小伙\',',
    to: '  \'小时\', \'小心\', \'小事\', \'小声\', \'小米\', \'小说\', \'小组\', \'小数\', \'小孩\', \'小伙\',',
    importFrom: "'../src/modules/relations_extract.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '会话账：谁都认成主人（主人门失效）',
    impl: 'src/modules/conversations.js',
    exam: 'test/conversations-p1.test.mjs',
    from: '  return ownerHandles(db).some((x) => bareHandle(x) === h)',
    to: '  return true',
    importFrom: "'../src/modules/conversations.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '主张状态：还没做完不再先判未完成（次序反了）',
    impl: 'src/modules/claim_state.js',
    exam: 'test/claim-state.test.mjs',
    from: '  if (PENDING.test(s)) {',
    to: '  if (false) {',
    importFrom: "'../src/modules/claim_state.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '浏览需求：一小时不再封顶（30 条失效）',
    impl: 'src/modules/browse.js',
    exam: 'test/browse-sensor.test.mjs',
    from: 'export const MAX_PER_HOUR = 30',
    to: 'export const MAX_PER_HOUR = 1000',
    importFrom: "'../src/modules/browse.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '记忆模糊：29 天也开始糊（30 天门槛失效）',
    impl: 'src/modules/memory_fade.js',
    exam: 'test/memory-fade.test.mjs',
    from: '  if (d < 30) return 0',
    to: '  if (d < 0) return 0',
    importFrom: "'../src/modules/memory_fade.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '感受快照：两秒内也不配原话（配对窗失效）',
    impl: 'src/modules/felt_snapshot.js',
    exam: 'test/felt-snapshot.test.mjs',
    from: 'const PAIR_MS = 2000',
    to: 'const PAIR_MS = 0',
    importFrom: "'../src/modules/felt_snapshot.js'",
    importTo: "'{MUTANT}'",
  },
  {
    name: '客人闸：群聊也放行（群聊门失效）',
    impl: 'src/modules/owner_gate.js',
    exam: 'test/owner-gate.test.mjs',
    from: "  if (who.kind === 'g') return { ok: false, guest: true, kind: 'group', reason: REASON_GROUP, who }",
    to: "  if (false) return { ok: false, guest: true, kind: 'group', reason: REASON_GROUP, who }",
    importFrom: "'../src/modules/owner_gate.js'",
    importTo: "'{MUTANT}'",
  },
]

let pass = 0
let fail = 0
for (let i = 0; i < CASES.length; i++) {
  const c = CASES[i]
  const implPath = path.join(root, c.impl)
  const examPath = path.join(root, c.exam)
  const implText = fs.readFileSync(implPath, 'utf8')
  const examText = fs.readFileSync(examPath, 'utf8')
  if (!implText.includes(c.from)) {
    fail++
    console.log('FAIL ' + c.name + '：变异点没找到，脚本要跟着实现更新')
    continue
  }
  const mutant = implPath.replace(/\.js$/, '.sabotage-' + i + '.js')
  let examCopy = examPath.replace(/\.test\.mjs$/, '.sabotage-' + i + '.test.mjs')
  // 考卷不叫 *.test.mjs 时，替换不会改路径。绝不能把正本当成副本删掉。
  if (examCopy === examPath) examCopy = examPath + '.sabotage-' + i + '.mjs'
  // {MUTANT}：从考卷目录出发的相对路径，给需要换单个函数来源的卷子用（比如开口从 features 拿一半名字）
  const mutantRel = path.relative(path.dirname(examPath), mutant).replace(/\\/g, '/')
  fs.writeFileSync(mutant, implText.replace(c.from, c.to))
  fs.writeFileSync(examCopy, examText.replace(c.importFrom, String(c.importTo || '').replaceAll('{MUTANT}', mutantRel)))
  try {
    const r = spawnSync(process.execPath, [examCopy], { cwd: root, encoding: 'utf8', timeout: 120000 })
    const out = String(r.stdout || '') + String(r.stderr || '')
    const redLines = (out.match(/^FAIL /gm) || []).length
    if (r.status !== 0 && redLines > 0) {
      pass++
      console.log('PASS ' + c.name + '：卷子拦住（' + redLines + ' 条红）')
    } else {
      fail++
      console.log('FAIL ' + c.name + '：卷子没拦住（exit=' + r.status + '）')
      console.log('  ' + out.trim().split('\n').slice(-3).join(' | ').slice(0, 300))
    }
  } finally {
    try { fs.unlinkSync(mutant) } catch { /* 已删 */ }
    if (examCopy !== examPath) { try { fs.unlinkSync(examCopy) } catch { /* 已删 */ } }
  }
}

console.log('\n通过 ' + pass + ' / ' + (pass + fail))
if (fail) process.exitCode = 1
