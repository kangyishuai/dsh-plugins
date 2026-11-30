---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化，除加载期降级）：`ProjectDetail` 里的详情页 tab 内容分发（`body`，530 行）
搬进同包 chunk `lib/client.project-body.js`（ADR 0030 Stage 4b）。deps 注入 `h`/`styles`/`T`/`text`
与 `ensureViews` 委托，逐帧 `ctx` 传局部量。`client.js` 12,567 → 12,123 行（净 −444），
ARCH006 基线同步收紧（Stage 4a 的 +14 增量登记已随文件缩小删除）。

**降级语义**：chunk 未到达时该页签留空（下一次渲染即恢复）。
守卫补强：`chunks-render` 新增 project-body 用例，锁「哪个页签委托给哪个 chunk」的分发关系。
真机验证：`pnpm probe:client-chunk --plugin projects` → 9 片 chunk 全 true。
