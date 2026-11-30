---
"@kangyishuai/dsh-next-step": patch
---

内部整理（无行为变化，除加载期降级）：下一步 UI 组件（决策卡 `NextStepTail` / 幽灵卡 `NextStepGhost` /
设置分节 `NextStepSettings` / 诊断文本，1,574 行）搬进同包 chunk `lib/client.ns-views.js`，
`createNsViews(deps)`（ADR 0030 Stage 5e）。`client.js` 2,692 → 1,234 行（净 −1,458，首次低于 2,000）。

client 侧保留同名转发包装（chunk 未就绪渲染 null）。
测试侧：新增公共辅助 `scripts/lib/client-test-runtime.mjs` 的 `chunkRequire({ clientPath, ownerId, browser })`，
三个自己手搓 vm 沙箱的测试文件接上了 `require.async`（此前 chunk 被吞、9 条「⌘↵ 接管」用例假红）。

验证：`pnpm probe:client-chunk --plugin next-step` → `nsViews: true`；
next-step 单测 307 pass；`pnpm verify` V=0。
