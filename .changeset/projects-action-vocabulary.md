---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，安全面加固）：动作词表收敛为唯一权威 `lib/actions.js`。此前 `tools.js` 的
`REQUESTABLE_ACTIONS`（申请面）与 `executor.js` 的 `DANGER_ACTIONS`（执行面）是**同一个集合的两份手写副本**，
漂移时表现为「审批收下了执行器永远拒绝的动作」或「执行器接受未经审批的动作」。现在两者引用同一个冻结数组，
可预授权/文件夹闸门子集也用 filter 派生，并补了不变式测试。
