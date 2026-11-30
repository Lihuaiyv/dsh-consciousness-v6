# 改动 · llm/stream 影子（只记账，不丢字）· 2026-11-25

取代：无。背景见 [图-嘴硬C-流程-2026-11-25](图-嘴硬C-流程-2026-11-25.html) 与 [设计-动机嘴硬-2026-11-25](设计-动机嘴硬-2026-11-25.md)。
本文只记过程，结论在设计和问题登记里。

## 一句话

主子指出「字还没落账」的那条缝在 `llm/stream`。这一步只把门挂上、**一个字都不丢**，每轮记一笔「谁、哪一轮、带没带工具、计划在哪一步」，先验证影子有没有打偏。

## 动了哪

1. `src/host/dsh.js`
   - `SEAMS` 加 `'llm/stream'`（9 项）。白名单不加，handler 写了也装不上。
   - `install()` 加 `safe('llm/stream', () => installListener('llm/stream', ctx, spec.llmStream, true))`——waterfall 走 `wrapWaterfall`，`next()` 的返回值原样交回。
2. `index.js`
   - 新 `llmStreamShadowHandler(options, next)`：判「聊天轮」= `purpose` 为空 + `tools` 非空 + 有 `sessionId`；记 `llm-stream:shadow`（带 sid 后 6 位、工具数、计划 stage、有没有轮号上下文）；辅助调用记 `llm-stream:aux`（带 purpose）。**任何情况下都 `return next()`**，不吞块。
   - `hostSpec()` 加 `llmStream: llmStreamShadowHandler`。
3. `scripts/check-host.mjs`
   - mock 的 `goodSpec` 加 `llmStream`；「八个接缝」断言改九个（ok/attempted 9、listeners 4、多一条 `llm/stream`）。

## 为什么先不丢字

- `llm/stream` 是所有模型调用共用的管子（判定、摘要、切事也走）。认错一次就是吞掉真正的话。
- 事件里**没有轮号**，只有 `GenerateOptions`。要判「这一轮交没交」得靠 `currentMotivationTurn(aid, sid)`——时序上 preStep 在前，但没验过。
- 丢正文之后模型下一轮看不到自己说过什么，会重复；页面上会先看到思考条、然后空白，像卡住。

## 怎么验

- `node scripts/check-host.mjs` → 23 / 23
- `node test/run-tests.mjs` → 1639 / 1639，exit 0
- 重载插件后随便说一句，看 `plan.check` 里有没有 `llm-stream:shadow`；辅助调用那边有没有 `llm-stream:aux`
- `/dsh-consciousness/ping` 的 `host.seams` 里应出现 `llm/stream`，level=ok

## 第二步（2026-11-25 晚，已做，默认关）

1. **判据认死**：聊天轮 = `options.sessionId` 非空。影子实测发现辅助调用的 `purpose` 是空的（`purpose=- tools=0 sid=-`），原来靠「purpose 空 + tools>0」认，实际靠的是工具数，很脆。改成看会话号：循环发起的请求一定带，旁路调用不带。
2. **只丢不补的开关** `flags llm.stream.gate`（默认 off）：
   - 条件：是聊天轮 + 开关 on + 这一轮在计划库里**没有**记录。
   - 动作：把正文块整块扣掉——`block-start`(text) / `text-delta` / `block-end` 三件一起；思考、工具、`finish` 原样放行。
   - 落账：扣的时候记一笔 `llm-stream:drop`（step=-5，带轮号和块数）。
   - 已交计划的轮：一个块都不动。
3. 门禁 1639 / 1639，exit 0。**要重载才生效。**
4. 这一步故意不给「第二次机会」：先看两件事——这一轮会不会看起来像卡住、下一轮会不会因为看不见自己说过的话而重复。稳了再补第二步的第二步。

## 怎么退

删 `SEAMS` 里的 `'llm/stream'` 与 `install()` 那一行，再把 `hostSpec` 的 `llmStream` 去掉——三项一起，重载即退。
