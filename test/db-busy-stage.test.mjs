/**
 * 两件清扫（2026-11-24）：
 * 1. openDb 要等锁。node:sqlite 默认 timeout=0，别的进程正写着就立刻 database is locked。
 * 2. 卡顿探针的 stage 文件裁完必须明显小于 32KB。裁到 150 行时文件仍贴着上限，
 *    下一秒追加又超，主线程每秒同步读完整份再写回去。
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../src/db.js'
import { compactStageFile } from '../src/modules/loop_watch.js'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-busy-'))
const db = openDb(path.join(dir, 'app.db'))
const row = db.prepare('PRAGMA busy_timeout').get()
assert.equal(Number(row.timeout), 8000, 'openDb 的 busy_timeout 应为 8000')
db.close()

const stage = path.join(dir, 'stage.txt')
const line = JSON.stringify({ at: '2026-11-24T00:00:00.000Z', tag: 'se:done:turn/end', tagAgoMs: 0, maxLag: 0, pad: 'x'.repeat(180) })
const many = Array.from({ length: 220 }, () => line).join('\n') + '\n'
fs.writeFileSync(stage, many)
assert.ok(fs.statSync(stage).size > 32 * 1024)
assert.equal(compactStageFile(stage), true)
const after = fs.readFileSync(stage, 'utf8').split('\n').filter(Boolean)
assert.equal(after.length, 40)
assert.ok(fs.statSync(stage).size < 16 * 1024, '裁完应明显小于 32KB，避免下一秒又整文件重写')
assert.equal(compactStageFile(stage), false)

console.log('ok  openDb busy_timeout=8000')
console.log('ok  stage 裁到 40 行且不再贴着 32KB')
