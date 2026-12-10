# 回执 · seat-engineering（工程席）· 2026-12-10

> 来源：子代理 seat-engineering 两次收尾消息原文（lead 代存，未改字）。第一次是主回执，第二次答 seat-time 的 seed 问题。

## 一、三条路的真实成本

| 候选路径 | 新增代码 | 每晚调用 | 失败可重跑 | 回滚成本 |
|---|---|---|---|---|
| **R9 睡眠期一步**（承重） | 新模块 `fact_candidate.js` ~300 行 + nightly.js 插 ~15 行 | 1 次（验收日 3 次）；一周 9 次 | 能：flags 存 `doneAt`=当天 user 碎片指纹（`MAX(created_at)|count`），碎片没变就 skip | 半天：flag off → 删一个 flags 前缀 → revert 两处 diff |
| **R6 四操作 + 两级去重**（只借机制） | 影子版 ~450 行 | 1 次抽取 + 3~12 次判关系 | 能，但要新增 pair 缓存键 + 日账，和现有 `memory_pair_judge` 再叠一层 | ~1 天：flag off + 清影子判定行 |
| **R2 事件层兜底**（W8 读口用） | ~150 行 | 0 | 无状态，天然幂等 | 0 |

**我选 R9 做承重**（唯一在 W7 里「只写 flags、不碰 memory_items」还能每天长数据的路）；不选 R6（四操作的主语就是本周封着的表）；不选 R2（只解决读得回原话，不解决抽得出候选，且在读侧）。**我改它一处**：把离线整理的状态键换成「当天 user 碎片指纹」——单库 SQLite + flags 无 TTL 逼出来的幂等。

## 二、算法主张（五条）

1. **步位**：插在 ②日记 之后、⑤`memory_merge` 之前，编号 ②b；label `batch:fact-candidate`、显式 `block:'night'`（`queue_policy.js:52` 已把 `batch:` 归块 3）。走 `hostComplete`；若改本地必须 `localComplete`。
2. **flags 结构**：一天一个 key `memory.fact.candidates.shadow.<day>`，值 `{run_at,day,model,samples,candidates:[{fp,subject,predicate,value,kind,quote,frag_id,votes,valid_from}],rejected:[{reason,quote}],stats:{inChars,calls,ms,truncated}}`；`.doneAt` 单存指纹。不按候选一 key。
3. **三采样不翻三倍**：默认 k=1；只在「验收日」（每周一天或 force）对已过三关核验的那批再抽 2 次投票，rejected 不重跑。
4. **开关**（全进 `kernel.js` PARAMS，C4）：`memory.facts.candidate.shadow=off`、`samples=1`、`daily_max=20`、`maxchars=6000`、`retain_days=7`。off = 整步 skipped、不写 flags、不调模型。
5. **退化**：候选超 20 按 quote 信息量截断记 `stats.truncated`；每夜删 7 天前的 `memory.fact.candidates.shadow.%`。行数不变靠：模块不 import 写链，门禁断言 `grep "INSERT INTO memory_items" fact_candidate.js` = 0。

## 三、接缝

`runNightly`（steps + `consolidation_log`）、`pipeline_runs`（新写方）、`hostComplete`/`localComplete`、`PARAMS`、`fragments`（`day=? AND role='user'`）、`events_v2.quotes`（**有就拼、没有就只用碎片**——切事 v2 只切前一天，当晚件可能还没出来）、`test/gate-counts.json` 加一行。

## 四、怎么验

单步 **p95 ≤ 180s**（6k 字输入），三采样日 ≤ 9min 且只在验收日；夜巡总耗时增幅 ≤ 15%。重跑：同日跑两次第二次 `skipped:true`，插一条新碎片再跑能出新候选。`memory_items` diff=0、`applied`=0、quote 命中 100%、value 在 quote 内 100%、稳定率 ≥50%。门禁全绿（基线 2524）。

## 五、一周内退干净

1. `memory.facts.candidate.shadow=off`；2. `DELETE FROM flags WHERE key LIKE 'memory.fact.candidates.shadow.%'`；3. `DELETE FROM pipeline_runs WHERE step='fact-candidate'`；4. revert 两处代码 + 删 PARAMS 五项 + 删 gate-counts 一行；5. 跑 `check-memory-unify` + 前后 count 断言归位。**无新表、无迁移、无索引**。

## 六、答时间席：seed 是空的（关键更正）

**走 `local_gateway`（`localComplete`→`gatewayChat`→`enqueue`），不走 hostComplete。** `hostComplete` 本身透传（`host_llm.js:230` 用 `...req`），但夜里真正被调的 `model.complete` 是 `HostLlmAdapter.complete`（`model.js:746`），只解构 `{system,text,maxTokens,reasoningEffort,stats}`——**temperature 写死 0.3，seed 进 `_chat`→`hostChat` 之前就丢了**；本地这条 `localComplete`（`local_llm.js:82`）`...req` → `gatewayChat`（`local_gateway.js:500`）→ `chatBody`（`:441`）**只认 temperature，同样没有 seed**。两条路都透传不了 seed，「seed=42」是空的，**撤回参数表里那一格**。

那个数测的是**模型自一致 × 指纹归一收缩**，不是种子复现。指纹 `normalize(subject)+predicate+value` 是确定性函数，不产生波动，只会把不同输出并到一起（虚高）或拆开（虚低）；飘的只有模型侧。要让它可比：候选步固定传 `temperature:0`（别用 GATEWAY 默认 0.1），把 `model / prompt_sha / temperature` 写进 `flags.stats`，seed 那格改写「没定」——想真拿 seed 得给 `chatBody` 加 `options.seed`，那是动 `GATEWAY` 写死参数，要单独申请，**W7 不做**。
