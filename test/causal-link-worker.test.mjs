/**
 * 因果库·写 · S4 worker（2026-12-07）
 * 验：开关默认 off / 只判已收且早于今天的天 / 从早到晚一次一天 / 让路 / 件内开关 / 旧 tick 不再双写 / 悬空扫除接在 tick 里。
 * 假模型（deps.causalComplete），临时库，不联网。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, localDay } from '../src/db.js'
import { createWorkers } from '../src/host/workers.js'
import { addEvent } from './lib-causal-fixture.mjs'

let pass = 0, total = 0
const ok = (name, cond, extra) => { total++; if (cond) { pass++; console.log('PASS', name) } else console.log('FAIL', name, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)) }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshc-link-'))
const db = openDb(path.join(dir, 'app.db'))
const aid = 'a1'
db.prepare('INSERT INTO agents(id,name,created_at) VALUES(?,?,?)').run(aid, '小汐', new Date().toISOString())
const SAY = '这是一句所有事件都有的足够长的原话'
const mk = (id, day, start, end, session) => addEvent(db, { id, day, start, end, session, title: '件' + id, frags: [['user', SAY], ['assistant', '好的，收到了，马上做。'], ['user', '再来一句另外的话看看效果'], ['assistant', '做完了。'], ['user', '好。'], ['assistant', '嗯。']] })
const today = localDay(new Date())
mk('a1', '2026-12-01', '01:00', '01:10', 's1'); mk('a2', '2026-12-01', '02:00', '02:10', 's1')
mk('b1', '2026-12-02', '01:00', '01:10', 's1'); mk('b2', '2026-12-02', '02:00', '02:10', 's1')
mk('t1', today, '01:00', '01:10', 's1'); mk('t2', today, '02:00', '02:10', 's1')
mk('n1', '2026-11-30', '01:00', '01:10', 's9'); mk('n2', '2026-11-30', '02:00', '02:10', 's9') // 没有 doneAt
for (const day of ['2026-12-01', '2026-12-02', today]) db.prepare('INSERT INTO flags(key,value) VALUES(?,?)').run('events.cut.v2.' + day + '.doneAt', 'x')

let calls = 0
const seen = []
const complete = async ({ system, text, label }) => {
  calls++; seen.push(label)
  if (system.startsWith('你是事件归线员')) return '{"picks":[{"n":1,"rel":"causal"}],"new_line":false}'
  if (system.startsWith('你是事件关系判断员')) return JSON.stringify({ relation: 'cause', arrow: 'A_to_B', tier: 2, confidence: 0.9, evidence: SAY, uses: SAY, shared: SAY, side: 'B', why: 'x' })
  if (system.startsWith('给你 A 和 B')) return '{"still":false,"why":"x"}'
  if (system.startsWith('你是事件内部转折判断员')) return JSON.stringify({ turns: [{ from: 1, to: 3, kind: 'revise', tier: 2, confidence: 0.9, evidence: SAY, why: 'x' }] })
  return ''
}
const w = createWorkers({ ensureDb: () => db, enabledAgentIds: () => [aid], summarizeForDiary: () => null, probe: () => {}, causalComplete: complete })
const flag = (k, v) => db.prepare('INSERT INTO flags(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v)
const edges = (level = 0) => db.prepare('SELECT * FROM event_edges WHERE level=? ORDER BY created_at, id').all(level)
const days = () => [...new Set(edges(0).map((e) => db.prepare('SELECT day FROM events_v2 WHERE id=?').get(e.to_id)?.day))].sort()

// 一次 tick 只推进一天；drain = 连着 tick 到不再有新调用为止（生产里靠 60 秒后的 next tick）
const drain = async (max = 12) => { for (let i = 0; i < max; i++) { const c = calls; await w._causalLinkTick('t'); if (calls === c) break } }

// 1 默认 off
await w._causalLinkTick('t')
ok('开关默认 off：tick 不调模型、不写边', calls === 0 && edges().length === 0, { calls })

// 2 on：只判最早的一天，一次一天
flag('event.causal.write', 'on')
await w._causalLinkTick('t')
ok('on：第一次 tick 只判最早的已收天 12-01（一次一天）', JSON.stringify(days()) === '["2026-12-01"]', days())
ok('on：12-01 的第 2 件接在第 1 件后面写了 confirmed（第 1 件的范围里有更早的 11-30 两件，所以共 2 条）', edges().length === 2 && edges().every((e) => e.status === 'confirmed') && edges().some((e) => e.from_id === 'a1' && e.to_id === 'a2'), edges().map((e) => e.from_id + '>' + e.to_id))
ok('on：用的标签都是 causal:（夜间整理块）', seen.every((l) => l.startsWith('causal:')), [...new Set(seen)])
ok('件内默认 off：没有 level −1 的边', edges(-1).length === 0)

// 3 再 tick：下一天；今天和没 doneAt 的不判
await w._causalLinkTick('t')
ok('第二次 tick 判 12-02', JSON.stringify(days()) === '["2026-12-01","2026-12-02"]', days())
await w._causalLinkTick('t')
const judgedIds = new Set(edges().map((e) => e.to_id))
ok('今天（没过完）和没有 doneAt 的 11-30 自己不被判（它们可以当更早的件出现在别人的范围里）', !['t1', 't2', 'n1', 'n2'].some((x) => judgedIds.has(x)), [...judgedIds])
const c1 = calls
await w._causalLinkTick('t')
ok('都判完后再 tick：0 次新调用（幂等）', calls === c1, { calls, c1 })

// 4 件内开关
flag('event.causal.intra', 'on')
await w._causalLinkTick('t')
ok('件内 on：之前判完件间的天也会补跑件内（最早的 12-01），写 level −1 的边', edges(-1).length > 0 && edges(-1).every((e) => ['a1', 'a2'].includes(JSON.parse(e.reason).event)), edges(-1).map((e) => e.reason))
mk('c1', '2026-12-03', '01:00', '01:10', 's1'); mk('c2', '2026-12-03', '02:00', '02:10', 's1')
flag('events.cut.v2.2026-12-03.doneAt', 'x')
await drain()
ok('件内 on：新一天判完件间后同一轮跑件内', edges(-1).some((e) => JSON.parse(e.reason).event === 'c2' || JSON.parse(e.reason).event === 'c1'), edges(-1).map((e) => e.reason))

// 5 让路
mk('d1', '2026-12-04', '01:00', '01:10', 's1'); mk('d2', '2026-12-04', '02:00', '02:10', 's1')
flag('events.cut.v2.2026-12-04.doneAt', 'x')
db.prepare('INSERT INTO chat_turns(id,agent_id,role,text,created_at) VALUES(?,?,?,?,?)').run('hq1', aid, 'user', 'hi', new Date().toISOString())
const c2 = calls
await w._causalLinkTick('t')
ok('让路：刚有人说话（<1 分钟）→ 这一轮什么都不判', calls === c2 && !edges().some((e) => e.to_id === 'd2'), { calls, c2 })
db.prepare("UPDATE chat_turns SET created_at=? WHERE id='hq1'").run(new Date(Date.now() - 5 * 60000).toISOString())
await drain()
ok('让路结束：安静后接着判', edges().some((e) => e.to_id === 'd2'))

// 6 旧 tick 不再双写
flag('events.cut.2026-12-02.state', 'done')
const before = db.prepare('SELECT COUNT(*) c FROM event_edges').get().c
const flagsBefore = db.prepare("SELECT COUNT(*) c FROM flags WHERE key LIKE 'event.causal.judged.%'").get().c
await w._causalJudgeTick('t')
ok('旧判边 tick：write=on 时直接让路，不写边、不记 judged 标记', db.prepare('SELECT COUNT(*) c FROM event_edges').get().c === before && db.prepare("SELECT COUNT(*) c FROM flags WHERE key LIKE 'event.causal.judged.%'").get().c === flagsBefore)

// 7 悬空扫除接在 tick 里
db.prepare("DELETE FROM event_members WHERE event_id='a2'").run()
db.prepare("DELETE FROM events_v2 WHERE id='a2'").run()
await w._causalLinkTick('t')
const sealed = db.prepare("SELECT * FROM event_edges WHERE to_id='a2'").all()
ok('tick 先扫悬空：被重切掉的件的边封口', sealed.length === 1 && sealed[0].valid_to && JSON.parse(sealed[0].reason).sealed === 'dangling', sealed)

// 8 关掉 → 回到今天
flag('event.causal.write', 'off')
const c3 = calls
mk('e1', '2026-12-05', '01:00', '01:10', 's1'); mk('e2', '2026-12-05', '02:00', '02:10', 's1')
flag('events.cut.v2.2026-12-05.doneAt', 'x')
await w._causalLinkTick('t')
ok('关开关：立刻停手（0 新调用）', calls === c3)

console.log(`通过 ${pass} / ${total}`)
process.exit(pass === total ? 0 : 1)
