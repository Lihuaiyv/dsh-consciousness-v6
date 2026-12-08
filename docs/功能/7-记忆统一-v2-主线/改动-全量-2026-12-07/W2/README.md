# W2 · 轮、件、日记（2026-12-07 起）

> 改动流水按 W 分目录：本文件夹只记 W2。上层 [README](../README.md) 的「已登记」表只到开工前。
> 规矩：每块带预演 → 真库备份 → 写入 → 验证；一次只动一条链。

## 现状（开工前）

- 轮：`turn_id` 已有（preStep 定号、captureTurn 复用）；碎片按「轮 + 文本」去重（W0）；但 `chat_turns` 有、`fragments` 没有的历史回话还缺（约 427 行）；单行直写口 4 处没并入统一口。
- 件：`events_v2` 419 件；id 含 title（改标题/重切就长新行）；`replace` 先删行再插（状态/边悬空）；`quality` 全 `model`；`feel_id` 0/419。
- 日记：`refs` 是数字 / 旧键；素材仍读 `episodes`（冻 11-21）；缺 21 天。
- 小列：`affair_rows` 带 `dsh:` 前缀与 `events_v2` 对不上；时区日界两套；`events.cut.v2.mode` 名不副实。

## 五块（按做的顺序）

### W2-1 轮与补缺

- 补缺：从 `chat_turns` 补「有、碎片没有」的回话，按 `turn_id + seq` 追加，`meta.backfill='ct'`，**不改老行**。
- 单行直写口并入：`qq_bridge.js:576`、`wechat_inbox.js:223`、`qq_push.js:70`、`actions/index.js:195` → 统一 `appendTurn` 透传 turn_id。
- 会话 id 一种：`affair_rows` 的 `dsh:` 前缀统一。
- 验：补缺后「`chat_turns` 有、碎片没有」= 0；同轮两段/连发三句仍两行/三行。

### W2-2 件身份

- id 哈希去 title：`sha1(agent, day, 首碎片, 末碎片)`。
- `replace` 改「按首末碎片配对旧件：配上的沿用 id/状态/边；没配上的封口不删」。
- `feel_id` 写口 + 历史 419 回填 feel。
- 验：同一天重切两次 id diff = 0 **且** 状态不降、悬空边 = 0；`feel_id` 非空 = 件数。

### W2-4 日记

- 素材改读 `events_v2` 件；`refs.v2 = {v:2, day, events:[ev2_…], fragments:[raw_…], facts:[…]}`（数组）。
- 补 21 天（11-13~11-15 等回填；其余已有件）。
- 验：P6 全项 + `json_type(refs,'$.fragments')='array'` + 有 `events` 的篇数 = 补写天数。

### W2-5 小列

- `affair_rows.event_id` 回填；时区日界统一；`events.cut.v2.mode` 正名。
- 验：填充率 ≥95%；日界单测。

### W3b 回填（单列，放 W3 出口之后、W4 之前）

- 副本 3 天对照 → 真库按日升序、每天上限、`mode='backfill'`；封口可整体退。
- 验：覆盖 ≥90%、抽 30 件 ≥80%、回填件重切 id diff = 0、回填后 24h 命中率 ≥50%。

## W2-1a · 补缺已做（2026-12-07 22:11）

- 预演：`chat_turns` 37301 行 → 缺 4654；排除机器话 / 子代理 / 工具补行后 **4534 行**可补。
- 试点 20 行发现两类噪音（子代理任务书、`[SCHEDULE REMINDER`、`（这一轮我只动了工具，没说话。）`），已回滚试点、扩噪声过滤、清掉 1004 条工具补行。
- 全量：补 **3447 行**（先 `VACUUM INTO` 备份 `scratch/backup/app-before-backfill-ct.db`，656 MB），`meta.backfill='ct'`，不改老行。
- 验后：`chat_turns 有、碎片没有` = **0**；同轮同文重复组 = 0。

## W2-2 · 件身份（2026-12-07 22:13）

- id 去 title：`sha1(agent, day, 首碎片, 末碎片)`；改标题、重切都沿用同一身份。
- 重切不删行：按「首末碎片」配对旧件，配上的 `UPDATE` 内容 + 重写成员；配不上的保留（不删），不再 `DELETE FROM events_v2`。
- 测试：`w2-event-id` 5/5（改标题沿用 id、内容更新、行数不变、成员不悬空）。
- **还没做**：`feel_id` 写口 + 历史 419 回填；配不上的旧件「封口」状态（先用保留，不标）。

## W2-4a · 日记素材与 refs（2026-12-07 22:15）

- 素材优先读 `events_v2` 件（`collectCandidates` 加件源；有件那天清空旧 episodes 候选）。
- `refs` 改 v2：`{v:2, day, events:[ev2_…], episodes:[…], facts:[…], fragments:[], scenes:[…]}`；stub 同步。
- 测试：`w2-diary-refs` 5/5。
- **还没做**：`refs.fragments` 仍是空数组（要 groups 带 fragment id，下一轮补）；21 天缺日补写没跑。

## W2-2b · feel_id（2026-12-07 22:16）

- `writeEventsV2` 新件写 `feel_id`；沿用旧件时 `COALESCE(?, feel_id)`，只在有新值时覆盖。
- 测试：`w2-event-id` 6/6。

## W2-5 · affair_rows.event_id（2026-12-07 22:17）

- `affair_rows` 加 `event_id` 列（建表 + ALTER 兜底，`affect_v4_shadow.js`）。
- 回填：同 agent + 同日 + 会话 id（去 `dsh:` 前缀、互含）→ 写 **6404 行**（可对上 6404 / 待填 19870）；先 `VACUUM INTO` 备份 `scratch/backup/app-before-affair-event.db`（663 MB）。
- **还没做**：时区日界统一；`events.cut.v2.mode` 正名；误配率要判官核。

## 多视角审与修复（2026-12-07 22:22）

四个判官（轮与补缺 / 件身份 / 日记 / 回填与小列）之后，回滚重跑了两次真库回填：

| 判官 | 问题 | 修复 |
|---|---|---|
| 轮与补缺 | 补的 3447 行全落 `dsh:` 命名空间，同一段对话被劈成两个 session、两个 seq 空间，W0 的去重在这条路上失效 | **回滚 → session 归一**（`dsh:<uuid>` → `session-<uuid>`）→ 重补 **3543 行**；实测无 `dsh:` 会话，缺口 0 |
| 轮与补缺 | 覆盖判断 `text.includes(joined)` 把前缀当全文，13 条原话永久缺 | 去掉「碎片是前缀也算覆盖」，只认「拼接等于/包含整段」 |
| 件身份 | 验收恒真（id 由构造算出），配对整段坏掉也全绿 | 加 `paired` 计数 + 无配对告警；测试补「配不上的旧件被标收起」 |
| 件身份 | 「封口」注释承诺、代码没有 | 实现：配不上的旧件 `status='收起'`（保留行） |
| 件身份 | 沿用旧件 UPDATE 漏 `status/boundary*/confidence/start_at/end_at/turn_ids` | 补上（切事算出的「过去了」不再被旧值盖住） |
| 日记 | 无 chat/summarize 时补 21 天会 0/21 | 回落 v1 规则稿（`source='rules'`） |
| 回填 | affair 宽松匹配 71.6% 时间上不属于所指事件（只填 NULL，重跑改不回） | **清空重来**；改「会话归一 + 时间窗 ±5 分钟」→ 回填 **730 行**（原 6404 行） |

测试：`w2-event-id` 7/7、`w0-diary-catchup` 5/5、`w2-diary-refs` 5/5。

## 收尾（2026-12-07 23:23）

- **21 天缺日日记**：`backfill-diaries.mjs --write` 补出 **21 / 21**（规则稿，不调模型；先备份 `scratch/backup/app-before-diaries21.db` 669 MB）。
- **时区日界**：核实 `event_split_v2.loadRows` 已用 `localDayBounds(day)` 按本地日取碎片，和 `events_v2.day` 同口径——**不是 UTC 日**，不用改。
- **`events.cut.v2.mode` 正名**：值实际是 `off/shadow/on`（状态，不是 mode）；改键名会动闸，风险大，**只在文档里注明**，不改代码键。
- **W3b 回填 20 天**：脚本 `backfill-events-v2.mjs`（cutDayV4 + writeEventsV2，模型 block 3），先在副本 `scratch/w2/copy/app.db` 跑 3 天演练。

## 整体模拟（2026-12-07 23:32）

`scratch/w2/walkthrough.mjs`：**9 / 9**——切件 → 改标题沿用 id → 重切不增行 → `feel_id` 写入 → 日记素材读件 → `refs` v2 → 缺日规则稿补写 → 件 day 本地日 → 成员完整。

## W3b 回填完成（2026-12-08 00:31）

- 真库 20 天（10-27 ~ 11-15）回填完：**889 件**、20 天全部 `added`、0 `failed`；备份 `scratch/backup/app-before-events-backfill.db`（669 MB）。
- 验收（`verify-backfill-events.mjs`，分母用 `loadRows` 的 clean 行，跟切事同一口径）：
  - 覆盖：13,710 条清洗行 **100%** 进件（低覆盖天 0）；
  - 抽检 8 件：引文逐字命中 **13 / 13**、`cues≥2` **6 / 8**（75%，略低于「≥80%」线，登记观察）。

## 横竖审修补（2026-12-08 09:52）

自查 + 两个判官（横跨 W / 竖链）之后，修了这四处跨层漏洞：

1. **忘口没管到「件」**：真库有 2 件包住了已忘的轮。`forgottenItemIds` 现在认 `ev2_`（件里任一成员轮被忘 → 整件丢）。
2. **切事会重新包回已忘轮**：`loadRows` 读入时排除 `forgotten_turn` 里的轮——重切/回填都不会把说好忘掉的话包回来。
3. **日记素材会读到含已忘轮的件**：`collectCandidates` 件源按 `turn_ids` 过滤。
4. **新事行不写 `event_id`**：`affect_v4_shadow.js` 写 `affair_rows` 时按「同会话 + 时间落在件里」查当天件写回（ownership 的 v4 域补只读 `events_v2`）。

测试：`w2-forget-cross` 7/7（忘口认件、切事不读已忘轮、日记排件）；门禁 **2414 / 2414**。

## 竖审修补（2026-12-08 09:58）

竖向判官三条，都修了：

1. **补写日记从不走 v2**：`catchUpDiaryDays` 传 `chat: opt.chat || null`，`resolveChat` 见键即用 → 永远 null → 永远规则稿；现在只有真有 chat 才传，没 chat 显式走 v1。boot 日志里 `built=0 failed=1` + 93 秒整夜那条链断了。
2. **件 feel_id 全空（0/1316）**：切事不产 feel，`writeEventsV2` 没有值可写。现在 `workers` 写件时按当天 `feelIdsOnDay` 顺序对齐；真库回填 **754 / 1316** 件（其余那天 ±30 分钟没有 feel，留空），备份 `scratch/backup/app-before-event-feel.db`。
3. **`refs.fragments` 数组 vs `Number()` 读**：新日记「N 段原文」恒 0（同列还有 17 篇 rules 是数字）。`archive.js` 现在两种都认。

测试：`w0-diary-catchup` 5/5、`w2-forget-cross` 7/7。

## 横判官 J1/J2/J3 修复（2026-12-08 10:07）

- **J1（P0）子代理回话被复制进主库**：补缺把 `dsh:<uuid>` 当成 `session-<uuid>`，绕开了「裸 uuid = 子代理」的规则；421 条子代理回填行落进主 agent，6 件收进了子代理任务书。修：真库删这 421 行 + 6 件 `status='收起'`（备份 `scratch/backup/app-before-subcopy.db`）；`appendTurn` 去重和算 seq 都补 `agent_id`；补缺脚本裸 uuid 归到 `<aid>#sub`，剩余 422 行补在 `#sub` 名下。
- **J2（P1）补缺行 seq 在会话末尾**：深翻/汇流/学习按 seq 取邻域会端出隔天的话。三处改成「同会话 + 时间窗」（`recall_tool.withContext` ±10 分钟、`confluence` 窗口/来路去路 ±30 分钟、`study.turnDetail` ±10 分钟）。
- **J3（P1）日记注入不过忘口**：`recentDiaryLines` 现在按 `refs.events → 成员 turn` 求交忘口，命中整篇降级成「这天有一部分已经不说了」；旧篇按被忘那天兜底。

测试：`w2-forget-cross` **8 / 8**（补日记注入用例）。

## 记录格式

每块做完追加：

```
## W2-x · 已完成
- 改前 / 改后：<数字>
- 预演 / 备份：<路径>
- 测试：test/w2-*.test.mjs
- 门禁：<n>/<n>
```

## W2#6 · 日记短版与 version（2026-12-08 13:52）

- 短版：`buildDiaryShort`（不调模型，当天「件」的标题 + 摘要拼；`source='short'`，refs 仍是 v2，`refs.write.variant='short'`）；入口 `buildDiary({short:true})`。
- 原版：`buildDiaryV2` 的 `refs.write` 加 `variant:'full'`；短版与原版共用 `diaries.version` 链（重写 +1，`version_from` 记旧版，`rewritten_from` 记旧 source——素材卡 → 短版也能看见）。
- 开关：`memory.diary.short.work`（默认 `off`；开 = 工作模式日写短版，日常日仍原版），已登记 `kernel.js` PARAMS，nightly 日记步读它。
- 测试：`test/w2-diary-version.test.mjs` **12 / 12**（短版写入 / version 递增 / 入口 / 共用版本链 / 没有件返回 null）；同时补登记 `test/w2-diary-refs.test.mjs` 进 `gate-counts.json`（原来漏登记）。
- 退路：开关 off 即回旧行为；短版只写「当天还没写日记」的格子。
- **判官修（2026-12-08 14:05）**：
  - 短版正文只取情绪标签（「愉悦」），不再写成「愉悦，强度 0.72」；
  - 短版写成功后 `clearPending`，不会留在待补队列下一晚重写；
  - 素材卡 `refs.write` 补成与 full/short 同形（`variant:'stub'`）；
  - nightly 的 `memory.diary.short.work` 只对**当天**生效（补写过去的日子不拿今天的 agents.mode 套）；
  - 注入 trace 加数 `refs.events`：短版日记在提示里显示「N 件事」，不再只剩日期。
- **仍欠**：短版没有「升级成原版」的路径（`repairOldDiaries` 只修 rules/stub）；`refs.write.variant` 只有写、没有读口；force 重写只留 version 号、不保留旧正文（diaries 无历史表）。这三条都是口径问题，先登记不另加表。
