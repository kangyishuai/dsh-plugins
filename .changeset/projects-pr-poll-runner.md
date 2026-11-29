---
"@kangyishuai/dsh-projects": patch
---

内部结构整理（无行为变化）：PR 轮询的**一次性遍历**从 `service.js`（6371 → 6241 行）抽成
`lib/pr-poll-runner.js` —— 按项目 → 按仓库分组跑 `gh pr list`、解析、算线程 patch、写回 CI 状态；
轮询节奏（定时器/开关/退避）仍留在 service。三条源码守卫跟着实现搬到新文件。
