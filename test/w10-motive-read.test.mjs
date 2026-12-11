// W10：动机读口「这一阵」回归，2026-12-11。
// 口径：不常驻；只「点到」或「真变」才出一行；一天最多一次；0 模型。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { pickMotiveLine, bigramCover, gramsHit, cutTo } from '../src/modules/motive_read.js'
import { buildInjection } from '../src/modules/injection.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w10-read-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_w10_read'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'W10', 'daily', 'active', now())

const setFlag = (k, v) => db.prepare("INSERT INTO flags(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, String(v))
const setParam = (k, v) => db.prepare("INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").run(aid, k, JSON.stringify(v), now())
const day = '2026-12-09'
const day2 = '2026-12-10'
const day3 = '2026-12-11'
const yday = '2026-12-08'

const iso = (day, h) => day + 'T' + (h || '10') + ':00:00.000Z'
const addBranch = (id, name, { created = yday, last = null, sealed = null, trunk = 'trunk_memory' } = {}) => db.prepare(
  `INSERT INTO motive_branches(id,agent_id,trunk_id,name,source,created_at,last_at,days,leaf_count,status,sealed_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
).run(id, aid, trunk, name, 'nightly', iso(created), last || new Date().toISOString(), 3, 2, 'open', sealed)
const addLeaf = (id, branch, text, d = day, at = null) => db.prepare(
  `INSERT INTO motive_leaves(id,agent_id,branch_id,day,kind,text,at,created_at,source) VALUES(?,?,?,?,?,?,?,?,?)`,
).run(id, aid, branch, d, 'motive', text, at || iso(d), now(), 'live')

addBranch('br_a', '整理动机库')
addLeaf('ml_a1', 'br_a', '整理动机库的数据')
addLeaf('ml_a2', 'br_a', '把动机库的切块做完')
addBranch('br_b', '学做视频', { trunk: 'trunk_life' })
addLeaf('ml_b1', 'br_b', '想学做视频')

// 1. off：直接 null
{
  const r = pickMotiveLine(db, aid, day, { query: '动机库那套' })
  check('off -> null', r === null, r)
}

// 2. shadow + 不相关：不触发
{
  setFlag('motive.four', 'shadow')
  const r = pickMotiveLine(db, aid, day, { query: '今天天气不错' })
  check('not hit -> null (不常驻)', r === null, r)
}

// 3. shadow + 点到：出「这一阵：整理动机库」；shadow 不进提示词；一条事件
{
  setParam('motive.four.read', 'off')
  const r = pickMotiveLine(db, aid, day, { query: '动机库那套' })
  check('hit -> line', !!r && r.trigger === 'hit', r)
  check('hit -> prefix', !!r && r.line.startsWith('这一阵：整理动机库'), r && r.line)
  check('hit -> <=25 chars', !!r && r.line.length <= 25, r && r.line.length)
  check('shadow -> enabled false', !!r && r.enabled === false, r && r.enabled)
  const ev = db.prepare("SELECT COUNT(*) n FROM events WHERE type='motive.read' AND agent_id=?").get(aid).n
  check('hit -> event written', ev === 1, ev)
}

// 4. 冷却：同一根枝当天再调不会出
{
  const r = pickMotiveLine(db, aid, day, { query: '动机库那套' })
  check('same day -> cooled down', r === null, r)
}

// 4b. 同一天、不同枝：各自能出一次（冷却按枝，不按天）
{
  const r = pickMotiveLine(db, aid, day, { query: '学做视频' })
  check('same day -> other branch still allowed', !!r && r.branch === 'br_b', r)
}

// 5. 变化触发：新枝（created_at 当天），query 不相关 -> 「新枝：」
{
  setParam('motive.four.read', 'on')
  addBranch('br_new', '新方向测试', { created: day2, last: new Date().toISOString(), trunk: 'trunk_life' })
  const r = pickMotiveLine(db, aid, day2, { query: '今天天气不错' })
  check('change -> line', !!r && r.trigger === 'change', r)
  check('change -> 新枝 prefix', !!r && r.line.startsWith('新枝：'), r && r.line)
  check('on -> enabled true', !!r && r.enabled === true, r && r.enabled)
}

// 6. 旧枝（14 天没动）不显示
{
  addBranch('br_old', '很久以前的事', { created: '2026-11-01', last: '2026-11-01T10:00:00.000Z', trunk: 'trunk_life' })
  const r = pickMotiveLine(db, aid, day3, { query: '很久以前的事' })
  check('stale branch filtered', r === null, r)
}

// 7. 注入接线：on 时 buildInjection 文本里带这一行
{
  setParam('motive.four.read', 'on')
  const inj = buildInjection(db, aid, { text: '动机库那套', budget: 100 }, 'web')
  check('injection carries motive line', String(inj.text || '').includes('这一阵：整理动机库'), inj.text)
}

// 8. 纯函数
{
  check('bigramCover name covered', Math.abs(bigramCover('动机库那套', '整理动机库') - 0.5) < 1e-9, bigramCover('动机库那套', '整理动机库'))
  check('gramsHit >= 1', gramsHit('动机库', '整理动机库的数据') >= 1, gramsHit('动机库', '整理动机库的数据'))
  check('cutTo caps length', cutTo('一二三四五六七八九十', 5).length === 5)
}

// 9. 设置写成 off 之后，flags 里的 shadow 不再出这一行
{
  setParam('motive.four', 'off')
  const r = pickMotiveLine(db, aid, '2026-12-20', { query: '动机库那套' })
  check('param off beats flag', r === null, r)
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
