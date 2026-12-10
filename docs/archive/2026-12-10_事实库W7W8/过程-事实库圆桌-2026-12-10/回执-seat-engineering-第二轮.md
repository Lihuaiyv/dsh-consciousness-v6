# 回执 · seat-engineering · 第二轮（技术对撞）· 2026-12-10

> 来源：子代理 seat-engineering 第二次回执原文（lead 代存，未改字）。

## 1. 选边

| 点 | 站 | 理由 + 数 |
|---|---|---|
| C1 | **A 一步** | 三关已经是「quote 100% 连续子串」，改写必被 reject；两步多 1 次/夜，且第二步要等第一步 span，只能串行 `await`——`enqueue` 遇 `als.getStore()` 就地执行（`local_gateway.js:258`），嵌套会绕队列。`quote_miss>30%` 我再改站两步。 |
| C2 | **B 原话+槽位** | value ≤40 字；`subject_key` <3 字（「猫」）trigram 查不到，读口把 value 拼进 `buildSearchText` 兜。 |
| C3 | **第三条** | 本地 `chatBody` 只传 `format:'json'`（Ollama JSON 模式），**不是 schema，valid_from 强制不了**；只能 prompt 给 `TIME_WORDS` 让模型选，解码后 `^\d{4}-\d{2}-\d{2}$` + 反解回 quote，否则 `rejected.time_unresolved`；真要强制得让 `format` 收对象——加口子，W7 不做。 |
| C4 | **A 指纹+0.85** | 字级不词级；向量不上（embed 队列成本 + 0.6b 中文没校准）；多值白名单写死 `{preference,project}`。 |
| C5 | **第三条** | 数见下。 |
| C6 | **A trigram+两跳** | PPR 驳回；2 条/140 token。 |
| C7 | **第三条** | explicit 单件可升，但 `single_evidence=1` 只进影子池，第二证据才升；单件占比 >30% 说明门槛松。 |
| C8 | **A 写死 6 类** | 第 7 类先记 `rejected.enum_miss`，占比 ≥5% 再谈数据驱动。 |

**C5 调用数/墙钟**：同日 3 跑＝生产 3 次/夜（20~60s/次 → 1~3 min），实验 30 件×3=90 次≈12 min；两日重放＝2 次/周，但日历跨 7 天，**1 小时压不进去**；单跑+抽检＝1 次/夜 + 人工 20 条≈15 min。90 次本来就在 1 小时内 → **1 小时不是约束，日历天数是**：本周最小实验直接同日 3 跑。

## 2. 要抄的一条

Mem0 的「先指纹后模型」＋ AtomMem 归一，落 `fact_candidate.js` 的 `normalize()`/`fingerprint()`：
`subject_key = NFKC(subject).replace(/\s/g,'').toLowerCase()`（两/俩→2）；`fp = sha1([subject_key,predicate,value_key,polarity,valid_from].join('|'))`。同日同 fp 只留最长 quote，模型只处理 0.85 残余（≤10 对/天）。

## 3. 最想按在地上打的一席

**验收席**。「两日重放 ≥80% key 一致」与 `retain_days=7` 自相矛盾：day7 跑之前 housekeeping 已把 `memory.fact.candidates.shadow.<day1>` 删了，对照表不在，留存 ≥70% 无从算；若靠重跑 day1 的料，那已经是同日对照、不是两日重放。要么 `retain_days≥9`，要么对照写 `scratch/w7/out/`、flags 只留生产账。

## 4. 让步

抽取席若给出真实 6k 批次里一步的 `quote_miss >30%`（或 2 跑 predicate 不一致 >20%），我改站两步，吃下 +1 次/夜。
