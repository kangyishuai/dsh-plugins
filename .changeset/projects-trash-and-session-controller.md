---
"@kangyishuai/dsh-projects": patch
---

修复回收站为空与协调者/会话创建不可用（同一类 P0）：`ProjectsService` 构造期按值接收了 `this.dataRoot`（`""`）与 `this.sessionController`（`undefined`）——两者都要到 `init()` 才赋值，于是 `projectTrash.listTrash()` 在 `./trash` 里找、`deleteProject` 抛 `trashDirFor requires dataRoot`、`sendToCoordinator` 报 `session controller unavailable`。

- `dataRoot` 改为**构造时**就 `projectsRoot(config)` 赋好（纯函数，只依赖 config），五个协作对象不再捕获空串；
- `sessionController` 改为惰性 getter（`coordinatorWake` / `provisioning` / `presets` 三处），运行时调用点保持值语义。
