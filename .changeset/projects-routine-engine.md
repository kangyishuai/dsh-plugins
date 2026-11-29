---
"@kangyishuai/dsh-projects": patch
---

内部结构整理（无行为变化）：**Routine 引擎**从 `service.js`（6241 → 5494 行）抽成
`lib/routine-engine.js` —— 宿主的 `schedule.*` 调用（创建/更新/启停/删除/立即执行/历史/对账）
与三个契约助手（`scheduleHost` / `scheduleEntry` / `holdSchedulePaused`）集中到一处：
「建后必须回读」「宿主不认 `patch.status`」这些规则现在只有一个实现位置。八条源码守卫跟着搬家。
