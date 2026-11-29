---
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（无行为变化，除非历史上有遗漏）：审计记录的 `action` 字段成为**显式必填**——
写入点守卫（扫描所有 `appendAudit({…})` 调用逐块断言含 `action`，负向验证过），
以及 `appendAudit` 内的兜底归一化（缺 `action` 时写 `unknown` 而不抛错，审计失败不该让业务失败）。
