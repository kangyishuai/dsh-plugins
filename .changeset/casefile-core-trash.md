---
"@kangyishuai/dsh-casefile": patch
---

内部整理（无行为变化）：项目回收站（搬迁/列表/恢复/彻底删除 + 条目名与目录统计）从 `core/store.js`
拆进 `core/trash.js`，能力显式注入。`store.js` 902 → 676 行。调用方改为直连 `store.trash.*`，
不留转发层（转发只会多一跳、不消除复杂度）。
