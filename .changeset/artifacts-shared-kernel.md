---
"@kangyishuai/dsh-artifacts": patch
---

内部整理（无行为变化）：新增 `lib/artifact-types.js` **共享内核**——`ArtifactError`、全部结构 typedef
与类型常量（`ARTIFACT_KINDS` / `KIND_INFO` / `IMAGE_EXT` / `MAX_BYTES`）搬进一个零依赖模块。
`store.js` 从内核 import 并保留 re-export，调用方零改动；依赖方向变成
`artifact-types.js ← store.js`（此前这三样住在 store 里，导致纯函数层无法单独拆出）。
