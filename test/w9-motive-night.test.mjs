// W9：夜间动机步（shadow）回归，2026-12-11。
// 运行：node test/w9-motive-night.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { getParam } from '../src/kernel.js'
import { motiveMode } from '../src/modules/motive_tree.js'
import { runMotiveNight, pickBranch, sentenceSim, spreadOf } from '../src/modules/motive_night.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w9-motive-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_w9_motive'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'W9', 'daily', 'active', now())

const setFlag = (k, v) => db.prepare("INSERT INTO flags(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, String(v))
// 真库这列是后加的（affect_v4_shadow ALTER）；夹具表结构旧，补上。
try { db.prepare('ALTER TABLE affair_rows ADD COLUMN event_id TEXT').run() } catch { /* 已有 */ }
const day = '2026-12-09'

// 假向量：A 组、B 组、其他
const vecOf = (t) => {
  if (t.includes('A')) return [1, 0.1, 0]
  if (t.includes('B')) return [0.1, 1, 0]
  return [0, 0, 1]
}
const fakeEmbed = async (texts) => texts.map(vecOf)
// 名字跟着组走：A 组「整理记忆」、B 组「出门散步」，免得名字像把不相干的块拉挂。
const fakeName = async (req) => {
  const t = String((req && req.text) || '')
  const name = t.includes('B') ? '出门散步' : '整理记忆'
  return { text: JSON.stringify({ name, motive: '一句话' }) }
}

const addAffair = (id, at, motive) => db.prepare(
  `INSERT INTO affair_rows(id,agent_id,conversation_id,day,at,text,motive,motive_why,step,step_why,kind,place,open_json,event_id)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`,
).run(id, aid, 's1', day, at, '· ' + motive, motive, 'w', 's', 'sw', '', '', '[]')
const addPlan = (id, turn, at, motive) => db.prepare(
  `INSERT INTO plan(id,agent_id,conversation_id,turn_id,seq,motive,submitted_at) VALUES(?,?,?,?,?,?,?)`,
).run(id, aid, 's1', turn, 1, motive, at)

const blocks = () => db.prepare('SELECT * FROM motive_blocks WHERE agent_id=?').all(aid)
const leaves = () => db.prepare('SELECT * FROM motive_leaves WHERE agent_id=?').all(aid)
const branches = () => db.prepare('SELECT * FROM motive_branches WHERE agent_id=?').all(aid)
const runs = (step) => db.prepare('SELECT * FROM pipeline_runs WHERE agent_id=? AND step=?').all(aid, step)

// 1. 默认 off：整步跳过，不调模型
{
  let called = 0
  const spy = async (t) => { called++; return fakeEmbed(t) }
  const r = await runMotiveNight(db, aid, day, { embed: spy, nameChat: fakeName })
  check('off -> skipped off', r.ok === true && r.skipped === 'off', r)
  check('off -> no model call', called === 0, called)
  check('off -> no rows', blocks().length === 0)
}

// 2. shadow 跑：6 条 A 句，预置一根同名枝 -> 应挂上、写块与叶、记账
{
  setFlag('motive.four', 'shadow')
  db.prepare(`INSERT INTO motive_branches(id,agent_id,trunk_id,name,source,created_at,last_at,days,leaf_count,status) VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .run('br_A', aid, 'trunk_memory', '整理记忆', 'nightly', now(), now(), 1, 2, 'open')
  for (let i = 0; i < 2; i++) {
    db.prepare(`INSERT INTO motive_leaves(id,agent_id,branch_id,day,kind,text,at,created_at,source,vec) VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run('ml_old_' + i, aid, 'br_A', '2026-12-08', 'motive', '旧记忆A' + i, '2026-12-08T10:00:00.000Z', now(), 'live', JSON.stringify([1, 0.1, 0]))
  }
  for (let i = 0; i < 6; i++) addAffair('afr_a' + i, day + 'T10:0' + i + ':00.000Z', '整理记忆A' + i)
  addPlan('pl_1', 't1', day + 'T10:00:00.000Z', '整理记忆A1')
  const r = await runMotiveNight(db, aid, day, { embed: fakeEmbed, nameChat: fakeName })
  check('shadow -> ok', r.ok === true, r)
  check('shadow -> blocks written', blocks().length === r.blocks && r.blocks >= 1, [r.blocks, blocks().length])
  check('shadow -> leaves written = items', leaves().filter((l) => l.day === day).length === 6, leaves().filter((l) => l.day === day).length)
  check('shadow -> leaf source live', leaves().every((l) => l.source === 'live'))
  check('shadow -> branch row exists', runs('motive-night').some((x) => x.ok === 1), runs('motive-night'))
  const onA = leaves().filter((l) => l.branch_id === 'br_A').length
  check('shadow -> at least one leaf branched to br_A', onA >= 1, { onA, all: leaves().map((l) => l.branch_id) })
  check('shadow -> vec.dim flag written', !!db.prepare("SELECT value FROM flags WHERE key='motive.vec.dim'").get())
  const leafWithTurn = leaves().find((l) => l.turn_id)
  check('shadow -> leaf carries turn_id', !!leafWithTurn, leafWithTurn && leafWithTurn.turn_id)
  const runEv = db.prepare("SELECT COUNT(*) n FROM events WHERE type='motive.nightly.run' AND agent_id=?").get(aid).n
  check('shadow -> run event written', runEv >= 1, runEv)
}

// 3. 同日重跑：已记账 -> skipped done
{
  let called = 0
  const spy = async (t) => { called++; return fakeEmbed(t) }
  const r = await runMotiveNight(db, aid, day, { embed: spy, nameChat: fakeName })
  check('same day -> skipped done', r.skipped === 'done', r)
  check('same day -> no model call', called === 0, called)
}

// 4. 新一天 B 句：与 A 枝不像 -> 新立一根枝
{
  const day2 = '2026-12-10'
  for (let i = 0; i < 3; i++) {
    db.prepare(`INSERT INTO affair_rows(id,agent_id,conversation_id,day,at,text,motive,motive_why,step,step_why,kind,place,open_json,event_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`).run('afr_b' + i, aid, 's1', day2, day2 + 'T11:0' + i + ':00.000Z', '· B', '出门散步B' + i, 'w', 's', 'sw', '', '', '[]')
  }
  const before = branches().length
  const r = await runMotiveNight(db, aid, day2, { embed: fakeEmbed, nameChat: fakeName })
  check('new day -> ok', r.ok === true, r)
  check('new day -> branch count grows (new branch)', branches().length > before, [before, branches().length])
}

// 5. 失败：embed 抛错 -> failed 记账 + 事件，不崩
{
  const day3 = '2026-12-11'
  db.prepare(`INSERT INTO affair_rows(id,agent_id,conversation_id,day,at,text,motive,motive_why,step,step_why,kind,place,open_json,event_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`).run('afr_c0', aid, 's1', day3, day3 + 'T10:00:00.000Z', '· C', '整理记忆C', 'w', 's', 'sw', '', '', '[]')
  const r = await runMotiveNight(db, aid, day3, { embed: async () => { throw new Error('local not running') }, nameChat: fakeName })
  check('embed error -> ok false', r.ok === false, r)
  check('embed error -> failed row', runs('motive-night').some((x) => x.ok === 0), runs('motive-night'))
  const ev = db.prepare("SELECT COUNT(*) n FROM events WHERE type='motive.nightly.fail' AND agent_id=?").get(aid).n
  check('embed error -> event row', ev >= 1, ev)
}

// 6. 纯函数：句子像/散度/选枝 margin
{
  const s = sentenceSim([[1, 0, 0]], [[1, 0, 0], [0, 1, 0]])
  check('sentenceSim takes min of both directions', Math.abs(s - 0.5) < 1e-9, s)
  check('spreadOf same dir -> 1', Math.abs(spreadOf([[1, 0, 0], [1, 0, 0]]) - 1) < 1e-9)
  const trunks = [{ id: 't', name: '记忆' }]
  const b1 = { id: 'x', trunk_id: 't', name: '整理', leafVecs: [[1, 0, 0]] }
  const b2 = { id: 'y', trunk_id: 't', name: '整理', leafVecs: [[1, 0.01, 0]] }
  const near = pickBranch({ blockVecs: [[1, 0, 0]], blockName: '整理', branches: [b1, b2], trunks, opt: { enforceMargin: true } })
  check('margin too close -> misc (when enforced)', near.kind === 'misc', near.kind)
  const loose = pickBranch({ blockVecs: [[1, 0, 0]], blockName: '整理', branches: [b1, b2], trunks, opt: { enforceMargin: false } })
  check('margin only observed by default -> branch', loose.kind === 'branch', loose.kind)
}

// 7. 设置页和夜里读同一档：没写过认 flags；写过以设置为准
{
  check('unset param follows flag shadow', motiveMode(db, aid) === 'shadow' && getParam(db, aid, 'motive.four') === 'shadow')
  db.prepare(`INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
    .run(aid, 'motive.four', JSON.stringify('off'), now())
  check('saved off beats flag shadow', motiveMode(db, aid) === 'off' && getParam(db, aid, 'motive.four') === 'off')
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
