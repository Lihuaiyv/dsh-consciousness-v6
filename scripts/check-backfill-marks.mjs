// W0#2 验收（只读真库）：补写行的来源如实 + 同文模板行标废（不删）。
// 口径（2026-12-08）：
//   - plan 补写行 = id LIKE 'pln_bf_%'，来源列 source：'backfill' 或 'backfill-template'，不许再有 'user'；
//   - affair_rows 补写行 = id LIKE 'afr_bf_%'，kind：'backfill' 或 'backfill-template'；
//   - 模板组：同一句（去空白后完全相同）出现 ≥10 次 → 整组标 backfill-template；
//     未标废的模板组必须为 0（有就说明标废漏了）；
//   - 「叶池视图」= 去掉标废行后的补写行数（W9 live-only 读口会按这个口径过滤）。
// 运行：node scripts/check-backfill-marks.mjs
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { TEMPLATE_MARK_N } from '../src/modules/backfill_marks.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dbPath = process.env.DSH_DB || path.join(root, '..', 'runtime', 'consciousness', 'app.db')
const db = new DatabaseSync(dbPath, { readOnly: true })
const one = (sql, ...a) => db.prepare(sql).get(...a) || {}
const all = (sql, ...a) => db.prepare(sql).all(...a)
// 阈值与写侧同一份：fill-real.mjs 允许 TEMPLATE_N 覆盖，这里也认。
const MARK_N = Number(process.env.TEMPLATE_N || TEMPLATE_MARK_N)

const planBy = all(`SELECT source, COUNT(*) n FROM plan WHERE id LIKE 'pln_bf_%' GROUP BY source ORDER BY n DESC`)
const afrBy = all(`SELECT kind, COUNT(*) n FROM affair_rows WHERE id LIKE 'afr_bf_%' GROUP BY kind ORDER BY n DESC`)
const planUser = planBy.find((r) => r.source === 'user')?.n || 0
const planTpl = planBy.find((r) => r.source === 'backfill-template')?.n || 0
const planBf = planBy.find((r) => r.source === 'backfill')?.n || 0
const afrTpl = afrBy.find((r) => r.kind === 'backfill-template')?.n || 0

// 未标废的模板组：同句 ≥MARK_N，且该组里还有没标废的行（空/纯空白句不算，与写侧一致）
const planLeft = one(`SELECT COUNT(*) n FROM (
  SELECT trim(coalesce(motive,'')) m FROM plan WHERE id LIKE 'pln_bf_%' AND trim(coalesce(motive,''))<>''
  GROUP BY m HAVING COUNT(*) >= ? AND SUM(CASE WHEN COALESCE(source,'')<>'backfill-template' THEN 1 ELSE 0 END) > 0
)`, MARK_N).n
const afrLeft = one(`SELECT COUNT(*) n FROM (
  SELECT text t FROM affair_rows WHERE id LIKE 'afr_bf_%' AND trim(coalesce(text,''))<>''
  GROUP BY t HAVING COUNT(*) >= ? AND SUM(CASE WHEN COALESCE(kind,'')<>'backfill-template' THEN 1 ELSE 0 END) > 0
)`, MARK_N).n

console.log('plan 补写行来源：', planBy.map((r) => `${r.source}=${r.n}`).join(' '))
console.log('affair 补写行 kind：', afrBy.map((r) => `${r.kind}=${r.n}`).join(' '))
console.log('叶池视图（plan 去标废）：', planBf, '行；标废：', planTpl, '行')
console.log('叶池视图（affair 去标废）：', (afrBy.find((r) => r.kind === 'backfill')?.n || 0), '行；标废：', afrTpl, '行')
console.log('未标废的同文模板组：plan', planLeft, '| affair', afrLeft)

const ok0 = planBy.length > 0
const ok1 = planUser === 0
const ok2 = planLeft === 0 && afrLeft === 0
// 判 FAIL 时把未标废的组打出来（谁在写、写的是什么），方便区分「真漏标」和「补写进程还在跑」。
if (planLeft) console.log('未标废 plan 组样本:', all(`SELECT trim(coalesce(motive,'')) m, COUNT(*) n FROM plan WHERE id LIKE 'pln_bf_%'
  GROUP BY m HAVING n >= ? AND SUM(CASE WHEN COALESCE(source,'')<>'backfill-template' THEN 1 ELSE 0 END) > 0 ORDER BY n DESC LIMIT 3`, MARK_N))
if (afrLeft) console.log('未标废 affair 组样本:', all(`SELECT substr(text,1,50) t, COUNT(*) n FROM affair_rows WHERE id LIKE 'afr_bf_%'
  GROUP BY text HAVING n >= ? AND SUM(CASE WHEN COALESCE(kind,'')<>'backfill-template' THEN 1 ELSE 0 END) > 0 ORDER BY n DESC LIMIT 3`, MARK_N))
console.log((ok0 ? 'PASS' : 'FAIL') + ' 库里有补写行可查（空库/连错库不判绿）')
console.log((ok1 ? 'PASS' : 'FAIL') + ' 补写行来源如实（不再有 source=user）')
console.log((ok2 ? 'PASS' : 'FAIL') + ' 同文模板行已标废（未标废模板组 = 0）')
db.close()
process.exit(ok0 && ok1 && ok2 ? 0 : 1)
