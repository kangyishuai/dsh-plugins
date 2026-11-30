---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除加载期降级）：`ProjectDetail` 渲染参数列表开头的头部区（返回 / 标题 / 收藏 /
⋯ 菜单 / 下一步 / 协调者区，329 行）搬进同包 chunk `lib/client.project-header.js`，
`createProjectHeader(deps)` 返回数组、client 侧 `...headerElements` 摊平（ADR 0030 Stage 4g）。
`client.js` 10,414 → 10,167 行（净 −247），ARCH006 基线同步收紧。

**降级语义**：头部区 chunk 未到达时这些区块不出现（下一次渲染即恢复）。
真机验证：`pnpm probe:client-chunk --plugin projects` → 14 片 chunk 全 true。
