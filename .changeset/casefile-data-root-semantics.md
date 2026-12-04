---
"@kangyishuai/dsh-casefile": minor
---

`dataRoot` 统一为 DSH 数据根（插件目录是 `<dataRoot>/casefile`），新增 `pluginDataDir` 直接指定插件目录；指向旧布局的 `dataRoot` 保留一个发布版本的兼容与启动告警（[ADR 0034](https://github.com/kangyishuai/dsh-plugins/blob/main/docs/adr/0034-data-root-and-plugin-dir.md)）。
