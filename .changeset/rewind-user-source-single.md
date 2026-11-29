---
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（无行为变化）：「是不是真人用户消息」的判定收敛为 `plan.js` 的**唯一实现**
`isHumanUserMessageEvent`（`countVisibleMessages` 与候选消息列表改为复用它）。
`file-tracking.js` 保留一份等价副本（它的文件头规定刻意不 import 任何东西以便单测），
由 `test/user-source-single-source.test.js` 保证两边逐形状一致。
