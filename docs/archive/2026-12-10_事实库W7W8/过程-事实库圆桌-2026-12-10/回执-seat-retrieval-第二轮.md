# 回执 · seat-retrieval · 第二轮（技术对撞）· 2026-12-10

> 来源：子代理 seat-retrieval 第二次回执原文（lead 代存，未改字）。

先钉一个数：`dfWeight` 里「只出现 1 次」的抓手权重是 **1.0**（`event_causal_link.js:335`），线是写死的 **0.62**（`candidate_pool.js:113`）；`pickOne` 还要求线的 id 等于最高分候选才优先（`:152`）。所以 D147「0.62 抢不过」是死局，调分救不了。

## 1) 选边

| | 选边 | 一句理由 + 数 |
|---|---|---|
| C1 | 两步（先标 span，再灌槽） | 一步就出改写，直接违反「quote 是连续子串」；现有逐字率 12%，一步的期望上限就是它。 |
| C2 | 「一句原话 + 槽位」，value ≤20 字 | 超 20 字是摘要不是值，进 `rejected.value_long`。 |
| C3 | 规则反解优先；反解不出标 `approx=1`，进库不进注入 | 「今天/刚才」拒收；「8 点起」必须进，否则 C7 无解。 |
| C4 | 都不站：指纹 + **数字硬闸** + 区间相交 | 纯 0.85 在中文时间值上双向出错（见下）。 |
| C5 | 日常 k=1 + 事后抽检 | replay@3 是把噪声平均掉；只加一条：单票 fp 记 `unstable`，不丢。 |
| C6 | 固定两跳（A 边），但**事实不占主位** | 分工不改分。 |
| C7 | 允许 explicit 单件升，封 `kind=boundary` + 注入 ×0.7 | 「以后都 8 点起」等第二次，可能永远等不到。 |
| C8 | 写死 6 类 + `kind_other` 兜底计数 | 一周 ≥5 条再议；旧 590 条按词表映射，映射不上留空。 |

## 2) 要抄的一条

R7 的**首尾两段**（种子识别 → 重排），中间 PPR 换成三条 IN 查询：`retrieve.js` 新增 `twoHopEvidence(db, aid, factRows, {budget=2})`：

```
跳1  memory_support(memory_id IN …) → fragment_id, quote
跳2  event_members(fragment_id IN …) → event_id → events_v2.title
打折 e_final = min(e_lex, 0.55)  当二跳件 ∈ 本轮已选中的件
```
`memory_support` 建 `(fragment_id)` 索引（HIDE 级联要反查），`memory_id` 是 PK 前缀不用再建。

## 3) 最想按在地上打的一席

**时间与真相席的 C4**：纯指纹 + 0.85 编辑相似度在中文**时间值**上双向出错。
- 不该并却并：「我以后都 8 点起」vs「我以后都 9 点起」，各 7 字、距离 1，`sim = 1 - 1/7 = 0.857 ≥ 0.85` → 判重复 → 9 点起被吞成一条 support，**新规则静默丢失**。
- 该并不并：「8 点起」vs「8 时起」，各 3 字、距离 1，`sim = 0.667 < 0.85` → 同义重复进库，且 `value_key` 不等、`conflicts` 也不开。

**修法（向量不上）**：
```
slot(v) = 归一后的 (数字,单位) 多重集排序串     // 时/点/点钟 同一单位
if (slot(a) !== slot(b)) return 'different'
if (length < 6) return a === b ? 'duplicate' : 'different'
return sim(a,b) >= 0.85 ? 'duplicate' : 'different'
```
向量不上的三条数：① 走 `local_gateway`（A6），影子期 3 采样就是 3 倍 embed；② `memory_vec` 已停写、`vector_index` 已归档、`canEmbed()` 常关（`recall_tool.js:440`）；③ 三元组字面重合天然高，向量救「说法完全不同」是动机库的活。

**C2 短 key**：`subject_key` 是给指纹和去重用的，不是给 FTS 用的；<3 字走 `retrieve.js:230` 的 2-gram LIKE 兜底 + 小表缓存逐字 `includes`；短 key 必须带 aliases，让长的那半进 trigram。

**C6 事实不压标题**：主位只在 event/memory/thread 里选，分数口径与 0.62 一个字不动；事实只做副句（事实行 ≤40 字 + 出处行 ≤30 字，共 70 字，塞进 `event.inject.budget=400`）。副句只在三种时候出：①主位是 event 且这条事实的 `event_id` 集合不含主位那件；②主位是 memory 且 `subject_key` 不同；③主位是 thread。其余降成「只带出处、不带原话」或不出。事实能压标题的唯一入口是工具路 `memory_search`（按 `evidenceOf` 排序），**禁止**在 `candidate_pool` 给事实编新常数。

## 4) 让步

若时间席拿 40 对人工样本证明「数字硬闸先行」把「8 点起床/八点起床」这类同义对误判 >2 对，就改成「先归一（含单位表）再比 slot」；≤2 对不让——那条闸挡的是静默丢规则，比同义重复贵。
