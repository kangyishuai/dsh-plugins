---
"@kangyishuai/dsh-session-delete": patch
---

删除会话时不再在 `archiveSession({ stopActivity: true })` 之后重复派发 `workspace/session-stop`：DSH 0.3.0-rc.5 与 0.4.0-rc.1 的归档都会由宿主停止活动（0.3 旧载荷 `{ sessionId }`，0.4 新载荷 `{ sessionIds }`）。归档能力缺失、宿主不提供停止路径、会话已归档（archive 为 no-op）或归档失败时仍保留显式停止兜底。
