---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除加载期占位多等一个 chunk）：`ProjectDetail` 里的 Overview 交互状态
（504 行、75 个绑定：药丸过滤 / 分组折叠 / 组内轮播 / 视图可见性 / 命令面板 / 右栏抽屉）
搬进同包 chunk `lib/client.detail-overview.js`，导出自定义 hook `useDetailOverview(ctx)`
（ADR 0030 Stage 4d）。`client.js` 11,742 → 11,359 行（净 −383），ARCH006 基线同步收紧。

**hooks 顺序**：`ProjectDetailSafe` 的就绪门禁现在要求两个 hook chunk 都到货才渲染详情。
真机验证：`pnpm probe:client-chunk --plugin projects` → 11 片 chunk 全 true。
