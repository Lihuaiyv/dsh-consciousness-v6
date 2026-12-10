# 判官 C · 读口/产品（lords-c） · 2026-12-09 01:04 收

> 判官原件要点（下议院，独立审）。口径：议题是 01:00 快照，判官 01:02 读真库时 related/weak 已 650；数字来自同一时刻只读库 + 200 条 `retrieval_log` 回放（12-01 后，`readLineV2` budget=200）。

## L1 · 高 · weak related 混进一句线
- 200 条回放：出线 195/200（97.5%），平均 68 字；含「没证据说是它引出来的」**72 条（36.9%）**；其中 **46 条整条线只有 related**（causes/down/closedBy/conflicts/inside 全空）。
- 只认 confirmed 因果族：出线 195→149（74.5%），砍掉的 46 条没有一条 confirmed 内容——纯占位。
- `pickOne` 现在 153/200 轮挑中 thread，弱边是持续进提示词的。
- 改法：① `lineOf` 不渲染 `trace.related`（删 290 行分支）；② `edgeIds` 只记成句用到的边（causes+down+conflicts），别把没进句的 related 记成 inject 账；③ related 保留在 `traceText`（追问「后来」仍能诚实说）和候选池同话题提示；要回滚加 `P.lineRelated=false` 默认关。

## L2 · 高 · 占位标题是切事侧造的，读口零兜底
- `event_cut_v4.js:116` `if (!base) base='一件没命名的事'`；真库 1324 件里占位 **889（67%）**；200 回放里 **182/195 条线（93%）**至少含一个占位标题；占位件 **96% 有 quotes[0]**（主人开口那句）。
- 改法（只改读口，不动写链）：`event_causal_read.js` 加 `nameOf(ev)`——title 非空且不以「一件没命名的事」开头→title；否则 `quotes[0]` 截 18 字；再否则 summary 截 18。`loadEvents` 两个 SELECT 补 `e.quotes`；`lineOf`/`traceText` 的 `q(ev.title)` 换 `q(nameOf(ev))`。不写回库。切事侧命名（title 必带「动词+对象」、占位率验收 ≤20%）另开一轮。

## L3 · 中高 · D5 怎么验才算数
- 这版 D5（4 代理 + 自评 1.44）同源、没对照、9/10 是占位标题——测的是「看不看得懂」，不是「线接得对不对」。
- 最短可执行：①边级沿用金标 100 对（旧 60 调参、新 40 检验）；②线级修 L2 后按 fallback 名抽 ≥30 条盲评两问（指对了吗 1–5 / 因和后来有证据吗 1–5），有线 vs 无线同 query 各一份；代理只用来筛坏样例；③自动结构校验进总门禁：句里每个标题对得上件、seed 是 `seedsV2` 第一名、`edgeIds` 与句里关系数一致。

（另 2 条不出本轮：只认 confirmed 后 related 候选池怎么提示、time-gap 结构信号喂 prompt。）

## 上议院注
三条都不动锚；L1/L2 我倾向先接受（L2 是读口单点、可回滚；L1 有回放数字支撑），L3 的「自动结构校验」可以进下一轮门禁。等 A/B 两位判官到齐再逐条裁。
