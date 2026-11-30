/**
 * 备份恢复 · 考卷
 *
 * 管的是「打一个包，再倒回来，句子还在」。不清库，不改打包格式。
 *
 * 运行：node test/exam-backup.test.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { zipStore } from '../src/zip.js'
import { exportZip, importZip } from '../src/modules/ops.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-backup-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'agt_backup'
const stamp = '2026-11-30T09:00:00.000Z'
db.prepare('INSERT INTO agents(id,name,status,created_at) VALUES(?,?,?,?)').run(aid, 'backup', 'active', stamp)
db.prepare(`INSERT INTO memory_items(id,agent_id,type,text,source,last_decay_at,created_at)
  VALUES(?,?,?,?,?,?,?)`).run('mem_keep', aid, 'fact', '打包前的那一句', 'user', stamp, stamp)

const buf = exportZip(db, aid)
check('打出来的是一包', Buffer.isBuffer(buf) && buf.length > 0, buf && buf.length)

db.prepare('DELETE FROM memory_items WHERE id=?').run('mem_keep')
const back = importZip(db, aid, buf)
const row = db.prepare('SELECT text FROM memory_items WHERE agent_id=?').get(aid)
check('倒回来句子还在', back.imported.memory === 1 && row && row.text === '打包前的那一句', { back, row })

let badZip = null
try { importZip(db, aid, Buffer.from('not-a-zip')) } catch (e) { badZip = e }
check('不是包就拒', !!(badZip && /不是合法的 zip/.test(badZip.message)), badZip && badZip.message)

let noMan = null
try { importZip(db, aid, zipStore({ 'other.txt': 'x' })) } catch (e) { noMan = e }
check('没有清单就拒', !!(noMan && /缺少 manifest/.test(noMan.message)), noMan && noMan.message)

let badVer = null
try {
  importZip(db, aid, zipStore({ 'manifest.json': JSON.stringify({ schema_version: 99 }) }))
} catch (e) { badVer = e }
check('版本不对就拒', !!(badVer && /schema_version/.test(badVer.message)), badVer && badVer.message)

console.log('\n通过 ' + pass + ' / ' + (pass + fail))
if (fail) process.exitCode = 1
