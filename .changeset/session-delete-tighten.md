---
"@kangyishuai/dsh-session-delete": patch
---

内部整理（无行为变化）：`DeleteSessionMenuItem` 与 `TrashFooterButton` 并入已有 chunk
`lib/client.sd-views.js`（复用同一个装载器，不新增文件）。`client.js` 2,007 → **1,912** 行，
**棘轮完成**（低于 2,000 上限，基线增量登记已清除）。

验证：session-delete 单测 163 pass；`pnpm verify` V=0；`pnpm probe:client-chunk --plugin session-delete` → `sdViews: true`。
