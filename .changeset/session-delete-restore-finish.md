---
"@kangyishuai/dsh-session-delete": patch
---

内部结构整理（无行为变化）：恢复的两条入口（用户点「恢复」与崩溃后的启动对账）共用
`lib/restore-finish.js` —— 删除前引用快照的归一（此前三处）、引用恢复 + 失败重试（此前两份）、
回执形状（重检读它，此前两份）各收敛成一处。各入口独有的失败语义与字段保持原样。
`operations.js` 1288 → 1245 行；新增 5 条 restore-finish 单测。
