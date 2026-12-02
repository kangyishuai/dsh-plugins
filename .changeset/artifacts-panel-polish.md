---
"@kangyishuai/dsh-artifacts": minor
---

面板打磨：回收站支持**批量选择**（全选/恢复选中/删除选中，删除仍是两步确认 + dryRun 影响面）；加密分享的**口令强度提示**（弱/中/强，纯本地判定）。同时把工件库视图拆进 `lib/client.library.js` chunk（ADR 0030），client.js 从 1999 行降到 ~1600，为后续 UI 腾出行数预算。
