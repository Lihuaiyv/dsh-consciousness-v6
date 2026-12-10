# 交叉拆台 · seat-time · 2026-12-10

**① 对三席各一条最狠反例**

- **打检索席的 `slot()`**：它只抽（数字,单位），缺方向/极性。「我 8 点**前**睡」vs「我 8 点**起**」数字单位全同、bigram 相似只有 0.33 < 0.85 → 落「取代」，「8 点前」被静默封口；40 对里这类 ≥3 对，先破它自己的 ≤2 对让步线。补 `dir∈{前,后,起,止}` 与 `polarity` 进签名。
- **打抽取席的锚点**：`i = frag.text.indexOf(anchor)`，同一句里出现两次就取第一个，而 `start/len` 按第二处算——span 合法、重切也一致，q 却指错句。三件断言缺「`count(anchor)===1`」。
- **打工程席的 fp**：`fp = sha1(...|valid_from)` 把 `valid_from` 算进去，而它由规则反解取 `fragment.created_at`；夜间步跨日补跑一次，同一条事实 fp 分裂成两条重复入库。

**② 打中我什么**：检索席 8/9 点那条我认（`valid_to` 缺失时区间判不了）。改两处：`slotSig` 提到 0.85 之前；签名补 `dir`+`polarity`+单位表（时/点/点钟归一）。

**③ 抄一处**：抄 verify 席「approx 超 30% 停用时间槽」→ 落 `resolveValidFrom` 熔断：一批 approx 占比 ≥30% 本批不写 `valid_from`，记 `rejected.time_approx_excess`，开关 `memory.facts.time.approx_max=0.3`。

**④ 照抄的 C4 顺序**

```js
function relate(a, b) {
  if (a.subject_key !== b.subject_key) return '无关'
  if (a.predicate !== b.predicate) return '无关'
  const sa = slotSig(a.value), sb = slotSig(b.value)      // 数字+单位+方向+极性
  if (sa !== sb) return overlaps(a, b) ? '矛盾' : '取代'   // 矛盾只登记，不封口
  if (!overlaps(a, b)) return '取代'
  if (bigramSim(a.value, b.value) >= 0.85) return '重复'
  return '并存'                                            // 同签名不同措辞：两条都留
}
```
