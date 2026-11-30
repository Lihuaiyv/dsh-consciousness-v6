/**
 * 原始帧文件已经几十 MB。每轮整份读三遍会堵住主线程。
 * 这里锁两件事：链尾的 id / k 跟以前整文件扫的规则一样；校验只读尾巴。
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chainEnds, readLastFrameId } from '../src/modules/frame_store.js'

const frames = [
  { id: 'a', conv: 'c1', agent: 'me', k: 1 },
  { id: 'b', conv: 'c1', agent: 'other', k: 9 },
  { id: 'c', conv: 'c1', agent: 'me', k: 3 },
  { id: 'd', conv: 'c2', agent: 'me', k: 4 },
  { id: 'e', conv: 'c1', agent: null, k: 2 },
]
const mine = chainEnds(frames, 'c1', 'me')
assert.equal(mine.id, 'e', '没写 agent 的帧也算这条链，id 取最后一条')
assert.equal(mine.k, 3, 'k 取编号最大的，不取文件里最后一条')
assert.equal(chainEnds(frames, 'c2', 'me').id, 'd')
assert.equal(chainEnds([], 'c1', 'me').id, null)
assert.equal(chainEnds([], 'c1', 'me').k, 0)

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-frame-'))
const file = path.join(dir, 'frames.jsonl')
const pad = 'x'.repeat(200)
const lines = []
for (let i = 0; i < 400; i++) lines.push(JSON.stringify({ id: 'old' + i, pad }))
lines.push(JSON.stringify({ id: 'frm_tail', k: 1 }))
fs.writeFileSync(file, lines.join('\n') + '\n')
assert.ok(fs.statSync(file).size > 65536)
assert.equal(readLastFrameId(file), 'frm_tail')

console.log('ok  链尾 id 取最后一条、k 取最大编号')
console.log('ok  超过 64KB 也只从尾巴认出刚写的 id')
