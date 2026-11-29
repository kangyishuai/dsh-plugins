---
"@kangyishuai/dsh-casefile": patch
---

内部结构整理（无行为变化）：**规格包 / 报告 / 打包 / 外部报告摄入**从 `actions.js`（1981 → 1695 行）抽成
`lib/spec-actions.js`；业务错误类型 `CasefileActionError` 收到 `lib/core/errors.js`（跨模块共用同一个类，
否则 `instanceof` 会失效）。
