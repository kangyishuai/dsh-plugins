---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除一处加载期降级）：库视图 `LibraryView`（449 行）与例程视图 `RoutinesView`（708 行）
搬进同包 chunk `lib/client.views.js`，依赖经 `createViews(deps)` 注入（ADR 0030 Stage 3d）。
`client.js` 15,968 → 14,890 行（净 −1,078），ARCH006 基线同步收紧。

**降级语义**：对应页签 chunk 未到达时该页签留空（切走再切回即可）。
真机验证：`pnpm probe:client-chunk --plugin projects` → 6 片 chunk 全 true。
