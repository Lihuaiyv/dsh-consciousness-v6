/** I6/I8 的接线检查：feel 读口乘子（≤5%）、cf 开关读取。纯函数。 */
import { feelBoost } from '../src/modules/event_causal_read.js'
import { cfFlag } from '../src/modules/event_causal_link.js'
import { makeDb, checker } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const edge = (fd) => ({ pull: 0.7, confidence: 0.8, reason: JSON.stringify({ feelDelta: fd }) })
ok('没 feelΔ 的边：乘子 = 1（行为不变）', feelBoost({ pull: 0.7, confidence: 0.8, reason: '{}' }) === 1)
ok('Δ=+0.3：乘子 > 1 且 ≤ 1.05', feelBoost(edge(0.3)) > 1 && feelBoost(edge(0.3)) < 1.05, feelBoost(edge(0.3)))
ok('Δ=−0.3：乘子 < 1', feelBoost(edge(-0.3)) < 1, feelBoost(edge(-0.3)))

const T = makeDb('cf-flag')
const { db } = T
const set = (v) => db.prepare("INSERT INTO flags(key,value) VALUES('event.causal.cf',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(v)
ok('cf 开关默认关', cfFlag(db) === false)
set('on')
ok('cf 开关 on 读得到', cfFlag(db) === true)
T.close()

done()
