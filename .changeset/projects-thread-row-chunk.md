---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除加载期降级）：`ProjectDetail` 里的线程行渲染 `threadRowView`（1,599 行）
搬进同包 chunk `lib/client.thread-row.js`（ADR 0030 Stage 4a）。依赖按生命周期切成两半：
`deps`（稳定：`h` / `styles` / `T` / `text` / `call`）+ `ctx`（每次渲染新建的 60 个局部量与回调）。
`client.js` 14,042 → 12,553 行（净 −1,489），ARCH006 基线同步收紧。

**降级语义**：chunk 未到达时线程行留空（下一次渲染即恢复）。
真机验证：`pnpm probe:client-chunk --plugin projects` → 8 片 chunk 全 true。
