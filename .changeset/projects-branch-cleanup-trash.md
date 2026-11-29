---
"@kangyishuai/dsh-projects": patch
---

内部结构整理（无行为变化）：`service.js`（6726 → 6371 行）再抽出两个模块 ——
`lib/branch-cleanup.js`（分支/worktree 清理：线程忙 → 分支归属 → 已合并 → 未推送 → worktree 干净，
默认 dry-run、真删要 confirm）与 `lib/project-trash.js`（回收站看/清单条/还原/保留期清理）。
六个源码守卫跟着实现搬到新文件。
