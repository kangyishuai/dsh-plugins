---
"@kangyishuai/dsh-session-delete": patch
---

修复（取证面可靠性）：审计日志 `audit.log` 现在**有上限并滚动**（2 MB → `audit.log.1`，旧 `.1` 覆盖），
读侧同时读历史与当前文件。此前只有单行 4 KB 上限、文件本身无界增长——每次删除操作一行，长期跑会把
数据根撑爆。与 advisor / next-step / session-rewind 的口径一致。
