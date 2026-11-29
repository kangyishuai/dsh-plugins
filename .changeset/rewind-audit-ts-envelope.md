---
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（纯增量）：审计记录在写入路径上自动补 `ts`（ISO 8601），与 `session-delete` 的口径一致。
历史字段 `time`（毫秒）保留、读侧两者都认——ADR 0027 的「最小信封」只约束**新**记录，
不做字段改名迁移（审计是取证面，迁移出错就是销毁证据）。
