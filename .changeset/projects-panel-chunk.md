---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除一处加载期降级）：侧栏主面板 `ProjectsPanel`（1,154 行）搬进同包 chunk
`lib/client.panel.js`，依赖经 `createProjectsPanel(deps)` 注入（含兄弟组件与另一个 chunk 的弹窗工厂）
（ADR 0030 Stage 3b）。`client.js` 17,910 → 16,828 行（净 −1,082），ARCH006 基线同步收紧。

**降级语义**：主面板 chunk 未到达时渲染一行占位 `…`（秒级内即恢复）。
真机验证：`pnpm probe:client-chunk --plugin projects` →
`chunks {"interaction":true,"memory":true,"newProject":true,"panel":true}`。
