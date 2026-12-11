// 事实「像事实」分（2026-12-11）：纯函数 + 写回 quality/features + 夜里同键调权。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now, localDay } from '../src/db.js'
import { scoreFact, refreshFactQuality, rescoreFacts } from '../src/modules/fact_score.js'
import { putFactStruct, addSupport } from '../src/modules/fact_store.js'
import { subjectKey, valueKey } from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

// 纯函数：观测门+两碎片 > 项目门+单碎片；过期/未来扣时间分
const best = scoreFact({ channel: 'observe', fragments: 2, subject: '主人', value: '我不吃辣', valid_from: '2026-12-10', today: '2026-12-11', hits: 0 })
const weak = scoreFact({ channel: 'project', fragments: 1, subject: '项目', value: '不能靠聚类', valid_from: '2026-12-10', today: '2026-12-11', hits: 0 })
const expired = scoreFact({ channel: 'observe', fragments: 2, subject: '主人', value: '我不吃辣', valid_from: '2026-12-10', today: '2026-12-11', expired: true })
const future = scoreFact({ channel: 'observe', fragments: 2, subject: '主人', value: '我不吃辣', valid_from: '2026-12-10', today: '2026-12-11', future: true })
const hit5 = scoreFact({ channel: 'observe', fragments: 2, subject: '主人', value: '我不吃辣', valid_from: '2026-12-10', today: '2026-12-11', hits: 5 })
const hit0 = scoreFact({ channel: 'observe', fragments: 2, subject: '主人', value: '我不吃辣', valid_from: '2026-12-10', today: '2026-12-11', hits: 0 })
check('观测门+两碎片 > 项目门+单碎片', best.score > weak.score, { best, weak })
check('过期时间分 0，未来 0.2', expired.features.time === 0 && future.features.time === 0.2, { expired, future })
check('hits 只加 5%（≤0.05）', hit5.score - hit0.score <= 0.0501, { hit5: hit5.score, hit0: hit0.score })

// 库里：写回 quality/features
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-quality-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_q'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)').run(aid, 'Q', 'daily', 'active', now())
const day = localDay()
const putFrag = (id, turn) => db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day) VALUES(?,?,?,?,?,?,?,?,?)')
  .run(id, aid, 's1', turn, 1, 'user', '别催我睡觉。', now(), day)
putFrag('fq1', 'tq1'); putFrag('fq2', 'tq2')
const addFact = (id, { text, subject, predicate, channel, valid_from, frags }) => {
  db.prepare('INSERT INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at,confidence) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, aid, 'fact', text, 'test', now(), now(), 0.8)
  putFactStruct(db, { memory_id: id, subject, subject_key: subjectKey(subject), predicate, value: text, value_key: valueKey(text), kind: 'boundary', polarity: '+', valid_from, recorded_at: now(), approx: 0, explicit: 0, future: 0, channel })
  for (const f of frags) addSupport(db, { memory_id: id, fragment_id: f, quote: text, via: 'test' })
  refreshFactQuality(db, id)
}
addFact('q_best', { text: '别催我睡觉', subject: '主人', predicate: 'boundary', channel: 'observe', valid_from: day, frags: ['fq1', 'fq2'] })
addFact('q_old', { text: '别催我睡觉', subject: '主人', predicate: 'boundary', channel: 'project', valid_from: '2026-10-01', frags: ['fq1'] })
const row = db.prepare('SELECT quality, quality_features, channel FROM fact_struct WHERE memory_id=?').get('q_best')
const feats = JSON.parse(row.quality_features)
check('quality 写回，features 带 fragments/turns', row.quality > 0.6 && feats.fragments === 2 && feats.turns === 2 && row.channel === 'observe', { row, feats })

const r = rescoreFacts(db, { day })
const bestRow = db.prepare('SELECT quality, quality_features FROM fact_struct WHERE memory_id=?').get('q_best')
const oldRow = db.prepare('SELECT quality, quality_features FROM fact_struct WHERE memory_id=?').get('q_old')
const bf = JSON.parse(bestRow.quality_features)
const of = JSON.parse(oldRow.quality_features)
check('夜里的同键调权：best +0.03 / older -0.03', bf.sameKey.role === 'best' && bf.sameKey.delta === 0.03 && of.sameKey.role === 'older' && of.sameKey.delta === -0.03, { bf: bf.sameKey, of: of.sameKey })
check('best 分高于 older，且两条都还在（不删）', bestRow.quality > oldRow.quality && db.prepare('SELECT COUNT(1) n FROM fact_struct').get().n === 2, { best: bestRow.quality, old: oldRow.quality })

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
