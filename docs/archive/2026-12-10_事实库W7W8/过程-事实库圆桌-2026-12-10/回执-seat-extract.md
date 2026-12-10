# 回执 · seat-extract（抽取席）· 2026-12-10

> 来源：子代理 seat-extract 收尾消息原文（lead 代存，未改字）。
> 它自述：R1 只读到摘要页（PDF 拉不动），不装看过全文；把 R2 读成 TriMem（三种粒度并存）。

## 一、我的算法主张

1. **抽取只指位置，不下结论。** system 只给槽位、零例子；输入碎片带 `frag_id`。输出：
`{"facts":[{"frag_id":"","quote":"","subject":"","predicate":"","value":"","kind":"","polarity":"+","valid_from":"","derived":0}]}`
predicate/kind 各 6 枚举，`format:'json'`、temperature 0、seed 42。不写「值不值得留」。
2. **quote 核验 = 连续子串，不接受 30% 的宽松兜底。** strip（去空白+NFKC）后三条同时成立：`frag.text.includes(quote)`、`len≥8`、`quote.length === longestRun(quote,frag.text).length`；`value` 必须是 quote 子串；`valid_from` 必须能反解回 quote 里出现过的时间词。因果链的 `verifyEvidence` 那套 0.3 相似度兜底不许用在这里。
3. **归一用查表方式，代词不猜。** 代词优先取同一轮中往上数 3 个碎片内的实名（relations.name 优先）；取不到就令 `subject_key=null`，记为 `rejected:pronoun_ambiguous`。相对时间用 localDay() + 词表、日界 04:00，只认 YYYY-MM-DD。数字把中文转成阿拉伯数字、「两/俩」转成 2。`fp=sha1(subject_key|predicate|value_key|polarity|valid_from)`。
4. **三采样按指纹做多数投票。** 同一批次跑 3 次，指纹（fp）达到至少 2 票才算 stable；相同 fp 只保留逐字匹配最长的那条 quote；没达到稳定标准的进 singles，只计数。`stable_rate=|stable|/|union|`。
5. **记账分三层；W7 一条都不写 `memory_items`。** 单条 `rejected[{reason,frag_id}]`（7 类：quote_miss / quote_short / value_not_in_quote / enum_miss / pronoun_ambiguous / event_null / dedup）；单步 push 进 pipeline_runs；单日快照落 per-agent param `memory.fact.candidates.<day>`——getFlag/setFlag 是全局 key，多 agent 会串。

## 二、接缝

- `nightly.js` 的 `runNightly` / `push()`（L158）：参照 `causalLinkStep`（L105）的影子开关写法加一步；
- `model.js` 的 `EXTRACT_SYS`（L21）不复用，另起常量；
- `local_gateway.js` 的 `gatewayChat`（L500–524）**会丢掉 `block` 参数**（`local_llm.js` L85 注释说必须透传），块归属只能靠 label 前缀——所以 label 必须写 `batch:fact-candidate`（`queue_policy.js` L88），写成 `fact:*` 会掉进 B1 聊天块；
- `memory.js` 的 `addMemory`（L183）：W7 不碰；
- `memory_support`：在全仓库 grep 为 0 处，**这个表还不存在**；W7 先存 `fragment_id+quote+fp`，到 W8 升格时才写。这样不会绕过 A2：先把左边一半落下来，右边再补 memory_id；
- `features.js` 的 `ingest` L599–607（`memory.legacy.fact` 短路）：不碰；`extract_queue.js`：不碰。

## 三、怎么验

① 用 `scripts/check-fact-candidates.mjs` 出 `schema_valid ≥0.98`；② 同一脚本出 `quote_hit=1.00`、`value_in_quote=1.00`（旧 502 条基线 12.0% 作对照）；③ 人工抽 40 条（代词/时间各至少 10）：`pronoun_correct ≥0.90`、`date_correct ≥0.95`；④ 连跑 3 次：`stable_rate ≥0.50`、`union ≥20`（C2 基线 0）；⑤ 跑完后 `memory_items` diff=0、`applied`=0、pipeline_runs 里有 fact_candidate，且 rejected 七类原因都出现过。

## 四、路径对比表

| 候选路径 | 出处 | 在我们这儿的代价 | 适配度（原意锚） | 选/不选 |
|---|---|---|---|---|
| 原子事实 + 定点指认 + 三采样投票 | R1 AtomMem | 净增 1 个夜间步 + 1 个常量 + 复用 verifyEvidence，约 300 行；每晚 3 次 14B、单次 ≤6k 字 | A5 卡的是「写 memory_items」，本条只落影子账，能过；A2 靠 frag_id 先落一半 | **选** |
| ADD/UPDATE/NOOP 四操作 | R6 Mem0 / LangMem | 每次写入前多 1 次模型调用判操作，一晚 ≥10 次；改状态要写 memory_items | A5 直接卡死（W7 不许写）；A3 也卡（它要 DELETE/覆盖，我们只封口） | 不选 |
| 三表示并存 + TextGrad 自优化提示词 | R2 TriMem | 三张新表 + 要 response-quality 反馈回路和评测集；夜间块 3 一晚只有一步预算 | A4（本周只碰写侧）与 A6（块 3 一步）双重卡 | 不选 |

**我选第一条**：不选另外两条，因为四操作和 TextGrad 都要「写之前先算一次」；我只改它一处——把 AtomMem 依赖的 SFT 稳定抽取换成「模型指 frag_id + 连续子串 100% 核验 + 指纹三票」。影子账落 per-agent param、不建候选表（C-2 缓建），开关 `memory.facts.candidate.shadow` 默认 off，label `batch:fact-candidate` 固定在夜间块 3。

## 五、对事件席的回应

① 件 1,332 对碎片 38,634，约 3.4%；按每天 20 件 × 3 条 quotes 估，约 60 段，够 20 条出口，但覆盖不到碎片的三成。② 以碎片为源我接受，但要加三道闸：frag_id 由模型指认、quote 必须连续子串 100% 命中、value 必须在 quote 内；无件可挂的只进 singles 不升格。590 条的病是「改写 + 没有核验」，不是「源头是碎片」。

## 六、想问你一句（事件与叙事席）

三条都稳、quote 也逐字命中的候选，如果都落在同一轮的三个 fragment 上——你拿哪条可判的线说它算「件里的细节」、不许进事实？

## 补 · seed 更正（第二次答复原文）

**参数表两行改法（已核对代码）**

① **温度那格**：候选步固定 `temperature: 0`，并把 `flags.stats = {model, path:'local', prompt_sha, temperature:0, maxTokens, inputs_chars, calls:3, replay_agree, stable_rate}` 一并写进单日快照。理由是：本地 `gatewayChat`→`chatBody`（`local_gateway.js:441–464`）确实只认 temperature、没有 seed；而 host 侧 `HostLlmAdapter.complete`（`model.js:746–750`）在解构时就把温度固定为 `0.3`，改不动。所以候选步**必须走本地**，一旦临时走 host，stats 就记 `path:'host'`，并标记「温度不可控」。（顺带：`Number(null)=0`，本地不传时其实也是 0，所以显式写 0 是为了让这个值能被记录、能核对，并非依赖默认值。）

② **seed 那格：没定**（两条路径都不透传；`src/` 里 grep `seed` 在模型链上零命中）。口径随之改为：连跑三次算出来的稳定率，测的是**模型自一致 × 指纹收缩**，不是种子复现。因此参数表不再写 seed，改加一个基线参数 `replay_agree`。

**会影响 stable_rate ≥50% 的口径吗？影响「它证明什么」，阈值不动。**

- 50% 仍保留：三次跑、同 fp ≥2 票、`stable_rate=|stable|/|union|`。
- 但必须先测基线：同一批 6k 字**在同一次运行里重放两次**，`replay_agree = 同 fp 的比例`；要求 **≥0.8** 才认 50% 可比。低于 0.8 就说明模型自己都不自一致，50% 判不出来 —— 这时停 W7、调提示词，不把责任推给设计。
- C2 的 0% 是自由文本 + 无指纹，本来就算不出交集；这次不同在于「frag_id 定点 + 连续子串核验」把变量压到只剩「模型选哪句」，所以 50% 是能证的。硬说它代表「可复现」我认不了，只能说「同一输入下可重复的候选比例」。

我上一条回执里 `seed=42` 那句作废，以这两行准。

