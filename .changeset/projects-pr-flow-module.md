---
"@kangyishuai/dsh-projects": patch
---

内部结构整理（无行为变化）：PR 生命周期（`openPr` / `mergePr`）从 `service.js`（7404 → 7004 行）
抽到 `lib/pr-flow.js`（453 行），service 只注入三项依赖并转调。判定链、闸门顺序、push 兜底与
写回线程状态的语义完全不变；3 条源码守卫改为扫描新模块。
另修 session-delete 一条满负载下会偶发假的定时器测试（固定 sleep → 轮询）。
