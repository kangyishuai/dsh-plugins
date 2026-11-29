---
"@kangyishuai/dsh-artifacts": patch
---

内部整理（无行为变化）：目录布局收归 `paths.js` —— 新增 `PLUGIN_DIR`、`artifactsDir()`、
`artifactsTrashDir()`，`store.js` 不再手拼 `artifacts/` 与 `artifacts-trash/`。
目录名写两处时，改布局漏改一处不会报错，只会让「读 A 目录、写 B 目录」。
