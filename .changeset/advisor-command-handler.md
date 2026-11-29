---
"@kangyishuai/dsh-advisor": patch
---

内部整理（无行为变化）：`/advisor` 命令处理（子命令解析 → 改设置 / 跑顾问 / 出报告 / 体检 → 拼回执，
121 行）从 `service.js` 拆进 `lib/command-handler.js`，能力显式注入。`service.js` 1,359 → 1,267 行，
只剩 RPC 与装配。
