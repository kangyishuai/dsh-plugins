---
"@kangyishuai/dsh-advisor": patch
"@kangyishuai/dsh-projects": patch
"@kangyishuai/dsh-session-delete": patch
---

适配 DSH 0.4.0-rc.1：projects 的 Library 文件面改用 `workspaceFiles.scopeOf` 与绝对坐标，routine/提醒在可确定唯一工作区时改用 `workspaceId`；session-delete 的 `workspace/session-stop` 载荷改为 `sessionIds`；advisor 移除已删除的 `agent/request-error` 统计分支，并在 `dsh.client.inject` 补上拆分后的 `@deepseek-ai/dsh-client-commands`。
