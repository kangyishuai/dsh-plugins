---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除一处加载期占位）：`ProjectDetail` 里的协调者/线程/模型/PR/目录相关 state 与回调
（524 行、94 个绑定）搬进同包 chunk `lib/client.detail-coordinator.js`，导出自定义 hook
`useDetailCoordinator(ctx)`（ADR 0030 Stage 4c）。`client.js` 12,123 → 11,742 行（净 −381），
ARCH006 基线同步收紧。

**hooks 顺序保障**：这批是 `useState`/`useCallback`，所以 `ProjectDetailSafe` 加了就绪门禁——
chunk 未到货时先渲染占位，到货后第一次真实渲染一次性跑完 hooks，之后顺序不变。

**降级语义**：详情页首次出现会等一个 chunk（毫秒级占位），与主面板占位同一套语义。
真机验证：`pnpm probe:client-chunk --plugin projects` → 10 片 chunk 全 true。
