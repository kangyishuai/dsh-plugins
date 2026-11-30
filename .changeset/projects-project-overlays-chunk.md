---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除加载期降级）：`ProjectDetail` 渲染参数列表尾部的覆盖层组（右栏值行编辑器
目录/指令/记忆 ×3、删除确认、清空确认，324 行）搬进同包 chunk `lib/client.project-overlays.js`，
`createProjectOverlays(deps)` **返回数组**、client 侧 `...overlayElements` 摊平（ADR 0030 Stage 4f）。
`client.js` 10,658 → 10,414 行（净 −244），ARCH006 基线同步收紧。

**顺带**：`A3` 守卫（目录超限 toast 文案）改用统一的 `readClientHalfSource()`——这已是第 8 次
「只扫 client.js 的守卫」修复。
**降级语义**：覆盖层 chunk 未到达时这些编辑器/确认框不出现（下一次渲染即恢复）。
真机验证：`pnpm probe:client-chunk --plugin projects` → 13 片 chunk 全 true。
