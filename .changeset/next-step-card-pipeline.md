---
"@kangyishuai/dsh-next-step": patch
---

内部整理（无行为变化）：卡片生成流水线（一次补全 → 多层重试 → 宽容解析 → 落地校验）从 service 搬进
`lib/card-pipeline.js`，能力显式注入（llm / 诊断 / 日志 / 路由 / 语言）。`service.js` 1,544 → 1,311 行，
只剩 RPC 与编排；连同第 145–146 轮的 `session-view.js`、`diagnostics.js`，N3 拆分完成。
