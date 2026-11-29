---
"@kangyishuai/dsh-projects": patch
---

内部结构整理（无行为变化）：**Preset 应用**从 `service.js`（5248 → 5083 行）抽成
`lib/preset-application.js` —— 把权限/工具/模型预设作用到会话句柄，含「句柄拿不到时退回会话级参数」
的降级路径与「读不到 override ≠ 没有 override」的回读纪律。三个方法变成转调，本地 `hostOverride`
副本删除。
