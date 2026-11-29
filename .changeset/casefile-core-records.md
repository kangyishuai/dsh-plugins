---
"@kangyishuai/dsh-casefile": patch
---

内部整理（无行为变化）：项目内 JSONL 记录（证据/结论/功能/未知项/义务/检查/构建/验证/归属）从
`core/store.js` 拆进 `core/records.js`，文件表 `RECORD_FILES` 成为唯一权威，并保留「同一 id 后者胜、
文件仍 append-only」的折叠读取。`store.js` 448 → 417 行；C4 六个模块合计把 store 从 902 行降到 417 行。
