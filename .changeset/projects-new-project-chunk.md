---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除一处加载期降级）：新建项目弹窗（`NewProjectModal`，461 行）搬进同包 chunk
`lib/client.new-project.js`，用 `createNewProjectModal(deps)` 显式注入 11 项依赖（ADR 0030 Stage 2）。
`client.js` 18,601 → 18,173 行（净 −428），ARCH006 基线同步收紧。

**降级语义**：chunk 尚未到达时弹窗不渲染（用户再点一次即可）；到达后惰性创建一次，组件身份保持稳定。
真机验证：`pnpm probe:client-chunk --plugin projects` → `chunks {"interaction":true,"newProject":true}`。
