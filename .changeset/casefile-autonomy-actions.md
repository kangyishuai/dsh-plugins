---
"@kangyishuai/dsh-casefile": patch
---

内部结构整理（无行为变化）：**自主度 / 构建者 / 构建循环**从 `actions.js`（1511 → 970 行）抽成
`lib/autonomy-actions.js` —— 唯一驱动宿主会话的一组动作（起/等 builder、起构建、跑检查、推进循环），
依赖 `sessions` 与 `checkers` 两个端口；跨模块调用（`closeObligation`/`refreshStaleness`/`readRunData`）
改为显式注入。
