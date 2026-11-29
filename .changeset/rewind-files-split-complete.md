---
"@kangyishuai/dsh-session-rewind": patch
---

内部结构整理（无行为变化，W1 完结）：`files.js` **2731 → 368 行**，拆成 9 个职责单一的分层模块 ——
`store-io`（存储/布局）、`restore-plan`（计划）、`capture`（捕获护栏）、`apply`（写回与回滚）、
`rescue`（救援点）、`trash`（回收站）、`audit`（审计）、`gc`（容量治理）、`workspace-path`（纯路径校验）
与 `reasons`（原因词表）。`files.js` 只剩常量与装配，对外 `createFileStore` 形状不变。
