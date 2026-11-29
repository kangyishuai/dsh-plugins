---
"@kangyishuai/dsh-casefile": patch
---

内部结构整理（无行为变化）：工具动作表从 `service.js`（734 行）抽成 `lib/tool-handlers.js` ——
41 条纯 1:1 直传由名单生成（新增动作只需加一行），9 条有会话语义/改名的保持显式。
新增契约测试：对照 `tools.js` 源码的 `handlers.<name>` 检查覆盖面，漏加会立刻红。
