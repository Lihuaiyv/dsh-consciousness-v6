// 三个逐层判官（2026-12-03）：物理/心理/伦理各自一个，只答「是/不是」+ 一句为什么不是。
let pass = 0
const check = (name, ok, detail) => {
  if (ok) { pass++; console.log('PASS ' + name) } else { console.log('FAIL ' + name + ' ' + JSON.stringify(detail || {}).slice(0, 200)); process.exitCode = 1 }
}

import { judgeIsTier, TIER_JUDGE_BRIEF } from '../src/modules/intent_tier.js'

let seen = null
const yes = await judgeIsTier({
  complete: (req) => { seen = req; return '是\n理由：说的是几点做了什么' },
  text: '上午把门修好了',
  tier: 'physical',
})
check('答「是」：判过', yes.ok === true && yes.yes === true, yes)
check('问题里写明了这一层的判据', String(seen && seen.text).includes('物理层') && String(seen.text).includes('上午把门修好了'), seen && seen.text)

const no = await judgeIsTier({
  complete: () => '不是\n理由：说的是这一周一直在做的事',
  text: '这一周我一直在想这件事',
  tier: 'ethical',
})
check('答「不是」：打回', no.ok === true && no.yes === false, no)
check('打回时带着「为什么不是」', String(no.why).length > 0 && String(no.why).includes('一周'), no)

const bad = await judgeIsTier({ complete: () => '不知道', text: '随便一句', tier: 'physical' })
check('答得不清楚：不算过', bad.ok === false || bad.yes === false, bad)

const unk = await judgeIsTier({ complete: () => '是', text: '一句', tier: 'nowhere' })
check('不认识的层：直接不收', unk.ok === false, unk)

check('三层各有自己的判据', Object.keys(TIER_JUDGE_BRIEF).length === 3, Object.keys(TIER_JUDGE_BRIEF))

console.log('\n通过 ' + pass + ' 项')
