# 判官 A · 数据/结构（lords-a） · 2026-12-09 01:06 收

> 下议院独立审。要点摘录；判官原件结论以本条为准。

## L-A-1 · 高 · extra.cause/result 在 prompt 里，但 67% 的件值是 null
- 代码：`briefOf()`（`event_causal_link.js:416-419`）早把「起因：…｜结果：…」拼进 `seamText`/`triageText`，A/B 两边都喂。
- 真库：`extra.cause/result` **非空只有 434/435 件（1324 的 33%）**——`writeEventsV2` 写的是 `cause: e.cause ?? null`，回填的 903 件只写了键、值是 null。
- `quotes`：切事侧取 assistant/user 前 2 条（`event_cut_v4.js:403-405,457`），是**碎片的子集**；`verifyEvidence` 本来就在全碎片里逐字找——quotes 不可能提高核验精度，喂进接缝判反而会撞出假 `shared`。
- 改法（顺序重要）：①一次性脚本给空值件补 cause/result（从 summary+首尾碎片，走夜间块，幂等、不碰 title）；②`briefOf` 空值显式写「（没写）」；③补出来的值**不**进 `verifyEvidence`；④`eventSig`（`:503-505`）要加 extra（各截 ≤120）和 status，并把 `RUBRIC` 升 r9——否则补完会被 done 账跳过，白补；⑤验收：副本判两天，非空率 33%→≥95%、因指纹重判件数 >0。

## L-A-2 · 高 · 金标两半不是同一分布
- old60：cause/result 缺失 0/60、占位标题 0；new40：A 缺 cause 30/40、B 缺 29/40、A 占位标题 30/40、feel 只 9~10 对。new40 主要抽自那 903 件回填件（字段空、标题不可读）。
- 所以字段类改动在 old60 涨、new40 可能「没信号」——要固定三栏：old60 / new40 / new40∩该字段双方非空子集；子集 <20 对只作参考、不准当 go/no-go。

## L-A-3 · 中 · 时间差别写进 prompt，改成配对门
- 同会话相邻 1016 对里 >6h 只有 98 对；金标 >6h 的 40 对里因果族只 3 对（7.5%），≤6h 的 60 对里 20 对（33%）。
- 时间差区分的是「该不该花一次判」，不是「是什么关系」；写进 prompt 会让模型把「近」当「因」。改法：`judgeEvent` 同会话强制判加门——gap >6h 不无条件判、交回 triage，记 `skipped:'far-session'`。

## 附：其余字段数据裁决
| 字段 | 数据 | 判断 |
|---|---|---|
| event_state.status | 与 events_v2.status **0 处不同**；`aliveScore` 已在读 | 无新信息 |
| event_state 的 kind/thread/edge | **列不存在**（只有 event_id/agent_id/day/status/want/weight/heat）；events_v2 的 kind/thread/edge 全空 | 我议题 §三 写错，已订正 |
| weight/quality | 全库 0.5 / 'model'，零方差 | 不可能提升 |
| turn 数量/角色 | 平均 23.7 碎片/件；角色已在 seam 文本里 | 重复信息，没定 |
| affair_rows | 26099 行，event_id 只连 844 行 / **51 件（3.9%）** | 管道没通，现在当 prompt 源只服务 51 件 |
| feel_id | 762/1324（58%）；new40 只 9~10 对 | 读口信号，不是判边信号，没定 |

**三句结论**：Q1 只有 `extra.cause/result` 值得先动，但是「补值+指纹+r9」，不是加 prompt；`quotes` 排除。Q4 金标两半不同分布，字段类改动必须分栏、子集 <20 对不算数。Q5 结构信号只进范围/核验，不进接缝判词。

## 上议院注
判官 A 抓到我议题 §三 的两处错（event_state 列名、extra 非空率）——认。四份里已收三份（A/C/D），只差判官 B（判词/模型），齐了先摆冲突、辩论一轮再逐条裁。
