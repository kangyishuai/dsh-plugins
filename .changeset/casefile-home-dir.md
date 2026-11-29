---
"@kangyishuai/dsh-casefile": patch
---

内部整理（无行为变化）：主目录解析收敛到 `lib/paths.js` 的 `homeDir()`
（`$HOME` → `$USERPROFILE` → 注入值，空串不算命中）。`spec-actions.js` 原先两处直接读
`process.env.HOME ?? process.env.USERPROFILE`，现已改用该函数；守卫禁止别处再直读。
