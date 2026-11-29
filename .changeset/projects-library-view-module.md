---
"@kangyishuai/dsh-projects": patch
---

内部结构整理（无行为变化）：库视图（`libraryView`）从 `service.js`（7004 → 6793 行）抽成
`lib/library-view.js` —— 文件面 / 产物面 / 记忆面与「一次调用最多列多少目录」的取数预算放在一起；
「目录 → 会话作用域」的判定独立成纯函数模块 `lib/session-scope.js`，库视图与文件搜索共用一份。
源码守卫跟着改读新模块。
