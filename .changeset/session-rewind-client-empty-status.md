---
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（无行为变化）：`client.js` 里 13 处逐字相同的「异步数据空状态」三行
（`loading:false` / `errorKey:null` / `errorParams:null`）抽成 `EMPTY_ASYNC_STATUS`，
各点再补自己的字段。文件 6,417 → 6,394 行，ARCH006 基线同步收紧。
