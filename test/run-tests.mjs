/**
 * 门禁入口（2026-11-25）。
 * 按 test/gate-counts.json 逐个文件跑。失败停在那一文件。
 * 最后一行「通过 a / b」的 b 是清单上的总数。
 *
 *   node test/run-tests.mjs
 *   node test/run-tests.mjs --write-counts   全绿之后，用这次的条数重写清单
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runGate } from './gate-run.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const result = await runGate({
  root: path.resolve(here, '..'),
  manifestPath: path.join(here, 'gate-counts.json'),
  writeCounts: process.argv.includes('--write-counts'),
})
process.exit(result.code)
