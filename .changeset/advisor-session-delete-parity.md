---
"@kangyishuai/dsh-advisor": patch
"@kangyishuai/dsh-session-delete": patch
---

测试补充（无行为变化）：为跨半手抄常量补对照测试 —— advisor 的 `COMMAND_NAME`（命令名漂移会让
提示与实际注册的斜杠命令对不上）、session-delete 的 `BATCH_CHUNK`（分块超上限会「全选后点了没反应」）。
约定写进 `docs/plugin-conventions.md` §7.7.5。
