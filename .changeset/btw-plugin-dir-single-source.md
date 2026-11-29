---
"@kangyishuai/dsh-btw": patch
---

内部整理（无行为变化）：插件目录名收敛为 `paths.js` 的 `PLUGIN_DIR` 唯一权威，`settingsPath()` 改为由
`btwRoot()` 推导。此前目录名在 `paths.js` 与 `settings.js` 各写一份，改目录名漏改一处会让
「设置写进 A 目录、历史读 B 目录」，且不报错。
