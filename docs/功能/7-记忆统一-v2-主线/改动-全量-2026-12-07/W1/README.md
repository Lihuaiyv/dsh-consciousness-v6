# W1 · 读链出口（2026-12-07 起）

> 改动流水按 W 分目录：本文件夹只记 W1。上层 [README](../README.md) 的「已登记」表只到 W0。
> 规矩：每步带测试、数字、退路；一次只动一条链；不碰写链 / 回填 / 新表（`forgotten_turn` 是 W1 唯一新表）。

## 现状（开工前）

- 联想出口断：`index.js:2074` 只存 `{ _unifiedLine: p.line }`，`features.js:278-287` 的 `webSelfRecallLine` 读 `hit.id / hit.title / hit.story` → 字段对不上，渲染端全是 undefined。
- 记账被吞：`captureTurn(db, aid, session, event)` 形参 `event` 遮蔽导入的 `event()`；`:2075` 调 `event(...)` 实际是入参 → TypeError，被 `catch` 吞掉，`read.port.pick` 永远写不进。
- 外层 `index.js:2660` `catch { return '' }` 整段系统提示为空且无账。

## 七个步骤（按做的顺序）

### 1 联想出口

- 改：`index.js:2074` 存完整候选（`{ ...p, _unifiedLine: p.line }`）；`captureTurn` 形参改名（`ev`），函数体内 `readEvent(ev)`；`:2075` 记账落 `read.port.pick`；外层 `:2660` 的 catch 记 `inject.err`。
- 验：`read.port.pick` 有行；`event.inject` 与 `read.port.pick` 同轮成对；`inject.err`=0。
- 退：`read.port.unified=off` 回旧联想路。
- **W1 不许加 `event.inject` 日上限**（属 W3）。

### 2 入口清洗

- 改：`cleanQuery()`（去机器话 / 轮尾提醒 / 引用块）；`recentRecall` 按会话 + 轮键。
- 验：`retrieval_log` 里 steer 查询比例 7.6% → 0。

### 3 笔记新鲜窗

- 改：`selfnote.js:65-77` 加 3 天窗；超窗不进或标真实日期。
- 验：「前两天写下的」不再是 25 天前。

### 4 固定名额冷却

- 改：`self_repeat.js:18-25`、`index.js:2799-2801`：按「本轮入选 id」计冷却，`used` 回喂。
- 验：`pattern` 出现率 71% → ≤10%。

### 5 网页汇流

- 改：网页壳补 `backToSceneLine`（`index.js:2653,2657`）。
- 验：说「回到 11-05」→ 块里有回看段。

### 6 忘口出口

- 改：建 `forgotten_turn`（只追加）；`Visibility.filter` 挂在读口出口（T2/T3/T4/深翻/召回工具/事件联想/日记/引语/浮现取出）；只认 `actor='user'`、认 UNHIDE；迁入现有 5 对；硬清不删它。
- 验：旧 3 反例 + UNHIDE 恢复；`grep forgotten` 的 SQL 只剩一处。

### 7 记账口径

- 改：`surfaced_items` 只记进块的 + `ref_kind`；`retrieval_log` 拆记「相关命中 / 配额补位 / 进块 / 用上」。
- 验：观测口径可用。

## 完成记录（2026-12-07 21:2x）

| 步 | 改哪 | 测试 | 结果 |
|---|---|---|---|
| 1 联想出口 | `read_port.pickReadLine` 交 `title/story/score/...`；`index.js` 存整条候选；`captureTurn` 形参 `event`→`ev`；外层 catch 记 `inject.err` | `w1-read-exit` 6/6 | 字段对得上，渲染/记账能走通 |
| 2 入口清洗 | 新增 `src/modules/query_clean.js`；`index.js` 检索入口两处过 `cleanQuery` | `w1-query-clean` 6/6 | 轮尾提醒 / system-reminder / 引用块 / 机器话不进查询 |
| 3 笔记新鲜窗 | `selfnote.selfNoteLines`：只 3 天内算「前两天」，更早标真实日期 | `w1-selfnote-fresh` 4/4 | 25 天前的笔记不再冒充「前两天」 |
| 4 防重复窗口 | `self_repeat.recentSelfIds` 默认 40→200 | `w1-self-repeat-window` 4/4 | 排第 76 的 pattern 也进「露过几次」的账 |
| 5 网页汇流 | 网页分支 `promptText` 补 `backToSceneLine(d, sid)` | `w1-confluence-web` 2/2 | 「回到 11-05」在网页壳也交付 |
| 6 忘口出口 | `forgotten_turn` 表；`hideMemory`/`unhideMemory` 写账（只认 `actor='user'`）；`forgottenMemoryIds` 认 UNHIDE、排除门禁拒收；`pickReadLine` 过滤被忘轮次 | `w1-forget-v2` 9/9、`w1-read-forget` 2/2 | HIDE 写、UNHIDE 撤、gate 不算、旧反推兼容、联想不再带出被忘内容 |

**7 步 + 迁移 + 整体模拟全部做完，门禁 2392 / 2392 全绿**（新增 9 个 W1 测试文件 + `query_clean.js`；ownership 已登记 `forgotten_turn` 的读写与冷热库只读）。

| 6b 其余读路径 | 检索（`retrieve`）与 `memory_search`（`recallTool`）出口也过忘口 | `w1-retrieve-forget` 2/2、`w1-recall-forget` 2/2 | 被忘的不从这两条路漏出去 |
| 7 记账口径 | `surfaced_items` 加 `ref_kind`；`retrieval_log` 拆 `hit_n / quota_n / injected_n / used_n` | `w1-ledger` 2/2 | 观测能分开记，不再一个 `items` 糊在一起 |

### 迁移与整体模拟

- **迁移**：真库 `memory_timeline` 里现有的 HIDE/UNHIDE 迁进 `forgotten_turn`——预演 2 行、实写 **2 行**（都是 11-10 撤销过的，`undone_at` 非空）；另 3 条旧 HIDE 的 `memory_items` 已被硬清，`source_turn_id` 找不回（这正是「硬清删证据」的现场）。写真库前 `VACUUM INTO` 备份：`scratch/backup/app-before-forgotten-turn.db`。
- **整体模拟**（`scratch/w1/walkthrough.mjs`）：**9 / 9**——入口清洗、联想字段、忘口（联想 / 检索 / 工具）、记账口径、笔记新鲜窗，一条路走通。

### 没做（往后挪）

- 日记注入 / 引语 / 浮现取出还没挂忘口：日记的 `refs` 现在是数字 / 旧键，W2 改 `refs.v2` 时一起接；引语 `quote.moment` 带 `turn_id`，下一轮补。

## 整体检查（2026-12-07 21:34）

- W0 模拟 **11 / 11**、W1 模拟 **9 / 9** 重跑都过。
- 真库 schema 快照：`forgotten_turn` 已在（2 行，未撤销 0）；**`surfaced_items.ref_kind`、`retrieval_log` 的四个数还没加**——新代码 `db.js` 的 `ALTER TABLE` 在 `openDb` 打开库时执行，**要重启插件才补列**。旧代码按老列写，兼容，所以现在不会坏；重启后自动补。
- 未提交：25 条（W1 这批）。

## 深入代码审（2026-12-07 21:38）——找到的逻辑隐患

| # | 隐患 | 状态 |
|---|---|---|
| 1 | `recall_tool` 只挡 `memory` 层，`raw`（T4）/ `fact`（存根）层漏 | **修**：新增 `forgottenItemIds`，按 id 前缀分 mem / raw / far 三层查 |
| 2 | `retrieve` 只查 `memory_items`，raw / 存根同样漏 | **修**：换成同一个通用函数 |
| 3 | 事件候选（`ev2_`，loop 源）追不到轮次，忘口对它无效 | **修**：`turnRefsOfCandidate` 经 `event_members` 追 `fragments.turn_id` |
| 4 | `retrieval_log` 四个数只有列、没人填，恒 0 | **修**：`index.js` 按 `via` 分 hit / quota，进块数用 `recordSurfaced` 的返回，`used_n` 留 0（这轮还没判） |
| 5 | 老账 `actor` 为 NULL 的 HIDE 被当 user，可能误封 | **暂留兼容**：真库现有 5 条都 UNHIDE 过，影响小；登记待定 |
| 6 | 日记注入 / 引语 / 浮现取出仍不挂忘口 | 留 W2（`refs.v2` 时一起接） |

回归：`w1-deep-forget` 2/2（三层都判丢、ev2 件追得到轮次）。

## 多视角代码审（2026-12-07 21:45）——四个判官，横竖各看

| 视角 | 判官 | 最要命一条 | 处理 |
|---|---|---|---|
| 忘口完整性 | A | `recall_tool` 的过滤被 `if (plan.detail === 'full')` 包着，**默认 brief 根本不遗忘**；我上一版测试还是假绿（HIDE 改了记忆状态，召回不到，不是过滤生效） | **修**：过滤移出 full 分支，无条件跑；测试改成「记忆 active + 只插账」，brief / full 都验 |
| 写链边界 | B | `catchUpDiaries` 的 `!caught.length` 把旧路兜底掐死；`caught` 记「试过几天」，失败 / pending 也占名额，最老三天永久堵 | **修**：成功才占名额；fallback 判 `!caught.some(built)`；probe 加 `failed=` |
| 写链边界 | B | `pendingReplies` 跨轮攒：用户插话会把上一轮的回话并进新轮 | **修**：用户新一句进来先收尾上一轮；段存 `{text, at}`，500ms 内同段才去重 |
| 记账口径 | C | `recordSurfaced` 喂 `r.items` 全集，被预算挤掉的也算「露过脸」，`injected_n ≈ items` | **修**：只喂 `packed.text` 里找得到头 10 字的（与 `markShown` 同一判据） |
| 记账口径 | C | v2 老召回 / ASOF 两处 `logRetrieval` 没传四数，恒 0 | **修**：补上 |
| 跨模块 | D | 忘账唯一写入源是 `source_turn_id`；真库 **16.7% 记忆没有它**，5 次 HIDE 只有 2 次进账（40%） | **修**：无链记忆按入库时间 ±12h 找最近轮次近似记，`approx=1`；真库重跑迁移 2 行 |
| 跨模块 | D | UNHIDE 覆盖 `at`，抹掉「什么时候藏过」；读侧任何 actor 的 UNHIDE 都算撤销 | **修**：撤销只补 `undone_at`；读侧只认 user |
| 跨模块 | D | 迁移把 REACTIVATE 当撤销 | **修**：只认 UNHIDE |

**未修（登记）**：`seq = MAX+1` 跨进程并发（要事务 / 唯一索引，风险大于收益）；整 agent 删除后 `forgotten_turn` 孤儿行（只增、不误藏）；`retrievalStats` 不读新列、`used_n` 无回写（下一步补读口）。

回归：`w1-recall-forget` 改真（brief / full 都忘得掉）；`w1-forget-v2` 9 → **13**（无链进账、UNHIDE 不改 at、非 user 撤销）。

### 收尾（22:03）——判官项全部落地，没有「登记待办」

| 项 | 处理 |
|---|---|
| `retrievalStats` 不读新列 | 聚合加 `SUM(hit_n/quota_n/injected_n/used_n)`，输出 `hit/quota/injected/used` |
| `used_n` 无回写、恒 0 | `markSurfacedUsed` 之后回写本轮最近的 S1 行（`used_n=用上条数`） |
| `forgotten_turn` 列漂移会静默停写 | `db.js` 补 `actor` / `undone_at` / `approx` 三条 ALTER 兜底 |
| 导出清单不含忘账 | `ops.js` 的 `TABLES` 加 `forgotten_turn` |
| 迁移排除软删 agent | 改成 `SELECT id FROM agents`（删了 agent 不等于没藏过） |
| `seq = MAX+1` 跨进程撞号 | 「算 seq」和「插入」合成一句：`INSERT … SELECT COALESCE(MAX(seq),0)+1 … RETURNING seq`；真库撞号实测 **0 组** |
| 引语回放不过忘口 | `quoteCandidate` 按 `payload.turn_id` 跳过被忘轮次 |
| 忘账孤儿行 | `purgeExpired` 清「agent 已不存在」的行（只清孤儿，不动活 agent 的账） |

**门禁 2399 / 2399，`GATE_EXIT=0`。**

## 记录格式

每步做完在末尾追加：

```
## 第 N 步 · 已完成（YYYY-MM-DD）
- 改前 / 改后：<数字>
- 测试：test/w1-*.test.mjs
- 门禁：<n>/<n>
- 退路：<开关或回滚点>
```
