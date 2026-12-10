/** W5 尾巴：判边 tick 锁改成原子 UPSERT。假库。 */
import { acquireTickLock, releaseTickLock } from '../src/modules/event_causal_link.js'
import { makeDb, checker } from './lib-causal-fixture.mjs'

const { ok, done } = checker()
const T = makeDb('lock')
const { db } = T

const a = acquireTickLock(db, { by: 'a' })
ok('第一次拿锁：拿到 token', typeof a === 'string' && a.length > 0, a)

const b = acquireTickLock(db, { by: 'b' })
ok('锁被占：第二个人拿不到', b === null, b)

// 造一把过期锁，应该能拿到
db.prepare("UPDATE flags SET value=? WHERE key='event.causal.link.busy'").run(JSON.stringify({ by: 'x', at: Date.now() - 31 * 60e3, token: 'old' }))
const c = acquireTickLock(db, { by: 'c', ttlMs: 30 * 60e3 })
ok('锁过期：能拿到新锁', typeof c === 'string' && c !== 'old', c)

// release 只动自己的：用错 token 不删
releaseTickLock(db, 'not-mine')
const still = db.prepare("SELECT value FROM flags WHERE key='event.causal.link.busy'").get()
ok('release 错 token：锁还在', !!still, still && still.value)
releaseTickLock(db, c)
const gone = db.prepare("SELECT value FROM flags WHERE key='event.causal.link.busy'").get()
ok('release 自己的 token：锁清掉', !gone, gone && gone.value)

T.close()
done()
