---
"@kangyishuai/dsh-advisor": patch
---

命令回执（`[data-advisor-receipt]`）在宿主不广播 `command/executed` 的版本上不再缺失：除事件外再兜底监听**新增**的命令节点（宿主锚点 `[data-chat-flow-kind="command"]`），只处理注册之后出现的节点，刷新历史不会补弹。修复 #469 的桌面回归断言。
