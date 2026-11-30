/**
 * 判断层材料的顺序。
 * 库按「新的在前」交出来。拼进提示词时要改成从旧到新，
 * 因为读的人用 slice(-3) 取最后三份，并写明最后一条才是刚发生的。
 */
import assert from 'node:assert'
import { buildMaterial } from '../src/modules/affect_v4_shadow.js'

function fakeDb({ turns = [], affairs = [] } = {}) {
  return {
    prepare(sql) {
      const s = String(sql)
      return {
        all() {
          if (s.includes('FROM chat_turns')) return turns
          if (s.includes('FROM affair_rows')) return affairs
          return []
        },
      }
    },
  }
}

const turnsDesc = [
  { role: 'user', text: '第三句', created_at: '2026-11-24T03:00:00.000Z' },
  { role: 'agent', text: '第二句', created_at: '2026-11-24T02:00:00.000Z' },
  { role: 'user', text: '第一句', created_at: '2026-11-24T01:00:00.000Z' },
]
const affairsDesc = [
  { text: '第五件' },
  { text: '第四件' },
  { text: '第三件' },
  { text: '第二件' },
  { text: '第一件' },
]

const mat = buildMaterial(fakeDb({ turns: turnsDesc, affairs: affairsDesc }), 'a1', '刚说的这句')
assert.deepEqual(mat.quotes, ['第一句', '第二句', '第三句', '刚说的这句'])
assert.deepEqual(mat.lines.map((x) => x.text), ['第一句', '第二句', '第三句', '刚说的这句'])
assert.deepEqual(mat.summaries, ['第一件', '第二件', '第三件', '第四件', '第五件'])

const earlier = mat.summaries.slice(-3)
assert.deepEqual(earlier, ['第三件', '第四件', '第五件'])
assert.equal(earlier[earlier.length - 1], '第五件')

const one = buildMaterial(fakeDb({ affairs: [{ text: '仅一件' }] }), 'a1', '')
assert.deepEqual(one.summaries, ['仅一件'])
const none = buildMaterial(fakeDb(), 'a1', '')
assert.deepEqual(none.summaries, [])
console.log('通过 7 / 7')
