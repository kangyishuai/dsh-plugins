---
"@kangyishuai/dsh-projects": patch
---

内部结构整理（无行为变化）：提醒的**进程内定时器生命周期**从 `service.js`（6241 → 6151 行）抽成
`lib/reminder-timers.js` —— `armReminders`（按盘上记录重建、幂等）、`fireReminder`（到点写回/未到点再排）、
`dispose`、`state`。提醒的持久化 CRUD 仍留在 service；`setTimeout` 2^31 上限、重启补投、`unref`
这些边界现在只在一处。
