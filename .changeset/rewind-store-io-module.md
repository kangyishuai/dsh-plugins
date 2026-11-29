---
"@kangyishuai/dsh-session-rewind": patch
---

内部结构整理（无行为变化）：文件引擎的**存储层**从 `files.js`（2731 → 2256 行）抽成
`lib/store-io.js` —— 布局（paths/session/trash/rescue/blob 路径）、原子写、blob 与 entries 读写、
`FileStoreError` / 失败码 / `safeSegment` / `hexOf` / `errorCode`。编排层（捕获、plan、rescue、apply）
只依赖这一层的返回对象；`orphans.js` 与本模块因此共用同一份布局。新增 5 条存储层单测。
