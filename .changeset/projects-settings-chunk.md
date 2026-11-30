---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除加载期降级）：设置分节 `ProjectsSettings`（设置页「项目」分节字段与
危险操作开关，1,575 行）搬进同包 chunk `lib/client.projects-settings.js`，
`createProjectsSettings(deps)`（ADR 0030 Stage 6b）。`client.js` 8,047 → 6,542 行
（两轮累计 18,765 → 6,542，**−65%**，18 片 chunk）。

client 侧惰性构建（chunk 异步到货，渲染期再建）；20 项依赖一次性注入。

**一条「不该拆」的结论也写进了 ADR**：详情页 `ProjectDetail` 是接线 hub，试拆一次立刻暴露 51 项
依赖（大半是 client 侧惰性构建的 chunk 产物），拆它只把耦合藏起来 → **projects 的拆分到此为止**。

验证：`pnpm probe:client-chunk --plugin projects` → `projectsSettings: true`；
projects 单测 884 pass；`pnpm verify` V=0。
