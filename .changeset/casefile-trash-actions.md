---
"@kangyishuai/dsh-casefile": patch
---

内部结构整理（无行为变化）：**回收站**（移入/列出/还原/彻底清空）从 `actions.js`（1695 → 1511 行）
抽成 `lib/trash-actions.js`；审计的「谁发起的」口径抽成 `lib/core/audit-origin.js`（工具 → `agent`、
UI → `user`、未传 → `unknown`），供多个动作模块共用同一份判定。
