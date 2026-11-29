---
"@kangyishuai/dsh-casefile": patch
---

内部整理（无行为变化）：项目库（建/读/改/归档 + 列表 + 「最近打开」）从 `core/store.js` 拆进
`core/projects.js`，依赖显式注入。`store.js` 575 → 481 行（C4 累计 902 → 481）；
`store.*` 的 10 个方法保留为一行委托，调用方不感知搬迁。
