---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除一处加载期降级）：`ProjectDetail` 里的记忆面板搬进同包 chunk
`lib/client.memory.js` —— 碎片列表 `MemoryFragments`（204 行）与指令编辑面板 `memoryPane`（107 行）
改为 `MemoryPane` 组件，依赖经 `createMemoryViews(deps)` 注入（ADR 0030 Stage 3a）。
`client.js` 18,173 → 17,910 行（净 −263），ARCH006 基线同步收紧。

**降级语义**：chunk 未到达时「记忆」分区留空（切走再切回即可）。
真机验证：`pnpm probe:client-chunk --plugin projects` → `chunks {"interaction":true,"memory":true,"newProject":true}`。
