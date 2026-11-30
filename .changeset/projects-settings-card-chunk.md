---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除一处加载期降级）：项目设置卡 `B3ContextCard`（902 行：授权卡 / 线程默认模型 /
从会话开线程 / @ 源状态）搬进同包 chunk `lib/client.settings-card.js`，依赖经 `createB3ContextCard(deps)`
注入（ADR 0030 Stage 3c）。`client.js` 16,828 → 15,968 行（净 −860），ARCH006 基线同步收紧。

**降级语义**：设置卡 chunk 未到达时该段留空（切走再切回即可）。
真机验证：`pnpm probe:client-chunk --plugin projects` → 5 片 chunk 全 true。
