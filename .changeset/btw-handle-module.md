---
"@kangyishuai/dsh-btw": patch
---

内部整理（无行为变化）：`/btw` 的命令处理（参数解析、抽屉追问、两种旁问模式、失败回执）从
`service.js` 搬进 `lib/handle.js`，依赖显式注入，不再借用类的字段。`service.js` 629 → 442 行，
只剩构造依赖与 RPC 转发。默认文案字典 `FALLBACK` 同时搬进 `messages.js`（它本来就属于文案模块）。
