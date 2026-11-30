---
"@kangyishuai/dsh-advisor": patch
---

内部整理（无行为变化，除加载期降级）：设置分节 `AdvisorSettings`（2,054 行，占 client.js 39%）
搬进同包 chunk `lib/client.advisor-settings.js`，`createAdvisorSettings(deps)` 注入 35 项模块级
常量与纯函数；client 侧用 `AdvisorSettingsLazy` 惰性包装（组件身份稳定，chunk 未到达时渲染 null）。
`client.js` 5,267 → 3,303 行（净 −1,964）（ADR 0030 Stage 5a 跨插件推广）。

新 chunk 2,134 行属搬迁中间态（>2,000 新文件上限，已按规矩在基线登记），下一阶段继续拆。
真机/自动化验证：`pnpm probe:client-chunk --plugin advisor` → `advisorSettings: true`；
advisor 单测 264 pass；`pnpm gate:all` 8/8 插件全绿。
