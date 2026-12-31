---
"@kangyishuai/dsh-casefile": patch
---

收紧 casefile 的私有存储权限：在 POSIX 上，插件激活/构造时会创建或收紧 `<dataRoot>/casefile`（或 `pluginDataDir`）为 `0700`，并把已知顶层数据文件（含 `.broken` 兄弟与可识别的原子写临时残留）以及 `projects/`、`trash/` 递归树收紧为 `0700` 目录 / `0600` 文件，只改权限、不改内容；未知顶层条目（包括符号链接）不迁移、不跟随，硬链接文件迁移跳过、写入拒绝（rename/搬移只移动目录项）。新写入的项目记录、JSONL 记录、审计、会话指针、builder 会话索引、归档产物、规格包、报告与 bundle 都落在 `0700` 目录、`0600` 文件上。读守卫同样覆盖审计、JSONL、builder 会话、项目枚举与回收站，符号链接/越界私有路径 fail-closed（不跟随、不 chmod 目标）；回收站 `trash/` 为符号链接时 scan/purge 拒绝操作，不删除根外内容；嵌套符号链接/特殊条目在影响面统计中跳过（不跟随/不读取），manifest 为符号链接时 `listTrash` 元数据降级、`restoreTrash` 保持原有 not-found 且条目保留。外部产物源文件只读、权限不变，既有导出/回收站/审计行为不变。
