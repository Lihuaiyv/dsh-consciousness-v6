// P0-2 回归：事实→实体桥（升格写 entity_id；读口按「这话里提到的实体」前排）。
// 运行：node test/w8-fact-entity.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { resolveEntity } from '../src/modules/entities.js'
import { promoteCandidate } from '../src/modules/fact_promote.js'
import { putFactStruct, addSupport, factOf } from '../src/modules/fact_store.js'
import { factLinesForInjection } from '../src/modules/fact_read.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w8-entity-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_entity'
db.prepare('INSERT INTO agents(id,name,mode,status,created_at,schema_version) VALUES(?,?,?,?,?,1)')
  .run(aid, 'E', 'daily', 'active', now())

// 1. 升格时实体被解析并落到两处
{
  const ent = resolveEntity(db, aid, '小汐')
  check('entity created', !!ent && !!ent.id, ent)
  const cand = {
    fp: 'fp_entity', frag_id: 'f1', quote: '我以后都8点起，', subject: '小汐',
    predicate: 'time_rule', value: '8点起', kind: 'boundary', polarity: '+',
  }
  const r = promoteCandidate(db, aid, {
    cand, support: { event_ids: ['ev_1'], fragment_ids: ['f1'] }, day: '2026-12-10', dryRun: false,
  })
  check('promote ok via explicit', r.ok && r.channel === 'explicit', r)
  check('fact_struct.entity_id written', factOf(db, r.memory_id).entity_id === ent.id, factOf(db, r.memory_id).entity_id)
  check('memory_items.entity_id written',
    db.prepare('SELECT entity_id FROM memory_items WHERE id=?').get(r.memory_id).entity_id === ent.id)
}

// 2. 读口：这句话里提到的实体排前面
{
  // 第二个事实：实体「猫」，比第一个更新
  const ent2 = resolveEntity(db, aid, '猫')
  const later = new Date(Date.now() + 1000).toISOString()
  db.prepare('INSERT INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at) VALUES(?,?,?,?,?,?,?)')
    .run('mem_cat', aid, 'fact', '猫喜欢趴键盘', 'nightly-candidate', later, later)
  putFactStruct(db, {
    memory_id: 'mem_cat', subject: '猫', subject_key: '猫', predicate: 'preference',
    value: '喜欢趴键盘', value_key: '喜欢趴键盘', kind: 'preference', polarity: '+',
    recorded_at: later, entity_id: ent2.id,
  })
  addSupport(db, { memory_id: 'mem_cat', fragment_id: 'f2', quote: '猫喜欢趴键盘' })

  const lines = factLinesForInjection(db, aid, { main: 'thread', text: '小汐今天怎么样' })
  const first = lines[0] && lines[0].text
  check('entity mentioned -> that fact ranks first', String(first || '').includes('8点起'), lines.slice(0, 4))
  check('other fact still present', lines.some((l) => String(l.text).includes('喜欢趴键盘')), lines.map((l) => l.text))
}

// 3. 没提到实体：按时间新→旧（猫那条在前）
{
  const lines = factLinesForInjection(db, aid, { main: 'thread', text: '今天天气不错' })
  check('no entity mention -> newest first', String(lines[0] && lines[0].text || '').includes('喜欢趴键盘'), lines.slice(0, 2))
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
