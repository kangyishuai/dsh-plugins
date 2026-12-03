---
"@kangyishuai/dsh-projects": patch
---

内部拆分：`client.js` 的产物内容查看器（Markdown 块解析 / 块渲染 / 产物缩略卡 / 进度环，约 425 行）搬进 `lib/client.artifact-view.js` chunk（ADR 0030 Stage 4j）。无用户可见行为变化。
