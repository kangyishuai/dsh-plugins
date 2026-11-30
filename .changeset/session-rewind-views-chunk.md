---
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（无行为变化，除加载期降级）：回溯 UI 组件（确认浮层 / 候选列表 / 对话框 / toast /
抽屉四个页签 / 设置分节 / 会话头部入口，1,704 行）搬进同包 chunk `lib/client.rewind-views.js`，
`createRewindViews(deps)`（ADR 0030 Stage 5c）。`client.js` 6,394 → 4,862 行（净 −1,532）。

- 测试通过 `__test` 的具名导出调用这些组件，所以 client 侧保留了 19 个**同名转发包装**：
  名字与签名不变，测试无需改动；chunk 未就绪时包装渲染 null。
- 设置分节的依赖是 `apply()` 里运行时赋值的，改为 chunk 内部持有 + `setSettingsSectionDeps()`
  推送（组件自带兜底），client 侧在 apply 与 chunk 到货两处推送。
- 两个 vm 测试桩补上了 `require.async`（读文件 → 同 sandbox 执行 → factory 结果 → 同步 thenable）。

验证：`pnpm probe:client-chunk --plugin session-rewind` → `rewindViews: true`；
session-rewind 单测 335 pass；`pnpm verify` V=0。
