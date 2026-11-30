---
"@kangyishuai/dsh-btw": patch
---

内部整理（无行为变化，除加载期降级）：旁白面板主体 `BtwBody`（答案渲染 / 草稿同步 / 工具栏 /
折叠，850 行）搬进同包 chunk `lib/client.btw-body.js`，`createBtwBody(deps)` → `buildBtwBody(env)`
（ADR 0030 Stage 5f）。`client.js` 2,623 → 1,838 行（净 −785）。

这一块在 `apply()` 闭包里，用「env 每次注入」（25 项）搬走；chunk 未就绪时面板主体渲染 null。
三条源码守卫跟着改为读 client 半全部，其中 `paths-single-source` 需排除 client 半文件
（chunk 里的 `"/btw"` 是命令文本，不是目录名）。

验证：`pnpm probe:client-chunk --plugin btw` → `btwBody: true`；btw 单测 134 pass；`pnpm verify` V=0。
