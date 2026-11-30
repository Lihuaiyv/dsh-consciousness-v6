/**
 * 门禁跑法（2026-11-25）。
 * 按清单逐个文件另起进程。一个文件失败、超时、没报条数、或条数和清单不一致，就停，后面的不跑。
 * 最后一行的分母是清单上的总数，不是「这次碰巧跑到的」。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const SUMMARY = [
  { re: /通过\s+(\d+)\s*\/\s*(\d+)/g, map: (m) => ({ pass: +m[1], total: +m[2] }) },
  { re: /(\d+)\s*\/\s*(\d+)\s*通过/g, map: (m) => ({ pass: +m[1], total: +m[2] }) },
  { re: /(\d+)\s*\/\s*(\d+)\s*过/g, map: (m) => ({ pass: +m[1], total: +m[2] }) },
  { re: /(\d+)\s+passed,\s+(\d+)\s+failed/g, map: (m) => ({ pass: +m[1], total: +m[1] + +m[2] }) },
  { re: /(\d+)\s*项全过/g, map: (m) => ({ pass: +m[1], total: +m[1] }) },
]

/** 从一段输出里读出「过了几条 / 一共几条」。对不上就带 mismatch。读不出返回 null。 */
export function parseTally(text) {
  const src = String(text || '')
  let passLines = 0
  let failLines = 0
  for (const line of src.split(/\r?\n/)) {
    const t = line.trim()
    if (/^PASS\b/.test(t)) passLines++
    else if (/^FAIL\b/.test(t)) failLines++
    else if (/^ok\s+\S/.test(t)) passLines++
  }
  const lineTotal = passLines + failLines
  let best = null
  for (const spec of SUMMARY) {
    spec.re.lastIndex = 0
    let m
    while ((m = spec.re.exec(src))) {
      if (!best || m.index >= best.index) best = { index: m.index, ...spec.map(m) }
    }
  }
  if (best && lineTotal > 0 && (best.pass !== passLines || best.total !== lineTotal)) {
    return { pass: passLines, total: lineTotal, summary: { pass: best.pass, total: best.total }, mismatch: true }
  }
  if (best) return { pass: best.pass, total: best.total, summary: { pass: best.pass, total: best.total }, mismatch: false }
  if (lineTotal > 0) return { pass: passLines, total: lineTotal, summary: null, mismatch: false }
  return null
}

function runFile(root, rel, timeoutMs, quiet) {
  return new Promise((resolve) => {
    const chunks = []
    const errChunks = []
    let error = null
    let timedOut = false
    let settled = false
    const child = spawn(process.execPath, [path.join(root, rel)], {
      cwd: root,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    const finish = (status) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        status,
        timedOut,
        error,
        stdout: Buffer.concat(chunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      })
    }
    child.stdout.on('data', (b) => { chunks.push(b); if (!quiet) process.stdout.write(b) })
    child.stderr.on('data', (b) => { errChunks.push(b); if (!quiet) process.stderr.write(b) })
    child.on('error', (e) => { error = e; child.kill() })
    child.on('close', (status) => finish(status))
  })
}

function stop(file, why, ran, total) {
  console.error(`停在 ${file}（${why}）`)
  console.error(`已过 ${ran} / ${total}`)
  return { code: 1, pass: ran, total, stoppedAt: file }
}

export async function runGate({ root, manifestPath, writeCounts = false, quiet = false }) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const files = manifest.files
  if (!Array.isArray(files) || files.length === 0) return stop(manifestPath, '清单是空的', 0, 0)
  const seen = new Set()
  let sumExpect = 0
  for (const f of files) {
    if (!f || typeof f.file !== 'string' || !f.file || f.file.includes('..') || path.isAbsolute(f.file)) {
      return stop(String(f && f.file), '清单行不合法', 0, 0)
    }
    if (seen.has(f.file)) return stop(f.file, '清单里重复了', 0, 0)
    seen.add(f.file)
    if (!writeCounts) {
      if (!Number.isInteger(f.expect) || f.expect < 1) return stop(f.file, '清单没写 expect', 0, 0)
      sumExpect += f.expect
    }
  }
  let ran = 0
  const observed = []
  for (const f of files) {
    console.log('\n—— ' + f.file)
    const timeoutMs = f.timeoutMs || 60000
    const r = await runFile(root, f.file, timeoutMs, quiet)
    const tally = parseTally(r.stdout + '\n' + r.stderr)
    const denom = writeCounts ? '…' : sumExpect
    if (r.timedOut) return stop(f.file, `超过 ${timeoutMs}ms`, ran, denom)
    if (r.error) return stop(f.file, String(r.error.message || r.error), ran, denom)
    if (r.status !== 0) {
      const shown = tally ? `${tally.pass}/${tally.total}` : '没报条数'
      return stop(f.file, `退出码 ${r.status}，这条 ${shown}`, ran, denom)
    }
    if (!tally) return stop(f.file, '退出码 0，但没报条数', ran, denom)
    if (tally.mismatch) {
      return stop(f.file, `小结 ${tally.summary.pass}/${tally.summary.total}，逐条 ${tally.pass}/${tally.total}，对不上`, ran, denom)
    }
    if (tally.pass !== tally.total) return stop(f.file, `${tally.pass}/${tally.total}`, ran, denom)
    if (!writeCounts && tally.total !== f.expect) {
      console.error(`停在 ${f.file}（报了 ${tally.total}，清单写的是 ${f.expect}）`)
      console.error('加了或少了检查，改 test/gate-counts.json 里这一行的 expect。')
      console.error(`已过 ${ran} / ${sumExpect}`)
      return { code: 1, pass: ran, total: sumExpect, stoppedAt: f.file }
    }
    ran += tally.pass
    observed.push({ file: f.file, timeoutMs, expect: tally.total })
    console.log(`  ${f.file}  ${tally.pass}/${tally.total}`)
  }
  if (writeCounts) {
    fs.writeFileSync(manifestPath, JSON.stringify({ files: observed }, null, 2) + '\n')
    sumExpect = observed.reduce((s, f) => s + f.expect, 0)
    console.log('清单已写 ' + manifestPath)
  }
  console.log(`\n通过 ${ran} / ${sumExpect}`)
  if (ran !== sumExpect) return { code: 1, pass: ran, total: sumExpect, stoppedAt: null }
  return { code: 0, pass: ran, total: sumExpect, stoppedAt: null }
}
