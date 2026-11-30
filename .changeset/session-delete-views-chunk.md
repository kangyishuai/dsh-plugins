---
"@kangyishuai/dsh-session-delete": patch
---

内部整理（无行为变化，除加载期降级）：删除/回收站 UI 组件（删除确认框 / 回收站面板 / 回执行 /
设置分节 / toast，1,541 行）搬进同包 chunk `lib/client.sd-views.js`，`createSdViews(deps)`
（ADR 0030 Stage 5d）。`client.js` 3,443 → 2,007 行（净 −1,436）。

client 侧保留同名转发包装（chunk 未就绪渲染 null）；测试侧两处改动：
`data-*` 锚点守卫改为读「client 半全部源码」，两个 vm 测试桩补上 `require.async`。
同时修掉一个注入键名不一致（`SETTINGS_SAVE_TIMING` vs `settingsSaveTiming`）。

验证：`pnpm probe:client-chunk --plugin session-delete` → `sdViews: true`；
session-delete 单测 163 pass；`pnpm verify` V=0。
