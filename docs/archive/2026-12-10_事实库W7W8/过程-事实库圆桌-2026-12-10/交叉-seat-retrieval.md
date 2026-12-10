# 交叉 · seat-retrieval · 第三轮（拆台）· 2026-12-10

> 已读同目录五份第二轮回执（time / time-续 / extract / event / verify / engineering）。
> 本轮只交文字，不改代码。

## ① 三条反例

**打 extract（C6「140 token 够」）**：按 `injection.js:73` 的 `ceil(len/2)` 折算，140 token = **280 汉字** = 4 条（40+30 各 70 字），不是 2 条——token 根本不紧。真正卡死的是**出处行 30 字**：`30 − 20（events_v2.title 上限）− 5（「来自《》：」）= 5 字`，而 C2 的 `quote` 下限是 **8 字**，差 3 字。三条硬约束互斥，一条出处行都写不全。改：标题截 12、`quote` 截 12 → `12+5+12 = 29 ≤ 30`。

**打 verify（C6「事实线 0.55，低于标题的 0.62」）**：读错行——0.62 是 thread 的写死常数（`candidate_pool.js:113`），**不是标题分**。标题分是 `seedsV2` 的 cue 权重和：df=1→1.0、2→0.8、3–4→0.5、5–8→0.25（`event_causal_link.js:335`）。所以 0.55 不是「永远低于标题」，是「**只压得过泛词件**」：df≤4 的件一律压不过。这不是「标题缺位才补」，是按 df 抽签。

**打 engineering（C2 兜底）**：它写「读口把 value 拼进 `buildSearchText`」——`buildSearchText` 是**写侧**（`memory.js:45`，只在 `addMemory` 里调），读口走不到那函数。且写侧拼 value 也救不了「查询＝猫、value＝橘猫」：trigram 只认 ≥3 字，2 字仍 0 命中。兜底在读侧 `retrieve.js:230` 的 2-gram LIKE。

## ② 我被哪两处打中、改哪条

- **event 的「`frag_id` 只证有出处、不证跨事」**：确实打中我两跳——我只写了 fact→frag→event，没定义「几个件算跨事」。改：`memory_support` 加 `event_id` 冗余列，读口二跳顺带算 `COUNT(DISTINCT event_id)`，跨事数在读侧可查，不等 W8 重算。
- **time 的「区间相交优先，0.85 降成同槽二筛」**：比我「数字硬闸」稳。改：我的 slot 硬闸**降级**——区间可知就走相交，不可知才用 slot。

## ③ 抄一处

抄 **engineering 的指纹带极性**：`fp = sha1([subject_key,predicate,value_key,polarity,valid_from].join('|'))`。我上轮的直接指纹没 `polarity` 位，会把「喜欢 X」和「不喜欢 X」判成同 fp，静默并成一条 support——和「8 点/9 点」同类的错。
