---
"@kangyishuai/dsh-session-delete": patch
---

删除会话时不再依赖宿主 `archiveSession({ stopActivity: true })` 吞掉停止监听器错误：0.4 宿主改为 `archiveSession(sessionId, { stopActivity: false })` 归档后由插件单次显式 `workspace/session-stop`，监听器失败会中止删除并回滚归档；活跃会话被归档拒绝时先显式停止一次（失败中止）再重试。其它归档失败不再触发停止。0.3 旧宿主仍由 `archiveSession({ stopActivity: true })` 内部以旧载荷 `{ sessionId }` 停止一次，仅当归档集合可读且会话未归档时信任；归档集合不可读、已有归档 no-op 等场景保留显式停止兜底。能力探测新增 `workspace.session-stop-current`，`workspace.archive-stop` 要求 `archivedSessionIds` 可读。
