---
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（无行为变化）：一次回溯的「聊天影响面」四数字（`removedCount` / `removedMessageCount` /
`tokens` / `crossesOpenToolCall`）收敛到 `plan.js` 的 `chatImpact()`。此前执行响应、审计记录、
预览回执、agent 工具四处各算一遍，漂移时不会报错，只会让「用户看到的回执」与「落盘的审计」不一致。
