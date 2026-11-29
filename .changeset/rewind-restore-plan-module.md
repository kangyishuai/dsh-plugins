---
"@kangyishuai/dsh-session-rewind": patch
---

内部结构整理（无行为变化）：`files.js`（2256 → 1866 行）的**计划层**抽成 `lib/restore-plan.js`
（normalizeQuery / currentStateOf / 哈希比对 / planRestore / summarize），计划不再与写盘回滚混在一起；
`SKIP_REASONS` / `CONFLICT_REASONS` 这两个对外词表独立成 `lib/reasons.js`（两层共用一份），
`messageOf` / `isSeq` 收敛到存储层。新增 5 条不经编排层的计划层单测。
