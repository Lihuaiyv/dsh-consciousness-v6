/**
 * 因果库测试夹具（2026-12-07）：临时库 + 造件 / 造碎片 / 造边 + 断言小工具。
 * 不碰真库；每个测试文件自己 openDb 一个临时文件。
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { openDb } from '../src/db.js'

export const AID = 'a1'

export function makeDb(tag = 'x') {
  const file = path.join(os.tmpdir(), `dsh-causal-${tag}-${process.pid}-${Date.now()}.db`)
  const db = openDb(file)
  return { db, file, close() { try { db.close() } catch { /* 已关 */ } for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(file + s) } catch { /* 没有就算了 */ } } } }
}

const iso = (day, hm) => `${day}T${hm}:00.000Z`

/** 造一件。frags = [['user','话'],['assistant','话']…]；碎片时间在件起止之间均分。 */
export function addEvent(db, o) {
  const { id, day = '2026-11-20', start = '01:00', end = '01:30', session = 's1', title = '标题' + id, summary = '摘要' + id, cues = [], status = null, cause = '', result = '', anchors = [], frags = [] } = o
  const startAt = o.startAt || iso(day, start), endAt = o.endAt || iso(day, end)
  const extra = JSON.stringify({ cause, result, anchors })
  db.prepare('INSERT INTO events_v2(id,agent_id,day,start_at,end_at,turn_ids,session_id,title,summary,quotes,cues,status,extra,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, AID, day, startAt, endAt, '[]', session, title, summary, '[]', JSON.stringify(cues), status, extra, startAt)
  const t0 = Date.parse(startAt), t1 = Date.parse(endAt)
  frags.forEach((f, i) => {
    const [role, text, form] = f
    const fid = `raw_${id}_${i}`
    const at = new Date(t0 + ((t1 - t0) * i) / Math.max(1, frags.length)).toISOString()
    db.prepare('INSERT INTO fragments(id,agent_id,session_id,turn_id,seq,role,text,created_at,day,form) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(fid, AID, session, `turn_${id}_${Math.floor(i / 2)}`, i, role, text, at, day, form || 'text')
    db.prepare('INSERT INTO event_members(event_id,fragment_id,agent_id,day) VALUES(?,?,?,?)').run(id, fid, AID, day)
  })
  return id
}

/** 直接造一条边。 */
export function addEdge(db, o) {
  const { id = 'ee_' + Math.random().toString(36).slice(2, 10), from, to, kind = 'cause', direction = 'forward', pull = 0.7, level = 0, confidence = 0.8, status = 'confirmed', evidence = '', reason = '{}', judge = 'test@r1', validTo = null } = o
  db.prepare('INSERT INTO event_edges(id,agent_id,from_id,to_id,kind,direction,pull,level,confidence,evidence,reason,status,judge,valid_from,valid_to,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, AID, from, to, kind, direction, pull, level, confidence, evidence, reason, status, judge, '2026-11-20T00:00:00Z', validTo, '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z')
  return id
}

export function checker() {
  let pass = 0, total = 0
  const ok = (name, cond, extra) => {
    total++
    if (cond) { pass++; console.log('PASS', name) }
    else console.log('FAIL', name, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500))
  }
  const done = () => { console.log(`通过 ${pass} / ${total}`); process.exitCode = pass === total ? 0 : 1 }
  return { ok, done }
}
