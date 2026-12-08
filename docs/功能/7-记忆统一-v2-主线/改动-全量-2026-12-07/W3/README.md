# W3 · 读链：读活库 + 一个出口（2026-12-08 起）

> 计划 [W3 节](../全量设计-2026-12-07/计划-全量施工-2026-12-07.md) L99-109。改动流水只记本目录。

## 六步（按做的顺序）

### W3-1 联想种子切活库（`read.port.v2`）
- `candidate_pool.collectCandidates` 的事件源：`off` 走旧路（`recallEventsSafe` → `hot_events`）；`on` 走 `seedsV2`（`events_v2` + 抓手撞）；`shadow` 两边都算、只记账不改注入。
- `want` 降权到 0（新种子不拿 `hot_events` 的想头）。
- 验：`read.port.v2=on` 时候选 `source='event'` 的 id 全是 `ev2_`；shadow 不改变 `out`。

### W3-2 T2 = 件、`recent` 来源
- T2 检索读件（`events_v2` 的 title/summary/抓手），`memory_search` 加「件」层。
- `recent`：今天还没被切成件的碎片（BM25，2 天）；`raw`（T4）一等来源 + 独立配额。
- 验：问「今天」能出最近的碎片；问旧事出件。

### W3-3 planner 与预算表（先影子）
- 接线 `planner` / `inject_budget`，只记账不改注入；块字节中位 ≤ 4,699。
- 验：记账有行、注入字节不变。

### W3-4 两壳合一
- `buildInjection(ctx, channel)`；`chatReply` 壳不再自己取数；`clampInjection` 三处修。
- `prefetchEmbedding` 门到 `vectorEnabled`。
- 验：两壳同 ctx 出的注入块一致。

### W3-5 queue_policy（P-07，收尾）
- `blockOf`/`blockOfTask` 加 `embed:` 分支（`embed:vector`/`embed:intent-*` → chat；`embed:motive`/`embed:night`/`embed:split` → night）；`gatewayEmbed` 加 `block` 形参；`check-queue-blocks` 加用例。

### W3-6 验收
- `check-read-exit`：`events_v2` 种子 + `event.inject` 同轮成对；冻结 780 句 top1 ≥50%；`surfaced_items.ref_kind IS NULL` = 0（新写入）。

## 记录格式

## W3-1 · 联想种子切活库（2026-12-08 10:32）

- `candidate_pool.collectCandidates` 事件源加 `read.port.v2` 三态：`off` 旧路（`hot_events`）、`on` `seedsV2`（`events_v2` 抓手撞）、`shadow` 两边算只记账（`read.port.v2.shadow`）。
- `want` 在新路上降权到 0；候选带 `meta.v2=true`。
- 测试：`w3-seeds` 5/5（on 出 `ev2_`、want=0、撞到对件；shadow 不改注入但记账）。
- 踩到的坑：`cuesOf` 只认「带字母数字或 ≥3 字」的专名，两个汉字的抓手会被过滤——测试数据要用 ≥3 字的词。

## W3-1 · 联想种子切活库（2026-12-08 10:32）

- `candidate_pool.collectCandidates` 事件源加 `read.port.v2` 三态：`off` 旧路（`hot_events`）、`on` `seedsV2`（`events_v2` 抓手撞）、`shadow` 两边算只记账（`read.port.v2.shadow`）。
- `want` 在新路上降权到 0；候选带 `meta.v2=true`。
- 测试：`w3-seeds` 5/5。坑：`cuesOf` 只认「带字母数字或 ≥3 字」的专名，两个汉字的抓手会被过滤。

## W3-2 · T2 = 件、件层、recent（2026-12-08 10:37）

- `retrieve.searchEpisodes`：`read.port.v2=on` 时读 `events_v2`（title/summary/cues LIKE），`created_at` 用件的 `start_at`；off 仍读 `episodes`。
- `memory_search` 加 `event` 层（直接撞件 title/summary/cues），默认层 `['memory','raw','event']`。
- `memory_search` 加 `recent` 层：最近 2 天、还没被切成件的原文碎片（`NOT EXISTS event_members`）。
- 测试：`w3-t2` 3/3、`w3-recall-event` 4/4、`w3-recent` 3/3。
- 坑：层收集返回「列表的列表」，件层一开始返回单数组 → `filter is not a function`；层里条目要自带 `e`（工具门 0.12）才留得下。

## W3-3 · planner 影子（2026-12-08 10:40）

- `pickReadLine` 在 `inject.planner=shadow` 时调 `planInjection(kept)`，把 `tokens / bySource / dropped / picked` 写进 flag `inject.planner.shadow`；**注入内容一个字不改**。
- 测试：`w3-planner-shadow` 5/5。

## W3-4 · 预取门（2026-12-08 10:43）

- `prefetchEmbedding` 前面加 `vectorEnabled(db)`：开关关着时不再白烧网关队列。
- **两壳合一（`buildInjection(ctx, channel)`）登记未做**：网页壳走整段 `clampInjection`，`chatReply` 壳走 `packMemoryBlock + retrieve`，两种取数语义不同，硬并会伤注入，留到 W4 前单独一刀。

## W3-5 · queue_policy（2026-12-08 10:39）

- `blockOf` / `blockOfTask` 加 `embed:` 分支：`embed:vector` / `embed:intent-*` → 聊天块；`embed:motive` / `embed:night` / `embed:split` → 夜间块。
- `enqueue` 与 `gatewayEmbed` 加 `block` 形参并透传；`check-queue-blocks` 46 个调用点全过。

## W3-6 · 验收（2026-12-08 11:36）

- 新脚本 `scripts/check-read-exit.mjs`（只读真库）：
  - 近 7 天 `event.inject` **5**、`read.port.pick` **5** → 出口有量，PASS；
  - `surfaced_items` 近 12 小时 **76** 条，`ref_kind` 空 **0**（0%）→ PASS；全量 85,614 条空 100% 是加列前的历史行；
  - `events_v2` 1316 件、空标题 0。
- **780 句 top1 命中率**：评测集没接（`scripts/eval-memory-gold.mjs` 是旧 gold 口径）。自造口径试了三轮，数字都记下来，不粉饰：
  - 件 title 当 query → **100%**，自我循环，假绿，**不算数**；
  - 件成员原话 → 作品 top1 只 **12%**（同天多件互撞，top1 撞邻居真不属于错，口径不干净）；
  - 改用「top1 落在原话所属件的那一天」→ **32%**；
  - 加两处真修：件 summary 2-gram 当低价撞点（0.3/颗）、排序加 60 天半衰期时间衰减 → 同天口径升到 **36%**（正好该件 38/200）。
  - **仍没过 50%**。未命中清一色是「同一主题反复做」的件（12-07「记忆盘点」撞到 11-25 同主题老件）——这类句子的信息量不足以区分同主题的两件。要过线得靠人工 gold 或件级主题去重，不硬凑。

## 多视角审与修复（2026-12-08 11:46）

两个判官（横/竖）共 6 条，全修：

**横**
- **封口在读侧等于没做**：W2-2 打的 `status='收起'`，W3 三条新读路（`seedsV2` / `searchEpisodes(on)` / `eventLayer`）都没过滤。修：封口值改名 `status='closed'`（避开业务占位值「收起」），三处读路都加 `status<>'closed'`；真库 113 条从 `'收起'` 迁到 `'closed'`。
- **件层变吵**：`event` 层固定 `e=0.6` 等于不设门；改成按命中 bigram 数给分（1 颗 0.35 / 2 颗 0.5 / 3+ 颗 0.65）；`LAYER_LABEL` 补 `event/recent`。
- **recent 扫全表**：改成先 `f.day>=?`（走 day 索引）再 `LIKE`。

**竖**
- **忘口只装在网页壳（红线）**：`/chat`、微信、QQ 走的 `selfRecallLineForTurn` 不跑忘口。修：非网页壳统一改走 `eventLineForTurn`（同一份 `forgottenTurnIds` + `read.port.pick` + `markSurfaced`），候选池的浮现/开环留作兜底。
- **网页壳重渲染**：`webSelfRecallLine` 优先用 preStep 存下的 `_unifiedLine`，不再 `buildEventLine` 重渲染。
- **联想行不记账**：`eventLineForTurn` 里 `markSurfaced` 不再只限 `source==='event'`。

**整体模拟**：`scratch/w3-walkthrough.mjs` **7 / 7**（件出读口、封口不进、planner 影子记账、工具件层活件出/封口排、忘口后两边都不出）。门禁 **2432 / 2432**。

**仍未做**：780 句 top1 命中率（评测集没接）、两壳完整合一（已登记，留 W4 前单独一刀）。

## 记录格式

每步做完追加：改前/改后数字、测试、门禁。
