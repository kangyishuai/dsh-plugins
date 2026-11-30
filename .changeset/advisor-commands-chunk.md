---
"@kangyishuai/dsh-advisor": patch
---

内部整理（无行为变化，除加载期降级）：**命令面板与建议加载层**（`/advisor` 选项构建 / 候选抓取 /
草稿写入 / 选中动作 / 建议加载，7 个函数，390 行）搬进同包 chunk `lib/client.advisor-commands.js`，
`createAdvisorCommands()` → `buildAdvisorCommands(env)`（ADR 0030 Stage 6d）。
`client.js` 3,334 → 3,023 行（两轮累计 5,267 → 3,023，−43%）。

client 侧用「返回函数表 + destructure」接线（chunk 未就绪返回空实现），接线成本约 10 行。
两个 vm 测试桩补上 `require.async`。

验证：`pnpm probe:client-chunk --plugin advisor` → 三片全 true；advisor 单测 264 pass；`pnpm verify` V=0。
