---
"@kangyishuai/dsh-projects": patch
---

修复删除项目永远失败（P0）：`createProjectDeletion()` 在 `this.dataRoot` 还是空串时**按值**捕获了它（`service` 到 `init()` 才赋值），于是每次删除都抛 `projects: trashDirFor requires dataRoot`，项目既删不掉、也进不了回收站。改为传 getter、用 `rootOf()` 惰性读取；同一处 `previewDeleteProject` 的内容目录与工作区目录也要跟着用真值（原先会拼出 `/<id>`）。
