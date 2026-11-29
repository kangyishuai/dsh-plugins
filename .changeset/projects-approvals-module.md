---
"@kangyishuai/dsh-projects": patch
---

内部结构整理（无行为变化）：审批队列的状态机（上限与淘汰、占位 claim / TTL 接管、过期回收、
已执行不可再动、分页、审计留痕）从 `store.js` 抽到 `lib/approvals.js`；`store.js`
保留同名门面方法，`MAX_APPROVALS` / `APPROVAL_CLAIM_TTL_MS` 继续从 store 导出。
新增 6 条不依赖 projects.json 的队列单测。
