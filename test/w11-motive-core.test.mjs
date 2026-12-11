// W11：精髓落地（P2 边表 / P3 封口 / P4 两行与 plan.line / P5 锚 / P8 只读树），2026-12-11。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { runMotiveNight, sealIdleBranches, anchorOk } from '../src/modules/motive_night.js'
import { pickMotiveLine, parentOf, motiveTreeView, cutTo } from '../src/modules/motive_read.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w11-core-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_w11_core'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'W11', 'daily', 'active', now())
try { db.prepare('ALTER TABLE affair_rows ADD COLUMN event_id TEXT').run() } catch { /* 已有 */ }

const day = '2026-12-11'
const setFlag = (k, v) => db.prepare("INSERT INTO flags(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, String(v))
const setParam = (k, v) => db.prepare("INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").run(aid, k, JSON.stringify(v), now())
const iso = (d, h = '10') => d + 'T' + h + ':00:00.000Z'

const addBranch = (id, name, { created = '2026-12-10', last = new Date().toISOString(), trunk = 'trunk_memory' } = {}) => db.prepare(
  `INSERT INTO motive_branches(id,agent_id,trunk_id,name,source,created_at,last_at,days,leaf_count,status) VALUES(?,?,?,?,?,?,?,?,?,?)`,
).run(id, aid, trunk, name, 'nightly', iso(created), last, 2, 2, 'open')
const addLeaf = (id, branch, text, d = day) => db.prepare(
  `INSERT INTO motive_leaves(id,agent_id,branch_id,day,kind,text,at,created_at,source) VALUES(?,?,?,?,?,?,?,?,?)`,
).run(id, aid, branch, d, 'motive', text, iso(d), now(), 'live')
const addEdge = (child, parent, kind = 'main') => db.prepare(
  `INSERT OR IGNORE INTO motive_branch_edges(child_id,parent_id,kind,created_at) VALUES(?,?,?,?)`,
).run(child, parent, kind, now())

addBranch('br_a', '整理动机库')
addLeaf('ml_a1', 'br_a', '整理动机库的数据')
addBranch('br_parent', '记忆系统', { trunk: 'trunk_memory' })
addBranch('br_b', '学做视频', { trunk: 'trunk_life' })
addLeaf('ml_b1', 'br_b', '想学做视频')

// P5：锚校验
{
  db.prepare(`INSERT INTO affair_rows(id,agent_id,conversation_id,day,at,text,motive,motive_why,step,step_why,kind,place,open_json,event_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`).run('afr_1', aid, 's1', day, iso(day), '· 整理动机库', '整理动机库', 'w', 's', 'sw', '', '', '[]')
  db.prepare(`INSERT INTO chat_turns(id,agent_id,turn_id,conversation_id,role,text,created_at,mode) VALUES(?,?,?,?,?,?,?,?)`)
    .run('ct_1', aid, 'turn_x', 's1', 'user', '整理动机库', iso(day), 'daily')
  const okA = anchorOk(db, aid, day, { affairRowId: 'afr_1' })
  check('anchor: affair ok', okA.ok && okA.via === 'affair', okA)
  const okT = anchorOk(db, aid, day, { turnId: 'turn_x' })
  check('anchor: turn ok', okT.ok && okT.via === 'turn', okT)
  const no = anchorOk(db, aid, day, { affairRowId: 'afr_missing', turnId: 'turn_missing' })
  check('anchor: none -> reject', no.ok === false, no)
}

// P3：封口（14 天没新叶）
{
  addBranch('br_old', '很久以前的事', { created: '2026-11-01', last: '2026-11-01T10:00:00.000Z', trunk: 'trunk_life' })
  const n = sealIdleBranches(db, aid, day)
  const got = db.prepare('SELECT sealed_at FROM motive_branches WHERE id=?').get('br_old')
  check('seal: old branch sealed', n >= 1 && !!got.sealed_at, { n, got })
  const fresh = db.prepare('SELECT sealed_at FROM motive_branches WHERE id=?').get('br_a')
  check('seal: fresh branch not sealed', fresh.sealed_at === null, fresh)
}

// P4：plan.line 优先 + 两行
{
  setFlag('motive.four', 'shadow')
  setParam('motive.four.read', 'on')
  db.prepare('INSERT INTO plan(id,agent_id,conversation_id,turn_id,seq,motive,submitted_at,line_id) VALUES(?,?,?,?,?,?,?,?)')
    .run('pl_1', aid, 's1', 'turn_x', 1, '整理动机库', iso(day), 'br_a')
  const r = pickMotiveLine(db, aid, day, { query: '今天天气不错' })
  check('plan.line -> picks that branch even without query hit', !!r && r.branch === 'br_a' && r.planLine === 'br_a', r)
  // 同枝当天已出，换一天测两行
  const d2 = '2026-12-12'
  db.prepare('UPDATE plan SET submitted_at=? WHERE id=?').run(iso(d2), 'pl_1')
  addEdge('br_a', 'br_parent')
  setFlag('motive.read.twoLine', 'on')
  const r2 = pickMotiveLine(db, aid, d2, { query: '今天天气不错' })
  check('twoLine -> 现在/往上', !!r2 && r2.line.includes('现在：整理动机库') && r2.line.includes('往上：记忆系统'), r2 && r2.line)
  check('twoLine -> parent one hop', r2.parent === '记忆系统', r2 && r2.parent)
}

// P2：边表 main/side 并存
{
  addEdge('br_a', 'br_b', 'side')
  const rows = db.prepare("SELECT kind FROM motive_branch_edges WHERE child_id='br_a' ORDER BY kind").all()
  check('edges: main + side coexist', rows.map((x) => x.kind).join(',') === 'main,side', rows)
  check('parentOf returns main parent name', parentOf(db, aid, 'br_a') === '记忆系统', parentOf(db, aid, 'br_a'))
}

// P8：只读树视图
{
  const before = db.prepare('SELECT COUNT(*) n FROM motive_branches WHERE agent_id=?').get(aid).n
  const v = motiveTreeView(db, aid, { days: 30 })
  check('tree: root', v.root === '能作为我自己继续存在', v.root)
  check('tree: trunks with branches', v.trunks.some((t) => t.branches.some((b) => b.id === 'br_a')), 'no br_a')
  const br = v.trunks.flatMap((t) => t.branches).find((b) => b.id === 'br_a')
  check('tree: branch has leaves', !!br && br.leaves.length >= 1, br)
  check('tree: read-only (row count unchanged)', db.prepare('SELECT COUNT(*) n FROM motive_branches WHERE agent_id=?').get(aid).n === before)
}

// 收口：cutTo 仍守长度
check('cutTo caps', cutTo('一二三四五六七八九十', 5).length === 5)

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
