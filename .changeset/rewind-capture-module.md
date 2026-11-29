---
"@kangyishuai/dsh-session-rewind": patch
---

内部结构整理（无行为变化）：`files.js`（1866 → 1470 行）的**捕获层**抽成 `lib/capture.js` ——
工具写入 → entry 的全部护栏（大小上限、二进制、符号链接、工作区外、`.git`/`node_modules`、
存储闸、skipped entry 落盘、自动清理通知）；纯路径校验独立成 `lib/workspace-path.js`。
新增 5 条捕获层单测（逐条护栏都断言「原因 + 落盘的 skipped entry」）。
