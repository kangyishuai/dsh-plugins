---
"@kangyishuai/dsh-casefile": patch
---

收紧 casefile 的私有存储权限：在 POSIX 上，插件激活/构造时会创建或收紧 `<dataRoot>/casefile`（或 `pluginDataDir`）为 `0700`，并把既有的已知私有文件与 `projects/`、`trash/` 递归树收紧为 `0700` 目录 / `0600` 文件，只改权限、不改内容。新写入的项目记录、JSONL 记录、审计、会话指针、builder 会话索引、归档产物、规格包、报告与 bundle 都落在 `0700` 目录、`0600` 文件上。未知顶层条目、公共父目录与硬链接不迁移；符号链接路径 fail-closed（不跟随、不 chmod 目标），写入侧拒绝符号链接与非普通文件。外部产物源文件只读、权限不变，既有导出/回收站/审计行为不变。
