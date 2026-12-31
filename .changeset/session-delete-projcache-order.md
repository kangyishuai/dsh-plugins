---
"@kangyishuai/dsh-session-delete": patch
---

修复删除后投影缓存（`session_projcache`）被宿主重新写回的问题：先 detach 宿主内存，再删除投影缓存，避免 `session/disposed` 触发的写回在清理之后重新生成缓存条目。
