---
"@kangyishuai/dsh-casefile": patch
---

内部整理 + 修复：builder 会话索引从 `core/store.js` 拆进 `core/builder-sessions.js`，并修掉压缩后仍高于
阈值的写放大问题——原先按「保留最新 5000 行」压缩，而 5000 行约 300 KiB，压完仍在 256 KiB 触发线之上，
于是之后每追加一行都会整文件重写一次。现改为同时受字节预算（192 KiB，留滞回）与行数上限约束。
`store.js` 645 → 575 行。
