---
"@kangyishuai/dsh-projects": patch
---

内部整理 + 一处可观察的降级：client 半里「用户交互之后才用」的两块代码（弹层焦点查询 `modalFocusables`、
例程删除影响面文案 `routineDeleteImpact`）搬进同包 chunk `lib/client.interaction.js`
（宿主 `require.async` 动态加载，见 ADR 0030）。`client.js` 18,620 → 18,601 行。

**降级语义**（chunk 加载失败或尚未到达时）：弹层不装焦点陷阱（Esc/Tab 循环失效，弹层本身可用）；
删除例程确认框的「影响面」一行留空。真机验证：`pnpm probe:client-chunk --plugin projects`
→ `chunks {"interaction":true}`。
