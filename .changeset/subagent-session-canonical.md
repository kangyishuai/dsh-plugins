---
"@kangyishuai/dsh-next-step": patch
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（无行为变化）：`isSubagentSession` 升级为**跨包规范副本**（第 7 个概念 `subagent-session`）——
两个包判断「是不是子代理会话」用的是同一组宿主事实（`header.origin === "subagent"` 或
`header.delegationDepth > 0`），以前是两份自由副本，现在由 ARCH008 逐字节锁住，漂移立刻红灯。
