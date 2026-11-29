---
"@kangyishuai/dsh-session-rewind": patch
---

内部结构整理（无行为变化）：孤儿清理不再自己拼插件数据布局，改为消费调用方注入的
`paths`（即文件引擎的 `store.paths`），未注入时用 `paths.js` 的 `pluginDataDir` 兜底。
同一棵数据树现在只有一个布局所有者；新增 1 条「布局可注入」的单测。
