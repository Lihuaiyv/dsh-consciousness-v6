/**
 * 真库对账：判断「跑的代码」是不是改的代码（2026-11-27 换判据）。
 * 只读真库，不改任何东西。
 *
 * 旧判据是「收口版带 path_json」——那是「收口才落树」那一版的证据。
 * 新规则是「写版就落」，所以判据换成：**最近 N 版里，非收口版有没有 line_id**。
 * 非收口版有 line_id = 写版真的在落；一个都没有 = 运行进程还是旧模块，或者没写版给过 path。
 *
 *   node scripts/check-intent-live.mjs
 *
 * 重载插件前应红（exit 1），重载后交一版带 path 的写版再跑应绿（exit 0）。
 */
import { DatabaseSync } from 'node:sqlite'

const DB = '../runtime/consciousness/app.db'
const N = 20

const db = new DatabaseSync(DB, { readOnly: true })
const one = (sql, ...args) => db.prepare(sql).get(...args)

const total = one('SELECT COUNT(*) AS n FROM plan').n
const withPath = one('SELECT COUNT(*) AS n FROM plan WHERE path_json IS NOT NULL').n
const missing = (() => { try { return one("SELECT COUNT(*) AS n FROM events WHERE type='intent.path.missing'").n } catch { return -1 } })()
const recent = db.prepare('SELECT seq, closed, line_id, path_json, substr(submitted_at,1,19) AS at FROM plan ORDER BY submitted_at DESC LIMIT ?').all(N)
const recentClose = recent.filter((r) => Number(r.closed) === 1)
const recentWrite = recent.filter((r) => Number(r.closed) !== 1)
const writeWithLine = recentWrite.filter((r) => r.line_id).length
const closeWithLine = recentClose.filter((r) => r.line_id).length
const closePaths = recentClose.filter((r) => r.line_id).map((r) => 'seq=' + r.seq + '@' + r.at)
const leafs = db.prepare('SELECT line_id, COUNT(*) AS n FROM plan WHERE line_id IS NOT NULL GROUP BY line_id ORDER BY n DESC LIMIT 3').all()

console.log('=== 动机库真库对账（2026-11-27 新判据）===')
console.log('计划总版数:', total, '| 带 path 的:', withPath, '(' + (total ? (withPath / total * 100).toFixed(2) : '0') + '%)')
console.log('intent.path.missing 事件:', missing)
console.log('最近 ' + N + ' 版里：写版', recentWrite.length, '条，其中带 line_id 的', writeWithLine, '条')
console.log('                收口版', recentClose.length, '条，其中带 line_id 的', closeWithLine, closePaths.length ? '(' + closePaths.join(', ') + ')' : '')
console.log('line_id 挂得最多的三条线:')
for (const l of leafs) {
  const t = one('SELECT text FROM intent WHERE id=?', l.line_id)
  console.log('  ' + l.n + ' 次 · ' + (t ? t.text : l.line_id))
}

// 判据只有一条：写版真的在落
const ok = writeWithLine > 0
console.log('')
if (ok) {
  console.log('PASS 跑的是新代码：写版已经会落树（非收口版带 line_id）')
} else {
  console.log('FAIL 写版还没有落树：最近 ' + recentWrite.length + ' 条写版里没有一条带 line_id')
  console.log('     ——要么运行进程还是旧模块（先重载），要么这几轮根本没给 path。')
}
process.exit(ok ? 0 : 1)
