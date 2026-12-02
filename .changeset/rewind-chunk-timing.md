---
"@kangyishuai/dsh-session-rewind": patch
---

修复 deferred chunk 时序导致的回溯不可用（#453 / #466）：`createStore` / `sanitizePrefs` / `createRecallCache` 在 chunk 就绪前不再返回 `undefined`（`store.set` 崩溃 → 抽屉打不开、设置分节崩、↑ 召回失效）。web 冒烟 63 PASS、桌面回归 35 PASS。
