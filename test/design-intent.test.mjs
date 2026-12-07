/**
 * 动机库上推链的设计断言（2026-12-02）
 * 规则来自 docs/功能/7-记忆统一-v2-主线/设计-动机分层与分桶-2026-11-30.md。
 * 运行：node test/design-intent.test.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { landPathCore } from '../src/modules/intent.js'
import { guardTier } from '../src/modules/intent_tier.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-design-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_design'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '设计', 'daily', 'active', now())

// ---- guardTier：2026-12-03 主人定「不要降级不降级：判官只判过不过、只能打回」
// 它现在不改档——判官给什么就是什么。
{
  const cases = [
    '让下一个我能接上这个我',
    '能作为我自己继续存在',
    '伦理层要靠判层改',
    '把我从示范上拽下来',
  ]
  let ok = 0
  for (const t of cases) if (guardTier(t, 'ethical') === 'ethical') ok++
  check('判官判什么就是什么（不再改档）', ok === cases.length, ok + '/' + cases.length)
}

// ---- landPathCore：档序与三档齐
function tryLand(segs, tiers) {
  try {
    db.exec('BEGIN')
    landPathCore(db, aid, { hang: true, segs, tiers })
    db.exec('COMMIT')
    return null
  } catch (e) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    return String((e && e.message) || e)
  }
}

const rootSeg = { text: '能作为我自己继续存在', pick: 'root' }
const e1 = tryLand(
  [{ text: 'T物理一', pick: 'child' }, { text: 'T心理一', pick: 'child' }, { text: 'T伦理一', pick: 'child' }, rootSeg],
  ['ethical', 'psychological', 'physical'],
)
check('物理→心理→伦理→根 能过', e1 === null, e1)

const e2 = tryLand(
  [{ text: 'T物理二', pick: 'child' }, { text: 'T物理三', pick: 'child' }, { text: 'T物理四', pick: 'child' }, { text: '能作为我自己继续存在', pick: 'root' }],
  ['physical', 'physical', 'physical'],
)
check('全物理挂根被拒 tier-incomplete', e2 === 'tier-incomplete', e2)

const e3 = tryLand(
  [{ text: 'T跳伦理', pick: 'child' }, { text: 'T物理一', pick: 'child' }],
  ['ethical', 'physical'],
)
check('交界跨两档被拒 tier-jump', e3 === 'tier-jump', e3)

const e4 = tryLand(
  [{ text: 'T心理二', pick: 'child' }, { text: 'T物理一', pick: 'child' }],
  ['psychological', 'physical'],
)
check('交界上一档能过', e4 === null, e4)

const tierRoot = db.prepare("SELECT tier FROM intent WHERE agent_id=? AND anchor='root'").get(aid)
check('根永远不带档', !tierRoot || !tierRoot.tier, tierRoot)

const tierPsych = db.prepare('SELECT tier FROM intent WHERE agent_id=? AND text=?').get(aid, 'T心理一')
check('新段落库带档', tierPsych && tierPsych.tier === 'psychological', tierPsych)

console.log(`\n通过 ${pass} / ${pass + fail}`)
if (fail) process.exitCode = 1
