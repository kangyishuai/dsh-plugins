---
"@kangyishuai/dsh-session-delete": patch
---

内部结构整理（无行为变化）：体检功能从 `operations.js`（1531 → 1288 行）抽成 `lib/health.js`
（只注入 dataRoot / refreshHost / note，可对着假能力探测单测）；`messageOf` / `failure`
收敛到 `lib/errors.js`（此前 `operations.js` 与 `recovery.js` 各有一份）。
新增 3 条不经过宿主 ctx 的 health 模块用例。
