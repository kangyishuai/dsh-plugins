---
"@kangyishuai/dsh-advisor": patch
---

**用户可见文案变化**：成本行里的 token 数改为 K/M 两档（1.2M tokens 现在显示 `1.2M`，
此前显示 `1234.0k`）。同时把该纯函数抽成 `lib/format.js` 并补单测（挡住「该进位没进位」的写法）。

跨包说明：`btw` 有一份口径相同、档位更全的实现（`btw/lib/format.js`，K/M/B/T）；两个包不共享
运行时依赖（ADR 0025），因此各留一份，差异记录在 `docs/architecture/tasks.md §5` 的 B-8。
