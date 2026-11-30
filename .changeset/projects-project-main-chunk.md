---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除加载期降级）：`ProjectDetail` 的主内容容器（页签条 + tabpanel + 窄窗切换 +
composer + 右栏挂载位，1,677 行）搬进同包 chunk `lib/client.project-main.js`，
`createProjectMain(deps)` + 每帧 `ctx`（ADR 0030 Stage 4h）。`client.js` 10,167 → 8,627 行
（净 −1,540，首次跌破 9,000 行），ARCH006 基线同步收紧。

**注意**：该 chunk 会渲染上游 chunk 产出的 `body`（`client.project-body`）与
`rail`（`client.project-rail`），通过 ctx 传入。
**降级语义**：容器 chunk 未到达时主内容区留空（下一次渲染即恢复）。
真机验证：`pnpm probe:client-chunk --plugin projects` → 15 片 chunk 全 true。
