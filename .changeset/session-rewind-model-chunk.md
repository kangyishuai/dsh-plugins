---
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（无行为变化，除加载期降级）：回溯**模型层**（状态 store / cut 解析 / 草稿召回 / 各类归一化与
影响面判定 / 格式化，69 个纯函数 + 2 个 store hook，1,490 行）搬进同包 chunk
`lib/client.rewind-model.js`，`createRewindModel(deps)`（ADR 0030 Stage 6a）。
`client.js` 4,862 → 3,931 行（净 −931；两轮累计 −2,463）。

- client 侧对 67 个仍被引用的函数保留**同名转发包装**（chunk 未就绪返回 undefined）；
- `activeSession` / `DoubleEscape` / `useStore` 等两边都要用的声明**留在 client**，chunk 通过 deps 取；
- `client.test.js` 里的 `applyHarness`（第二套 vm 沙箱）补上 `require.async`。

验证：`pnpm probe:client-chunk --plugin session-rewind` → `rewindModel: true`；
session-rewind 单测 335 pass；`pnpm verify` V=0。
