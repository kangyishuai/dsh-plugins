---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除加载期占位多等一个 chunk）：`ProjectDetail` 里最后一大块状态与回调
（页签 / 数据加载 / 草稿 / 路线 / 删除 / 授权 / 清理 / 回收站 / 目录编辑，721 行、92 个绑定）
搬进同包 chunk `lib/client.detail-core.js`，导出 `useDetailCore(ctx)`（ADR 0030 Stage 4i）。
`client.js` 8,627 → 8,030 行（净 −597），ARCH006 基线同步收紧。

**顺序约束**：三个 detail hook chunk 的运行顺序固定为 core → coordinator → overview
（后两个通过 ctx 读前者产出的状态），门禁要求三个都到货才渲染详情。
真机验证：`pnpm probe:client-chunk --plugin projects` → 16 片 chunk 全 true。
