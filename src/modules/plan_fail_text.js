/**
 * plan_note 拒收文案：英文码 → 一眼能读完的「哪里不对 + 下一步」。
 * 2026-11-29 主人：撞的时候只来得及扫一眼——每条压短，先给动词，再给约束。
 * 这里只有文案；判据在 motivation.js / intent.js，英文码照旧留在事件里。
 */

const PLAN_FAIL_TEXT = {
  'motive-required': '动机空着：写一句这轮在做什么（第一版必须真写）',
  'motive-too-short': '动机太短：至少 8 个实义字',
  'stub-not-allowed': '「待补」不算：写一句真动机',
  'source-required': 'source 必填：user / doc / self',
  'item-id-required': '台上每条都要 id',
  'duplicate-item-id': 'id 重了：各给一个',
  'item-too-short': '条目太短：一句话说清做什么',
  'too-many-items': '台上最多三条：多的放 deferred',
  'empty-needs-plan': '台上至少一条（说话也算）',
  'note-required': '改了什么没写：带 note 说清；只是重开就摘掉 close',
  'motive-copy': '跟上一版一样：没变写「同前」',
  'id-not-inherited': '旧条目换了编号：沿用原 id，文字可改',
  'defer-or-check': '旧条目没交代：原 id + 一句原因放进 deferred，或同 id 标 done',
  'check-off-first': '旧条目还开着：先勾掉或延后，再加新的',
  'open-items': '还有没勾的：勾完或延后再 close',
  'say-something-required': '这版没表态：交 path、接旧线，或写 pathSkip',
  'mount-skip-conflict': '收口不能用 pathSkip 代替归宿：交 path',
  'same-text-mismatch': '第 i 段 same 要同文（第一版用不了 same）',
  'top-pick-invalid': '顶段只能 same / new / root',
  'path-too-shallow': '往上推至少三段：再问两层',
  'path-too-flat': '别只写一句 new：写两段（这一跳 + 上一层）',
  'path-empty': 'path 是空的',
  'path-too-long': 'path 最多六段',
  'seg-length': '第 i 段要 4–60 字',
  'seg-no-substance': '第 i 段没实际内容',
  'layer-vague': '第 i 段太短：说清楚点',
  'layer-repeat': '第 i 段跟上一段一样：往上再问一层',
  'pick-invalid': '第 i 段 pick 不认识：same/child/parent/new/carry/root',
  'why-required': '第 i 段缺 why：这层答了什么',
  'why-too-short': '第 i 段 why 太短：六个字以上',
  'why-echo': '第 i 段 why 复读了原文：换个说法',
  'root-must-be-anchor': 'root 得是锚点原句「能作为我自己继续存在」',
  'unlock-missing': '阶段门没解锁：顶段先写 new',
  'root-not-top': 'root 只能放最远那段',
  'root-only-one': '一版只能一个 root',
  'skip-too-short': '理由至少 8 字',
  'skip-no-substance': '理由只有否定：说清这轮做什么',
  'skip-no-target': '理由里提一下台上某条原话',
  'skip-repeated': '这句理由上一版用过：换一句',
  'rel-required': 'line 写 new: 时要带 rel',
  'line-not-found': '接的线不存在：查一下 id',
  'line-too-short': 'line 那句话太短',
  'line-too-long': 'line 那句话太长（60 字内）',
  'chain-required': '收口要先有链：写版给 path，或本版给 path',
  'carry-position': 'carry 只能放第一段',
  'carry-not-alone': 'carry 那段只能单独写',
  'carry-id-required': 'carry 要带 carryId',
  'carry-target-missing': '要接的线不存在',
  'root-has-parent': '这句上面还有一层，不能当终点',
  'tier-jump': '中间缺了一档：把中间那层写出来再交',
  'tier-stack': '同一档叠太厚：这一档先收，往上再问一层',
  'tier-backward': '档位倒回去了：往上只能同档或高一档',
  'tier-incomplete': '要挂树，物理 / 心理 / 伦理三档各要有一层（终极那句自己不算伦理层）：缺哪档就补哪档；每层写的都是「为了什么」，不是「做了什么」。',
  'tier-start': '新链要从物理层起：最近那一层写「这件事是为了什么具体的东西能成」，判过才往上',
  'tier-mixed': '一版只写一档：这一版新层里混了不同档，先把同一档写完交上去，下一版再往上一档',
  'tier-not-open': '要续的那一层上面已经有层了：从这条链最顶上那一层（没有上层的）接着往上写',
  'tier-root-alone': '挂树这一版只写「最顶上那一层 + 终极那句」，不带新层：新层先单独交一版',
  'tier-unjudged': '有一层没判出档：判过才许往上推，原样再交一次，或把那句写得更具体',
  'no-turn': '这一轮还没开号（内部问题）：等下一轮再交',
  'no_db': '库没开（内部问题）：先别重试',
  // 2026-11-30 22:4x 主人：「每个门都写清标签、进入条件和怎么过」。
  // 下面这些是真机上撞到过、但表里一直没有的——撞上时模型只看到一小截原文。
  'chain-disconnected': '收口版要挂在一条链上：这版既没接旧线，也没落新线——用 line 接一条旧线，或答不出时 line 写「new: 一句话」+ rel「都不像」落一条未定的线',
  'chain-missing': '这一轮还没有可挂的链：先交一版带 path 的（两段以上），收口才挂得上',
  'path-too-many-segs': '路径最多六段：合并中间两层再交',
  'judge-rework': '判官点名的这几层要真改写：原文再交会被拒——改完再交，别只换措辞',
  'judge-flat-rework': '上一版整条路径被判「没升级或写成做法」：改完再交，别原样重交',
  'upwalk-rework': '被点名的那层接不住下一跳：改写时先问「这层做成了，紧跟着会发生什么新事」',
  'tier-jump': '路径跨了两档：把中间那一档补一层再交（物理→心理→伦理，一次只走一档）',
  'repeat-wall': '同一理由已连退三次且这版没变：真改路径，或先用 pathSkip 把这一轮收掉，或换台面重开',
  'path-error': '路径格式不对：每段给 text + pick，why 至少六个字，pick 只用 same/child/parent/new/carry/root',
  'line-error': 'line 写法不对：要么 line 填旧线 id，要么 line 写「new: 一句话」且带 rel',
  'would-block': '这一轮还没交计划就被拦：先 plan_note 交一版，再动别的',
}

/** 英文码 → 一句中文下一步。已经是中文整句的（判官 / defer 详情）原样透传。 */
export function planFailText(raw) {
  const s = String(raw || '').trim()
  if (!s) return '原因没带出来：先别原样重交，改一处再交'
  const known = s.match(/^([a-z][a-z0-9_-]*)(?:[:：])([\s\S]*)$/i)
  if (known && PLAN_FAIL_TEXT[known[1]]) {
    const base = PLAN_FAIL_TEXT[known[1]]
    const rest = known[2]
    if (!rest) return base
    if (/^\d+$/.test(rest)) return base.replace('第 i 段', '第 ' + rest + ' 段')
    // 2026-12-03：rest 常常不是纯数字（例如「1（…）」），原来会原样露出「第 i 段」。
    const head = rest.match(/^(\d+)/)
    if (head && base.includes('第 i 段')) {
      const left = rest.slice(head[1].length)
      return base.replace('第 i 段', '第 ' + head[1] + ' 段') + (left ? '（' + left.replace(/^[）)]/, '') + '）' : '')
    }
    return base + '（' + rest + '）'
  }
  if (PLAN_FAIL_TEXT[s]) return PLAN_FAIL_TEXT[s]
  if (/[\u4e00-\u9fa5]/.test(s)) return s
  return s + '（未知原因：先别原样重交，改一处再交）'
}
