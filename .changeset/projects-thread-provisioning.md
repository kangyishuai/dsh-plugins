---
"@kangyishuai/dsh-projects": patch
---

内部结构整理（无行为变化）：**线程 / 协调者创建**从 `service.js`（5494 → 5248 行）抽成
`lib/thread-provisioning.js` —— 建会话 + 隔离 worktree + 应用 preset + F42 默认模型 + prompt 失败留痕，
以及协调者会话的创建与工具挂载。失败语义与回滚顺序集中在一处；五条源码守卫跟着搬家。
