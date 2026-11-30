/**
 * 门禁跑法本身：条数能加总，失败停在那一文件，后面的不跑。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseTally, runGate } from './gate-run.mjs'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

check('小结：通过 a / b', (() => { const t = parseTally('PASS a\nPASS b\n\n通过 2 / 2\n'); return t && t.pass === 2 && t.total === 2 && t.mismatch === false })())
check('小结：a/b 过', (() => {
  const t = parseTally('PASS a\nPASS b\nPASS c\n\n3/3 过\n')
  return t && !t.mismatch && t.total === 3
})())
check('小结和逐条对不上', (() => { const t = parseTally('PASS a\n通过 2 / 2\n'); return t && t.mismatch === true })())
check('只有逐条 PASS', (() => { const t = parseTally('PASS a\nFAIL b\n'); return t && t.pass === 1 && t.total === 2 && !t.summary })())
check('只有 N 项全过', (() => { const t = parseTally('\n4 项全过\n'); return t && t.pass === 4 && t.total === 4 })())
check('没报条数', parseTally('导入卫生 ok\n') === null)
check('passed, failed', (() => { const t = parseTally('ok 一\nok 二\n\n2 passed, 0 failed\n'); return t && !t.mismatch && t.pass === 2 })())

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gate-'))
function write(name, body) { fs.writeFileSync(path.join(dir, name), body) }
write('ok-a.mjs', "console.log('PASS a')\nconsole.log('PASS b')\nconsole.log('通过 2 / 2')\n")
write('ok-b.mjs', "console.log('PASS c')\nconsole.log('PASS d')\nconsole.log('PASS e')\nconsole.log('通过 3 / 3')\n")
write('bad.mjs', "console.log('FAIL x')\nconsole.log('通过 0 / 1')\nprocess.exit(1)\n")
write('later.mjs', "import fs from 'node:fs'\nfs.writeFileSync(" + JSON.stringify(path.join(dir, 'later-ran')) + ", '1')\nconsole.log('通过 1 / 1')\n")
write('silent.mjs', "console.log('没有条数')\n")
write('short.mjs', "console.log('PASS a')\nconsole.log('通过 1 / 1')\n")

const manifest = (files) => {
  const p = path.join(dir, 'm.json')
  fs.writeFileSync(p, JSON.stringify({ files }))
  return p
}

const sum = await runGate({
  root: dir,
  quiet: true,
  manifestPath: manifest([
    { file: 'ok-a.mjs', timeoutMs: 15000, expect: 2 },
    { file: 'ok-b.mjs', timeoutMs: 15000, expect: 3 },
  ]),
})
check('两条都过，总数相加', sum.code === 0 && sum.pass === 5 && sum.total === 5, sum)

const stopped = await runGate({
  root: dir,
  quiet: true,
  manifestPath: manifest([
    { file: 'ok-a.mjs', timeoutMs: 15000, expect: 2 },
    { file: 'bad.mjs', timeoutMs: 15000, expect: 1 },
    { file: 'later.mjs', timeoutMs: 15000, expect: 1 },
  ]),
})
check('失败停在那一文件', stopped.code === 1 && stopped.stoppedAt === 'bad.mjs' && stopped.pass === 2, stopped)
check('失败后面的文件没跑', !fs.existsSync(path.join(dir, 'later-ran')))

const mismatch = await runGate({
  root: dir,
  quiet: true,
  manifestPath: manifest([{ file: 'short.mjs', timeoutMs: 15000, expect: 4 }]),
})
check('条数和清单不一致就停', mismatch.code === 1 && mismatch.stoppedAt === 'short.mjs' && mismatch.pass === 0, mismatch)

const silent = await runGate({
  root: dir,
  quiet: true,
  manifestPath: manifest([{ file: 'silent.mjs', timeoutMs: 15000, expect: 1 }]),
})
check('退出码 0 但没报条数也停', silent.code === 1 && silent.stoppedAt === 'silent.mjs', silent)

const writeManifest = path.join(dir, 'write.json')
fs.writeFileSync(writeManifest, JSON.stringify({
  files: [
    { file: 'ok-a.mjs', timeoutMs: 15000, expect: null },
    { file: 'ok-b.mjs', timeoutMs: 15000, expect: null },
  ],
}))
const wrote = await runGate({ root: dir, manifestPath: writeManifest, writeCounts: true, quiet: true })
const saved = JSON.parse(fs.readFileSync(writeManifest, 'utf8'))
check('全绿才把条数写进清单', wrote.code === 0 && saved.files[0].expect === 2 && saved.files[1].expect === 3, { wrote, saved })

console.log(`\n通过 ${pass} / ${pass + fail}`)
if (fail) process.exit(1)
