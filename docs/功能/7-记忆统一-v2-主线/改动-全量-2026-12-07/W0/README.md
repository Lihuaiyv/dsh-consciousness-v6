# W0 · 止血（2026-12-07 起）

> 改动流水按 W 分目录：**本文件夹只记 W0**。上层 [README](../README.md) 的「已登记」表只到开工前。
> 规矩：只做「今晚就在坏」的小手术；每件带复现脚本、验前验后数字、退路；不碰读链 / 回填 / 新表 / 结构。

## 起点（开工前量，2026-12-07 20:4x）

| 项 | 值 | 备注 |
|---|---|---|
| 门禁 | **未取得干净起点**：20:45 跑，389/2335 停在 `test/run-inline.mjs`（红） | 红因 `another instance holds the lock`：DSH 正在加载插件，`runtime/consciousness/app.lock` 20:23 起被占；不是代码退化。上一个干净基线是 19:18 的 **2335/2335**（`scratch/memory-unify-full/gate2.out.txt`） |
| 工作树 | **148 条**未提交 / 未跟踪（docs 106、test 21、src 19、scripts 1、根 index.js 1） | 来源分类见下，**不替主人提交** |
| src 未提交改动 | 19 个文件、+1460 / −152（`git diff --stat`） | 是 12-03 日记放行、12-07 因果写 worker 等既有施工，**W0 基于磁盘现状改**，不 reset；提交前要按主题分开 |
| HEAD | `4bb06ce`（12-01） | 分支 `refactor/brain-box` |
| 真库 | 未动 | 这批只改代码，不写库；改库前先备份 |

## 起点发现（2026-12-07 20:45）

1. **门禁红是锁冲突，不是代码退。** `test/run-inline.mjs` 的 e2e 段在 `:1759` 用 `import('../index.js?e2e=…')` 再 apply；`paths.js` 的 `DB_PATH` 已被更早的 import 缓存成真实库，`LOCK_PATH = dirname(DB_PATH)/app.lock` 就撞上正在跑的插件（`index.js:344 acquireLock` → `:3528` offline）。干净门禁只能在插件未加载时跑。
2. **工作树 src 的 19 个未提交改动是既有施工**（12-03 日记放行、12-07 因果写 worker 等，`git diff --stat` +1460/−152），不是别人乱改。W0 基于磁盘现状改，不 reset。
3. 两个 node 进程：`30512`（17:35 起）、`31568`（20:23 起，DSH 侧）。别乱杀，先确认归属。

## 四个手术（按做的顺序）

### A · 缝「丢话」（M-01 / M-02）

- **改哪**：`src/modules/archive.js:134` 的 SELECT 加 `AND text=?`（参数补 `text`）。
- **为什么**：现在有 `turn_id` 时按 `(session, role, turn_id)` 查重、不看文本，同一轮第二段回话或用户第二句直接被当重放扔掉。
- **验收**：复现脚本（`scratch/w0/`）造「同一轮两段不同文本」→ 断言 `fragments` 两条；「同轮同文本重放」→ 一条；用户连发三句 → 三条。
- **退**：`archive.js` 改动单点，回滚即旧行为；不涉及表结构。
- **注意**：`seq` 不动（会话语义，6 处读口在用）。

### B · 缝「夜里报假成功」（M-08）

- **改哪**：`src/modules/nightly.js:510` 的返回值里删 `episodes`（现在每晚抛 `ReferenceError`）。
- **验收**：`runNightly` 返回值回归测试进 `test/`；`hook.log` 不再出现 `episodes is not defined`。
- **退**：单行，回滚即旧行为。

### C · 缝「补日记入口」（M-07 / D-1）

- **改哪**：`src/host/workers.js` 的 `catchUpDiaries`：对 `dueDiaryDays` 返回且没日记的天，**直接调 `buildDiary`**（一天一次、单次 tick 限 1–3 天），不跑整夜。
- **为什么**：`runNightly` 的「已做过」只看有没有行；直接改它会把 21 个缺日整批重跑（21 篇日记 + 21 轮廉价步）。
- **验收**：造一个缺日 → 跑一次 tick → 只有日记被补、`persona_scan/worldview` 没被重跑（看 `steps`）。
- **退**：新入口带开关 `diary.catchup.entry`（默认 on；off 回旧行为）。
- **不做**：7 天帽不动；21 天补写留 W2。

### D · 缝「硬清删 HIDE 行」（M-03）

- **改哪**：`src/modules/ops.js` 两条路都保 `memory_timeline` 的 HIDE 行——单条硬清（`:132` 跳过）+ 整 agent 清表（`:102` 的 TABLES 跳过 `memory_timeline`）。
- **为什么**：`forgottenTurnIds` 要从 `memory_timeline` 反推 HIDE 的 memory_id，再取 `source_turn_id`；删了行就返回空集。
- **验收**：造一条 HIDE → 跑 `purgeExpired` → `memory_timeline` 里那行还在；`purge.keep_hide=off` 回旧行为。
- **不做**：W0 不验端到端「仍被藏」（`forgotten_turn` 在 W1 建）；不提前建表。

## 不在 W0

读链出口、`events_v2` 读口、回填、`event_state` / `turn_bridge` / `fact_candidate`、两段门、结构砍降——都按补丁的「不过」或不进本期处理。

## 完成记录（2026-12-07 21:00）

| 手术 | 改哪 | 测试 | 结果 |
|---|---|---|---|
| 0 测试隔离 | `test/run-inline.mjs` 的 e2e 段改成 spawn `test/_e2e-child.mjs`（独立 DSH_HOME/DSH_DB，锁也独立） | `run-inline.mjs` | 567/567（原 560 是过期清单数） |
| A 丢话 | `src/modules/archive.js:134`：同轮同角色**同文本**才算重放；`index.js`：`pendingReply` 改 `pendingReplies`（按段攒），`commitTurn` 一轮每段正文都落碎片 | `test/w0-fragments.test.mjs` 4/4；`test/exam-archive.test.mjs` 38/38；`test/turn-id.test.mjs` 24/24 | 同轮两段回话两行、连发三句三行、跨轮同文本不误删 |
| B 夜里 | `src/modules/nightly.js`：`return` 去掉未定义的 `episodes`；`steps` 末尾加 `_summary`（real/skipped/work_skipped） | `test/w0-nightly.test.mjs` 3/3 | 不再每晚抛 ReferenceError |
| C 补日记 | `src/host/workers.js`：新增 `catchUpDiaryDays`，缺日直接调 `buildDiary`（一次 tick 限 3 天），不再跑整夜；开关 `diary.catchup.entry` 默认 on | `test/w0-diary-catchup.test.mjs` 4/4 | 缺日只写日记，`consolidation_log` 零行 |
| D 硬清 | `src/modules/ops.js`：单条硬清不删 `memory_timeline` 的 HIDE 行（`purge.keep_hide` 默认 on，off 回旧行为） | `test/w0-purge-hide.test.mjs` 4/4 | 正文清掉、HIDE 行留 |

- **门禁：2357 / 2357**（新增 4 个测试文件进 `gate-counts.json`；`run-inline` expect 560→567；零件册 archive 考卷 37→38）。
- 环境两条改成「无 chat 模型时 skip 并注明」：`ModelPort 能力声明`、e2e 的「对话会更新情绪 / 评估驱力」——本机 `model.json` 只配了 embedding / judge，不是链路坏。
- 备份：`scratch/backup/run-inline.before-e2e.mjs`；补丁路由脚本 `scratch/w0/patch-run-inline-e2e.mjs`。
- 没碰：读链、回填、新表、结构。
- 遗留：真机一句话的整体功能模拟留 W1（要插件重载后看 `event.inject` / 块）。

### 整体模拟（2026-12-07 21:05）

`scratch/w0/walkthrough.mjs`：临时库里把整条路走一遍——**11 / 11，EXIT=0**。

覆盖：一轮两段回话都进碎片 / 同轮同号 / 用户那句在 / 夜间不抛 + 无 episodes + 有 _summary / 日记写出来 / 缺日补写只写日记 / 硬清清正文但留 HIDE 行。

模拟里多查出两个问题：

1. **`commitTurn` 只提交 `pendingReply` 的最后一段**（`index.js`）：多段回话在提交层就被覆盖了，光改 `archive.js` 的 text 条件不够。已改成 `pendingReplies` 按段攒、`commitTurn` 每段都落碎片（+6 处）。
2. 「日记写出来」第一次是 null：v2 日记素材走 `collectCandidates`（`episodes` / `affair_rows` / 当日 `fact`），裸碎片不算。这是取材口径，不是 bug；模拟里补了一条 `affair_rows` 后写出。

最终：整体模拟 11/11、门禁 **2357 / 2357**（`GATE_EXIT=0`）。

## 记录格式（每做完一件，在本文件末尾追加）

```
## 手术 X · 已完成（YYYY-MM-DD）
- 改前 / 改后：<数字>
- 复现：scratch/w0/<脚本>
- 门禁：<n>/<n>
- 退路：<开关或回滚点>
```

## W0#7 · M-02 复现脚本（2026-12-08 13:50）

- 脚本：`scratch/w0/repro-m02.mjs`（不改代码，只对照旧规则与现行 `appendTurn`）。
- 复现：旧查重规则（有 `turn_id` 时只看 agent/session/role/turn_id，不看 `text`）在临时库上稳定复现「同轮用户第二句被判重放、不落碎片」——同轮第二句 `duplicate=true`，碎片只有 1 条。
- 现行：同一路径两句都留（2 条）；同轮同文本重放仍只算一条。
- 数字：**3 / 3**；`--live` 可只读真库看历史余量（W2 补缺后已为 0，查询改用轻量口径）。
- 退路：脚本在 scratch，不进生产代码。

## W0#2 · 补写脚本善后（2026-12-08 13:48）

- 标废（不删）：真库 `plan` 同文模板 **14 组 / 408 行** → `source='backfill-template'`；`affair_rows` **16 组 / 471 行** → `kind='backfill-template'`；其余补写行来源如实 `source='backfill'`（**12,200 行**不再冒充 `'user'`）。
- 闸：`scratch/fill-real.mjs` 再跑前，同一句已出现 ≥3 次就不再写新行（`src/modules/backfill_marks.js` 的 `isTemplateRepeat`）。
- 登记：`src/ports/ownership.js` 注释登记脚本入口；`scripts/check-local-gateway.mjs` 加一条「fill-real 走 exp-call（/local/exp）」。
- 验收：`node scripts/check-backfill-marks.mjs` → `source=user` **0**、未标废模板组 **0**（plan / affair 两张表）。
- 备份：`scratch/backup/app-before-template-mark.db`；再跑脚本仍必须先问主人。
- 退路：只改 `plan.source` / `affair_rows.kind` 两个标记列，回滚 = 改回原值；行数与正文未动。
- **判官修（2026-12-08 14:05）**：
  - 读侧补过滤：`diary.collectCandidates`、`affect_v4_shadow` 的事行回读、`archive.sessionBridge` 的「上次」都加 `COALESCE(kind,'')<>'backfill-template'`——标废行不再被当正常行用。
  - `backfill_marks`：`source`/`kind` 比较全加 `COALESCE`（NULL 行不再漏标）；`isTemplateRepeat` 加 agent 作用域（别的 agent 的同一句不会闸掉这次补写）。
  - `check-backfill-marks`：空/纯空白句不算模板组（与写侧一致），阈值从 `backfill_marks` 导出复用。
  - `repro-m02 --live` 改用 `node:sqlite` readOnly（原来 `openDb` 会建表/备份，与「只读」相反）。
- **补写进程收尾（2026-12-08 16:00）**：`scratch/fill-real.mjs` 从 13:45 起一直在跑（旧代码、没有同文闸），主人点头后停掉（PID 18160）；停前备份 `scratch/backup/app-before-template-mark2.db`；再跑 `node scratch/fill-real.mjs --mark-template` 收尾——`plan` 来源补 `backfill` 73 行、`affair` 标废 18 组 / 23 行。收尾后 `check-backfill-marks` 2/2：`source=user` 0、未标废模板组 0（plan / affair）。补写行总量：plan backfill 12,273 + template 408；affair backfill 21,237 + template 494。
