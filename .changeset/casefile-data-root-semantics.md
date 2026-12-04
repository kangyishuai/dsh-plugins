---
"@kangyishuai/dsh-casefile": minor
---

`dataRoot` 统一为 DSH 数据根（插件目录是 `<dataRoot>/casefile`），新增 `pluginDataDir` 直接指定插件目录；旧语义（`dataRoot` = 插件目录）**立即移除**、不做自动检测：显式配置过的用户把值挪到 `pluginDataDir`，或把数据移到 `<dataRoot>/casefile` 下（[ADR 0034](https://github.com/kangyishuai/dsh-plugins/blob/main/docs/adr/0034-data-root-and-plugin-dir.md)）。
