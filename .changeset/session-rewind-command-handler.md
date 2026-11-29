---
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（无行为变化）：`/rewind` 命令的**分支决策**（both 模式的预览/确认/冲突判断、运行中会话拒绝、
回执拼装）从 `service.js` 回到它该在的 `command.js`（`createRewindCommandHandler`，依赖注入
`preview` / `executeRewind`）。service 1,070 → 1,021 行；解析、分支、文案三个面现在同处一文件。
