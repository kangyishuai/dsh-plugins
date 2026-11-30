---
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（无行为变化，除加载期降级）：**抽屉数据层**（抽屉/回收站/救援点/审计/prefs/健康检查的
加载与动作，31 个函数，601 行）搬进同包 chunk `lib/client.rewind-drawer.js`，
`createRewindDrawer()` → `buildRewindDrawer(env)`（ADR 0030 Stage 6c）。
`client.js` 3,931 → 3,479 行（三轮累计 6,394 → 3,479，−46%）。

这些函数原先定义在 `apply()` 里、client 侧按名称调用，搬走后**只需一行 destructure** 接线
（chunk 未就绪时返回一组空实现），不需要逐个转发包装。

验证：`pnpm probe:client-chunk --plugin session-rewind` → 三片全 true；
session-rewind 单测 335 pass；`pnpm verify` V=0。
