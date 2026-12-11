// W9 前置：软刀 node 版（纯函数）回归，2026-12-11。
// 运行：node test/w9-softknife.test.mjs
import { SF, normalize, topComponent, targetBlocks, distance, hac, cutK, namePrompt, parseName } from '../src/modules/softknife.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)) }
}

// 两簇：A 集中在 0/1 维，B 集中在 2/3 维；各带一点噪声。
const A = [[1, 0.2, 0, 0.1], [0.9, 0.15, 0.05, 0], [1, 0.1, 0.1, 0.05], [0.95, 0.25, 0, 0.02], [0.88, 0.1, 0.02, 0.08], [1.0, 0.3, 0, 0.1], [0.92, 0.2, 0.04, 0.06], [0.97, 0.12, 0.01, 0.03]]
const B = [[0, 0.1, 1, 0.2], [0.05, 0.05, 0.9, 0.15], [0.1, 0, 1, 0.1], [0, 0.2, 0.95, 0.25], [0.02, 0.1, 0.88, 0.1], [0.04, 0.0, 1.0, 0.3], [0.08, 0.12, 0.92, 0.2], [0.0, 0.08, 0.97, 0.12]]
const recs = [...A, ...B].map((vec) => ({ vec }))
const n = recs.length

// 1. 目标块数
check('targetBlocks(0)=0', targetBlocks(0) === 0)
check('targetBlocks(24)=6（24/8=3 → 下限 6）', targetBlocks(24) === 6)
check('targetBlocks(80)=10（80/8）', targetBlocks(80) === 10)
check('targetBlocks(10)=6（1.25 round=1 → 下限 6）', targetBlocks(10) === 6)

// 2. 归一化与主成分方向
{
  const v = normalize([3, 4])
  check('normalize 长度', Math.abs(Math.hypot(...v) - 1) < 1e-12, v)
}
{
  const comp = topComponent(A.map((v) => v.slice(0)), 40)
  check('topComponent 返回单位向量', Math.abs(Math.hypot(...comp) - 1) < 1e-9, comp)
}

// 3. 距离矩阵
const D = distance(recs, SF.DEFAULT_W)
check('distance 尺寸 n×n', D.length === n && D[0].length === n)
{
  let sym = true
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (Math.abs(D[i][j] - D[j][i]) > 1e-12) sym = false
  check('distance 对称', sym)
}
{
  let diag = 0
  for (let i = 0; i < n; i++) diag += Math.abs(D[i][i])
  check('distance 对角为 0', diag === 0)
}
{
  let okRange = true
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const v = D[i][j]
    if (!(v >= 0 && v <= 1.5)) okRange = false
  }
  check('distance 值域 [0, 1.5]（无 inner）', okRange)
}

// 4. 无 inner 也能算；w=1 只走语义
{
  const d1 = distance(recs, 1)
  check('distance w=1 可用', d1[0][8] > 0.1, d1[0][8])
}

// 5. 层次聚类
const blocks = hac(D, 2)
check('hac(D,2) 块数=2', blocks.length === 2, blocks)
check('hac 覆盖全部索引', JSON.stringify(blocks.flat().sort((a, b) => a - b)) === JSON.stringify([...Array(n).keys()]))
{
  check('hac(D,2) 两块大小之和=n', blocks.reduce((s, b) => s + b.length, 0) === n, blocks)
}

// 6. 刀口
{
  const K = cutK(D, 6)
  check('cutK 返回整数且在 [2, n-1]', Number.isInteger(K) && K >= 2 && K <= n - 1, K)
}
{
  const small = distance(recs.slice(0, 4), 1)
  const K = cutK(small, 6)
  check('cutK 小样本 n=4 落在 [2,3]', K === 2 || K === 3, K)
}
{
  const K = cutK(D, 6)
  const bs = hac(D, K)
  check('hac(D,cutK) 块数=K 且覆盖', bs.length === K && bs.flat().length === n, { K, got: bs.length })
}

// 7. 起名提示词与回包解析
{
  const p = namePrompt(['甲这句话'], ['乙那句话'])
  check('namePrompt 带总结动机', p.text.includes('甲这句话'))
  check('namePrompt 带轮内动机', p.text.includes('乙那句话'))
  check('namePrompt 带 JSON 要求', p.system.includes('{"name"'))
}
{
  const r = parseName('好的：{"name":"睡晚","motive":"想多陪一会儿"} 完')
  check('parseName 取 name/motive', r.name === '睡晚' && r.motive === '想多陪一会儿', r)
  const bad = parseName('不是 JSON')
  check('parseName 坏回包给空串', bad.name === '' && bad.motive === '')
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
