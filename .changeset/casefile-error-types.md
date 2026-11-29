---
"@kangyishuai/dsh-casefile": patch
---

内部整理（无行为变化）：`CaseStoreError` 从 `core/store.js` 提到 `core/errors.js`，与
`CasefileActionError` 同处一处（存储层失败 vs 业务策略拒绝，注释写清分层）。依赖方向变为
`errors ← 各模块`：其它模块不必再「import 整个 store 只为拿一个错误类」，项目库/回收站里的
`CaseStoreError` 注入参数随之删除。`store.js` 481 → 448 行。
