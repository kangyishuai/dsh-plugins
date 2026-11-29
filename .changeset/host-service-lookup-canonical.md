---
"@kangyishuai/dsh-advisor": patch
"@kangyishuai/dsh-next-step": patch
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（无行为变化）：三处「从宿主上下文取服务」的实现升级为跨包规范副本
`host-service-lookup`（`cross-cutting.md` 规格 + 逐字节块，ARCH008 机器锁）。
它是「两条路都试、任何异常都退化成 undefined」这条规则的唯一权威——不是随手写的容错。
