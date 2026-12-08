// W0#2 回归：补写模板行标废（不删）+ 同文去重闸 + 来源如实。
// 运行：node test/w0-backfill-marks.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { markBackfillTemplates, isTemplateRepeat, TEMPLATE_GATE } from '../src/modules/backfill_marks.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w0-marks-')), 'app.db'))
const aid = 'agt_w0_marks'
const nowIso = new Date().toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', nowIso)

const insPlan = db.prepare(`INSERT INTO plan(id,agent_id,turn_id,seq,motive,source,items_json,deferred_json,note,diff_json,submitted_at,step,closed,source_text,conversation_id,line_id,path_json,path_skip,path_from,chain_json)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
const insAfr = db.prepare(`INSERT INTO affair_rows(id,agent_id,conversation_id,day,at,text,motive,motive_why,step,step_why,kind,place,open_json)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)

const TEMPLATE = '希望对话更加有条理和清晰'
// 12 行同文模板（pln_bf_）+ 2 行同文但不足阈值的正常来源 + 1 行 live 行
for (let i = 0; i < 12; i++) insPlan.run('pln_bf_t' + i, aid, 't' + i, 1, TEMPLATE, 'user', '[]', '[]', '补写', '{}', nowIso, 0, 1, '', 'c1', null, null, '', null, null)
insPlan.run('pln_bf_ok1', aid, 't90', 1, '把 event_state 和 turn_bridge 建好', 'user', '[]', '[]', '补写', '{}', nowIso, 0, 1, '', 'c1', null, null, '', null, null)
insPlan.run('pln_live1', aid, 't91', 1, '正常的这一版动机', 'user', '[]', '[]', '', '{}', nowIso, 0, 1, '', 'c1', null, null, '', null, null)
for (let i = 0; i < 12; i++) insAfr.run('afr_bf_t' + i, aid, 'c1', '2026-12-01', nowIso, '· 最近几轮我只使用了工具，没有进行对话。', '', '', '', '', 'backfill', '', '[]')
insAfr.run('afr_live1', aid, 'c1', '2026-12-01', nowIso, '· 真的干了一件事', '', '', '', '', '', '', '[]')

// 1. 标废：只动补写行，live 行不碰；行不删
{
  const r = markBackfillTemplates(db, { markN: 10 })
  const planTpl = db.prepare("SELECT COUNT(*) n FROM plan WHERE id LIKE 'pln_bf_%' AND source='backfill-template'").get().n
  const planBf = db.prepare("SELECT COUNT(*) n FROM plan WHERE id LIKE 'pln_bf_%' AND source='backfill'").get().n
  const live = db.prepare("SELECT source FROM plan WHERE id='pln_live1'").get()
  const afrTpl = db.prepare("SELECT COUNT(*) n FROM affair_rows WHERE id LIKE 'afr_bf_%' AND kind='backfill-template'").get().n
  const afrLive = db.prepare("SELECT kind FROM affair_rows WHERE id='afr_live1'").get()
  check('plan 模板组整组标废（12 行）', planTpl === 12 && r.planGroups === 1, { planTpl, r })
  check('plan 其余补写行来源如实为 backfill', planBf === 1 && r.planSource === 1, { planBf, r })
  check('live 行没被碰', live && live.source === 'user', live)
  check('affair 模板组标废（12 行）', afrTpl === 12 && r.affairGroups === 1, afrTpl)
  check('affair live 行没被碰', afrLive && (afrLive.kind === '' || afrLive.kind == null), afrLive)
  check('标废不删行', db.prepare('SELECT COUNT(*) n FROM plan').get().n === 14, db.prepare('SELECT COUNT(*) n FROM plan').get().n)
}

// 2. 闸：同句已 ≥3 次拦下；新句放行；非法 kind 抛错
{
  check('同句到阈值 → 闸拦住 plan', isTemplateRepeat(db, 'plan', TEMPLATE) === true)
  check('同句到阈值 → 闸拦住 affair', isTemplateRepeat(db, 'affair', '· 最近几轮我只使用了工具，没有进行对话。') === true)
  check('新句不误拦', isTemplateRepeat(db, 'plan', '一句从没出现过的话') === false)
  let threw = false
  try { isTemplateRepeat(db, 'plna', 'x') } catch { threw = true }
  check('非法 kind 抛错（不静默查错表）', threw)
}

// 3. 阈值可调：markN 高过组大小时不标
{
  const db2 = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w0-marks2-')), 'app.db'))
  db2.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
    .run('agt2', '小测2', 'daily', 'active', nowIso)
  db2.prepare(`INSERT INTO plan(id,agent_id,turn_id,seq,motive,source,items_json,deferred_json,note,diff_json,submitted_at,step,closed,source_text,conversation_id,line_id,path_json,path_skip,path_from,chain_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('pln_bf_x1', 'agt2', 't1', 1, '同一句', 'user', '[]', '[]', '', '{}', nowIso, 0, 1, '', 'c1', null, null, '', null, null)
  const r2 = markBackfillTemplates(db2, { markN: 10 })
  check('markN 可调：组小于阈值不标', r2.planGroups === 0 && r2.planSource === 1, r2)
  db2.close()
}

db.close()
console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
