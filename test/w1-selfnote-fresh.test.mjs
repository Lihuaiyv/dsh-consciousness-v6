// W1-3 回归：笔记新鲜窗——只有 3 天内的才算「前两天」，更早的标真实日期。
// 运行：node test/w1-selfnote-fresh.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, now } from '../src/db.js'
import { writeNote, selfNoteLines } from '../src/modules/selfnote.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-w1-note-')), 'app.db'))
const aid = 'agt_w1_note'
const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
writeNote(db, aid, day(0), '今天的一句')
writeNote(db, aid, day(2), '两天前的一句')
writeNote(db, aid, day(25), '二十五天前的那句')

const lines = selfNoteLines(db, aid, { today: day(0) })
const joined = lines.join('\n')
check('今天那句在', lines.some((l) => l.startsWith('早些时候我写下的') && l.includes('今天的一句')), lines)
check('两天前那句算「前两天」', lines.some((l) => l.startsWith('前两天写下的') && l.includes('两天前的一句')), lines)
check('二十五天前不冒充「前两天」', !(lines.some((l) => l.startsWith('前两天写下的') && l.includes('二十五天前'))), lines)
check('二十五天前标真实日期', lines.some((l) => l.startsWith('更早写下的') && l.includes('二十五天前') && l.includes(day(25).slice(5))), lines)

console.log(`通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
