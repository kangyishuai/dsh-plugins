---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除加载期占位）：`ProjectDetail` 的右栏（指令 / 记忆 / 上下文三段 +
模板/预算/目录/提醒/库入口 RailSection，816 行）搬进同包 chunk `lib/client.project-rail.js`，
`createProjectRail(deps)` + 每帧 `ctx`（ADR 0030 Stage 4e）。`client.js` 11,359 → 10,658 行
（净 −701），ARCH006 基线同步收紧。

**顺带**：`chunks-deps` 守卫的搜索范围从 `client.js` 扩到 client 半全部源码 —— 右栏 chunk 自己
创建设置卡与记忆面板，创建点不再住在 `client.js`。
**降级语义**：右栏 chunk 未到达时整栏留空（下一次渲染即恢复）。
真机验证：`pnpm probe:client-chunk --plugin projects` → 12 片 chunk 全 true。
