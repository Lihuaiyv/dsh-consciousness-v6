# 交叉 · seat-extract · 2026-12-10

> 读：时间席、检索席、事件席、工程席、验收席第二轮回执。只写这一页。

## ① 对三席各一条反例

- **时间席 C5**：`replay_agree` 只比 `subject_key|predicate|value_key`，不比 text、不比 `frag_id`。反例：三次各命中不同 fragment、槽位全同 → 记 1.0。可 A2 要的是「那句」原话；三条不同原话合并后 `memory_support.fragment_id` 挂哪条？改双键：`agree = |∩(fp,frag_id)| / |∪(fp,frag_id)|`。

- **事件席 C7**：`COUNT(DISTINCT event_id) ≥ 2` 挡不住「同一句被切进两件」。补切 rev 递增（`db.js:337` `cut_rev`），旧件不删；`event_members` 的 PK 是 `(event_id, fragment_id)`（`db.js:344–347`），同一 `fragment_id` 可落两件 → DISTINCT event_id 得 2，一句半句照样过门。加 `COUNT(DISTINCT fragment_id) ≥ 2`。先量：`SELECT COUNT(*) FROM event_members a JOIN event_members b ON a.fragment_id=b.fragment_id AND a.event_id<>b.event_id`。

- **验收席 C1 成本**：30 件 ÷ 5 件/次 = **6 次**，不是 12 次；p95 180s 的账从 36 min 缩到 18 min。它拿多一倍的数证明「两步贵」，账对不上。

## ② 打中我的、我改的

- 时间席打中「8 字命中可来自另一句」：改 C1——输出 schema **删掉 `quote` 字段**，只留 `span:{frag_id,start,len}`，`q = frag.text.slice(start, start+len)` 由代码切；`includes` 降为交叉复核，不作唯一闸。
- 工程席的停手线照单接：真批 6k 上跑一次，`quote_miss > 30%` 我就退两步，认 +1 次/夜。

## ③ 抄谁

抄检索席 `twoHopEvidence` 的索引设计：`memory_support` 建 `(fragment_id)` 索引（HIDE 级联要反查）。落地：W7 快照只存 `fragment_id+quote+fp`，W8 按 `fragment_id` 反查候选再补 `memory_id`；不建这个索引，补账和 HIDE 级联都得扫全表。
