// 读口权重 shadow/on（2026-12-11）：off 旧顺序；shadow 记「会选谁」不改注入；on 按 quality + 0.5 下限。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now, localDay } from '../src/db.js'
import { factLinesForInjection } from '../src/modules/fact_read.js'
import { putFactStruct } from '../src/modules/fact_store.js'
import { subjectKey, valueKey } from '../src/modules/fact_candidate.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-qread-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_qr'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)').run(aid, 'QR', 'daily', 'active', now())
const day = localDay()
const mk = (id, quality, createdAt) => {
  db.prepare('INSERT INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at,confidence) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, aid, 'fact', id === 'q_high' ? '别催我睡觉' : '每天八点起', 'test', now(), createdAt, 0.8)
  putFactStruct(db, {
    memory_id: id, subject: '主人', subject_key: subjectKey('主人'), predicate: 'boundary',
    value: id === 'q_high' ? '别催我睡觉' : '每天八点起', value_key: valueKey(id === 'q_high' ? '别催我睡觉' : '每天八点起'),
    kind: 'boundary', polarity: '+', valid_from: day, recorded_at: now(), approx: 0, explicit: 0, future: 0,
    channel: 'observe', quality, quality_features: '{}',
  })
}
mk('q_high', 0.9, '2026-12-11T01:00:00.000Z')
mk('q_low', 0.3, '2026-12-11T02:00:00.000Z')
const ctx = { main: 'memory', mainSubjectKey: '别人', text: '' }
const setMode = (v) => db.prepare("INSERT INTO agent_params(agent_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(agent_id,key) DO UPDATE SET value=excluded.value").run(aid, 'memory.facts.quality.read', JSON.stringify(v), now())
const ids = (out) => out.filter((x) => x.key.startsWith('fact:')).map((x) => x.key.slice(5))

setMode('off')
const off = factLinesForInjection(db, aid, ctx, { maxFacts: 2 })
check('off：旧顺序（新的在前）', ids(off).join(',') === 'q_low,q_high', off)

setMode('shadow')
const shadow = factLinesForInjection(db, aid, ctx, { maxFacts: 2 })
check('shadow：注入顺序仍是旧的', ids(shadow).join(',') === 'q_low,q_high', shadow)
const flag = JSON.parse(db.prepare('SELECT value FROM flags WHERE key=?').get('memory.fact.rank.shadow.' + day).value)
const last = flag[flag.length - 1]
check('shadow：记了会选谁（would=q_high）', !!last && last.would.join(',') === 'q_high' && last.old.join(',') === 'q_low,q_high', last)

setMode('on')
const on = factLinesForInjection(db, aid, ctx, { maxFacts: 2 })
check('on：只出 ≥0.5 的（q_high）', ids(on).join(',') === 'q_high', on)
check('on：低分事实不进副句', !ids(on).includes('q_low'), on)

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
