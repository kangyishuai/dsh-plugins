---
"@kangyishuai/dsh-advisor": patch
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：**本地日键**升级为跨包规范副本 —— `advisor/lib/day.js` 的 `dayKey` 与
`projects/lib/store.js` 的 `localDateKey` 合并为同一份实现（统一命名 `localDateKey`），
规格写进 `docs/architecture/cross-cutting.md`，由 ARCH008 逐字节锁定（新增「发现式」检查，
带同名标记的副本自动受锁）。数据格式里的 `dayKey` 字段名保持不变（那是存储契约）。
