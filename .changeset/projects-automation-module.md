---
"@kangyishuai/dsh-projects": patch
---

内部结构整理（无行为变化，`service.js` 拆分收口）：**后台自动化**抽成 `lib/automation.js` ——
auto-resolve（每日一次）、auto-retry（失败后挂重试定时器）、PR 轮询开关、提醒 arm、唤醒对账的启动。
这些定时器共享同一纪律（进程内资源、`unref()`、dispose 全停、单例防重入），现在集中在一处；
`service.js` 7404 → 4624 行（−38%），只剩 Remote 转发与跨领域编排。
