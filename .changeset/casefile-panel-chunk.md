---
"@kangyishuai/dsh-casefile": patch
---

内部整理（无行为变化，除加载期降级）：案卷面板 `CasefilePanel`（证据 / 义务 / 自主性三区，
1,030 行）与 `CasefileIcon` 搬进同包 chunk `lib/client.cf-panel.js`，
`createCasefilePanel(deps)` 返回 `{ CasefilePanel, CasefileIcon }`（ADR 0030 Stage 5g）。
`client.js` 2,191 → 1,233 行（净 −958）。

client 侧惰性构建（chunk 异步到货，渲染期再建 —— Stage 5f 的教训），并 `CasefileIcon` 保留同名转发包装。
测试侧：`client-ux.test.js` 的 vm 沙箱补上 `require.async`；`destructive-ui-autofocus` 守卫
改为读 client 半全部源码（焦点管理随面板搬进了 chunk）。

验证：`pnpm probe:client-chunk --plugin casefile` → `cfPanel: true`；
casefile 单测 326 pass；`pnpm verify` V=0。
