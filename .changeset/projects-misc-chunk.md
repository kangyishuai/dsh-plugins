---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除加载期降级）：产物查看器 `ArtifactViewer`、回收站面板 `PanelTrash`、
提醒面板 `RemindersPanel`、通知浮层 `ProjectsNotifier`、线程重命名 `ThreadRename` 五个组件搬进同包 chunk
`lib/client.misc.js`，由 `createMisc(deps)` 构造（ADR 0030 Stage 3e）。`client.js` 14,890 → 14,042 行
（净 −848），ARCH006 基线同步收紧。

chunk 之间改为通过 **getter** 取组件（`getValue: () => ensureMisc()?.X ?? null`），谁先加载完都不影响；
未就绪时渲染空组件。真机验证：`pnpm probe:client-chunk --plugin projects` → 7 片 chunk 全 true。
