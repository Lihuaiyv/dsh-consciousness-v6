// W1-1 回归：联想出口字段对齐（pickReadLine 交 title/story/score），captureTurn 形参不再遮蔽 event()。
// 运行：node test/w1-read-exit.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { pickReadLine } from '../src/modules/read_port.js'
import { webSelfRecallLine } from '../src/features.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

// 1) 源码层：captureTurn 的形参不能叫 event（会把导入的 event() 遮蔽掉）
const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
check('captureTurn 形参不再叫 event', src.includes('function captureTurn(db, aid, session, ev)') && !src.includes('function captureTurn(db, aid, session, event)'))
check('函数体读 ev', src.includes('readEvent(ev)'))

// 2) 行为层：造一条待联想事件，pickReadLine 要交全字段
const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w1-')), 'app.db'))
const aid = 'agt_w1'
const old = new Date(Date.now() - 2 * 24 * 3600e3).toISOString()
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, '小测', 'daily', 'active', old)
db.prepare(`INSERT INTO cold_events
  (id,agent_id,title,story,who,start_at,end_at,turn_ids,quotes,cues,status,weight,quality,cut_rev,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('cev_w1', aid, '那口双层麦辣鸡', '晚上吃了双层麦辣鸡，酱多了点。', '主人', old, old, '["t1"]', '["x"]', '["双层麦辣鸡"]', '过去了', 0.5, 'model', 1, old)
db.prepare(`INSERT INTO hot_events
  (id,agent_id,title,story,cues,source_cold_ids,op,reason,version,active,state,want,ceiling,mentions,quality,created_at,changed_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('hev_w1', aid, '那口双层麦辣鸡', '晚上吃了双层麦辣鸡，酱多了点。', '["双层麦辣鸡"]', JSON.stringify(['cev_w1']), 'born', 'x', 1, 1, '待联想', 0.8, 1.0, 0, 'model', old, old)

const hit = pickReadLine(db, aid, { query: '晚上想吃双层麦辣鸡' })
check('pickReadLine 命中', !!hit, hit)
check('交全字段：id / title / story / score', !!(hit && hit.id && hit.title && hit.story && typeof hit.score === 'number'), hit)
check('line 仍是〔想起〕开头', !!(hit && String(hit.line).startsWith('〔想起〕')), hit && hit.line)

// 3) 拿这个 hit 走网页壳的渲染口，要出内容（以前字段对不上，返回空串）
const web = webSelfRecallLine(db, aid, hit)
check('webSelfRecallLine 能渲染', String(web).includes('双层麦辣鸡') && String(web).includes('忽然想起'), web)

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
