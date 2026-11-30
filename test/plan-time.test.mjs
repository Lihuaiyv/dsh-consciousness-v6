/**
 * 动机页上的钟固定是北京时间。库存 UTC，14:19Z 必须显示成 22:19。
 */
import assert from 'node:assert'
import { formatPlanTime } from '../src/modules/motivation.js'

assert.equal(formatPlanTime('2026-11-24T14:19:00.000Z'), '2026-11-24 22:19')
assert.equal(formatPlanTime('2026-11-24T16:30:00.000Z'), '2026-11-25 00:30')
assert.equal(formatPlanTime(''), '')
assert.equal(formatPlanTime('不是时间'), '不是时间')
console.log('通过 4 / 4')
