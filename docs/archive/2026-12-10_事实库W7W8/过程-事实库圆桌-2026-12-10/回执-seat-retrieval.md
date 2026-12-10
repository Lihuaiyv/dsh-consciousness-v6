# 回执 · seat-retrieval（检索与读口席）· 2026-12-10

> 来源：子代理 seat-retrieval 收尾消息原文（lead 代存，未改字）。
> 说明：它指出 `设计-事实库重画` 与 `圆桌-事实库算法` 在上一级目录，按实际路径读的——属实。

## 1) 我的算法主张

**① 事实进 FTS：不新建表，把结构折进 `buildSearchText`。** `memory_fts` 只有一列 `text`（`db.js:31`，`tokenize='trigram'`），而 `id` 是 `UNINDEXED`——`ops.js:27` 已经记过这个坑：拿 `id` 点查会退化成「外层一行、内层整表扫」，8255 行 × 5.2MB ≈ 43GB。所以我不建 `fact_fts` 给事实用，而是把 `search_text` 拼成「正文 + `subject_key` + `value` + `terms`」——`memory.js:45` 的 `buildSearchText` 本来就三拼（原文+去重键+同义词卡），加两段即可，`memory.js:264` 那行写入不动。切词不切：中文靠 trigram ≥3 字，`subject_key` 归一后不足 3 字的（「猫」「猫叫团子」）走 `retrieve.js:230` 的 2-gram LIKE 兜底。**事实必须带「来自哪件 + 一句原话」**，这句原话只走 `memory_support.quote`，不进 FTS。

**② 两跳只在命中后现算，不进索引。** fact 命中（`evidenceOf` 过门，工具路 `FLOOR=0.12`，`recall_tool.js:52`）→ `memory_support(memory_id→fragment_id, quote)` → `fragments` → `event_members(fragment_id→event_id)` → `events_v2.title`。`event_members` 有 `fragment_id` 索引（`db.js:348`），反查是主键级一跳，全表最多一次。**不许把件塞进 FTS**：一个碎片命中会带出整件事，脏率会炸。W7 影子期没有 `memory_support`（我 grep 过 `src/`，这张表还不存在），回退到今天已经在用的 `memory_items.source_turn_id → fragments`（`recall_tool.js:511`）。

**③ 和 `events_v2` 候选池不打架：不新增 source，不合并计分，只按出处去重。** 现在 `read_port` 一轮只出一条（`read_port.js:40 pickOne`），事件·记忆·因果线在 `candidate_pool.js:130` 按 `score` 抢。我的做法：事实走 `memory` 这一路（type='fact' 的 `memory_items` 本来就在 `recall_tool.js:155` 的 `memoryChannels` 里），score 口径和 RRF（K=60）一个字不动；去重键改成「出处」——如果一条事实的二跳落到的件，正好是本轮已选中的 event 候选，这条事实降成「副一句」（只留出处、不带原话）或直接丢。**合并计分我不做**：事件的 score 是「想头×权重」口径，事实是 `evidenceOf` 的 0–1，混起来就是 11-13 之前「六条通道各拼各的抢同一个 800」。

**④ 注入预算：事实最多 2 条、每条两行、合计 ≤140 token。** 出处行 ≤30 字，事实行 ≤40 字（沿用 `read_port.js:59` 的 60 字契约拆成两行）。这 140 从 `memory.inject.budget`（800，`kernel.js:257`）里切，**不新开 budget key**——`planner.js:24` 的 `order` 只认 `['memory','event']`，加 source 要同时改 order 和 budgets 两处，且 `planner.js:46` 是「整条超就丢、不切半」。工具路不受此限，`k` 默认 6 不变。

**⑤ 冷启动读什么：什么都不变，一个字都不加。** W7 影子期事实一条都进不了库（A5），所以读口必须能空着跑：memory 层照旧、`seedsV2` 事件层照旧、raw 层照旧；`renderRecall` 里不出现「暂无事实」这种占位。判据就一条机器可查的：`memory.facts.v2=off` 与 on 但零事实时，同一批问话的 `items` id 序列必须逐项相等。

## 2) 接缝

`src/modules/memory.js:45`（`buildSearchText` 加两段）、`:264`（FTS 写入不动）、`:245-252`（`same_entity` 边现状：只有实体一层）；`retrieve.js:201`（`searchFacts`）、`:122`（`evidenceOf`）、`:127`（3-gram 不中时 2-gram ×0.3，这条是我下面「固定两跳」的挡箭牌）；`recall_tool.js:155 / :262 / :462 / :511`；`read_port.js:59`；`candidate_pool.js:84 / :130`；`db.js` 加 `memory_support`（W8）；`visibility.js` 的 `forgottenItemIds` 必须认得 `fragment_id`——`recall_tool.js:247-249` 那条注释就是「`chat:cht_*` 整类漏过忘口」的前例，别再犯。开关：`memory.facts.v2`（与 `memory.judge.enable` 同开同关，`nightly.js:386`）、`memory.facts.candidate.shadow`、`read.port.unified`、`read.port.v2`、`memory.inject.budget`。

## 3) 怎么验

- **命中率**：从 590 条 fact 里抽 60 条，用它的 `subject`/`value` 造问句，只读副本上跑 —— **hit@1 ≥40%、hit@3 ≥65%**（新路基线是 0，因为没有这条路；脚本 `scratch/w8/eval-fact-hit.mjs`）。
- **命中条数中位**：注入路**每轮事实条数中位 = 1**（上限 2），若中位变成 2 就说明它在抢名额；工具路 fact 层实际返回中位 ≥2。
- **脏率**：先机器验 `value ⊂ quote` **100%**，再人工抽 20 条看「这句原话是不是本人的话」→ **脏 ≤5%**。
- **预算字节**：事实占 ≤140 token（≤800 的 17.5%）；整块注入 token **中位涨幅 ≤10%**（AGENTS §1.4 的重设计线）；`read.port.pick` 事件里 `chars ≤60` 可复查。
- **回归**：零事实时 id 序列相等；`node test/run-tests.mjs` 全绿（2524）。

## 4) 最想让另一个席位回答的一个问题

**事件与叙事席**：一条事实的 `value` 恰好是某件 `title` 的子串时，你判它「该进事实」还是「该留在件里」——给我判据，不要举例。

## §八 路径对比表

| 候选路径 | 出处 | 在我们这儿的代价（代码量/调用/维护） | 适配度（卡 A1–A6 哪条） | 选/不选 |
|---|---|---|---|---|
| **R7 HippoRAG / PPR 多跳** | NeurIPS 2024 HippoRAG | 要一张真图：种子 + 边 + 迭代 PPR。单库 SQLite 上 PPR 只能 JS 里跑循环或写递归 SQL；更硬的是**边从哪来**——`memory_links` 现在只有 `same_entity`（`memory.js:245`），`event_edges` 是已冻结的 `hot_events` 边，1,332 件 + 590 事实的规模撑不起「一张能走两步以上的图」 | 卡 **A2**：PPR 给的是「相关」，不是「哪一句原话」；卡 **A4**：这是读侧，本周只碰写侧 | **选形态，不选实现**（见下） |
| R10 GraphRAG 社区摘要 | ACM GraphRAG | 社区检测要全量重跑（Leiden/Louvain）+ 多级摘要要模型调用；38,634 碎片，一次重跑是小时级，块 3（`BLOCK.night`）一晚上塞不进 | 卡 **A5**：它产出的是新摘要，不是影子，顺序会反；且它答「跨很多件」——A1 说那是日记/动机库的活 | 不选 |
| R8 A-MEM 写入即连 | NeurIPS 2025 | 「写入即连」= 每写一条事实多一次找邻居 + 建边；我们已有 `memory_pair_judge`（`db.js:70`）+ `conflicts`，它的「结构化笔记」其实就是 R4 六路 | **部分可用**：要抄的是「写入即判关系」，不是「连边」；连边会卡 **A4**（写侧要跑邻居扫描，且边只有实体一层，走不出第二跳） | 抄判关系，不抄连边 |
| **（我选的）trigram 命中 + 固定两跳** | R7 的检索形态 + R2 的事件层兜底 | 加 1 个 `memory_support` 表、2 个 SQL、0 次模型调用、0 张图；`buildSearchText` 加两段 | 全条都过：A2 靠 `quote`，A3 靠只封口，A5 靠影子，A6 不碰模型 | **选** |

**我选哪条、为什么不是另外两条、我改它哪一处**：我选 R7 的**多跳召回形态**，但不选它的 PPR 实现——用 `memory_fts` 的 trigram 命中当种子，用 `memory_support → fragments → event_members` 当那两跳。不选 R10，是因为它的产物是摘要、会动 A5 的影子顺序，而且「跨很多件」本来就是动机库的活；不选 R8 的连边，是因为我们 `memory_links` 只有实体一层（`memory.js:245-252`），连了也走不出第二跳，等于白付写侧成本。**我改它的一处**：把 PPR 的随机游走换成**固定两跳 + 现成的 0.3 折扣**（`retrieve.js:127`，3-gram 不中时 2-gram 打三折）——让「二跳带出来的件」在打分上天然低于「字面直接命中」，不用迭代收敛也不会跑偏。

**本轮不上图，所以不动锚。** 什么时候才上 PPR，门槛是四个数字同时满足：① 事实库 active ≥**3,000** 条且 `memory_support` 回链率 ≥**90%**；② 单次 `memory_search` 两跳查询 p95 >**120ms**（工具超时是 20s，120ms 是「还有余量再花」的界）；③ hit@3 连续两周 <**65%**，且人工抽查里 ≥**30%** 的 miss 属于「要跨两件以上才拼得出」；④ `memory_links` 非 `same_entity` 的边 ≥**5,000** 条。缺一条就继续两跳——**真上 PPR 会动锚**：它会改「谁先被想起来」的顺序，也就是改注入，A4 和 A5 都要重新过一遍。
