---
"@kangyishuai/dsh-advisor": patch
"@kangyishuai/dsh-artifacts": patch
---

内部整理（无行为变化）：收窄没有调用方的导出（advisor 7 个、artifacts 2 个），并新增
`scripts/test/export-surface.test.js` 守住「`lib/` 的导出必须真的有人用」。
`export` 会掩盖死代码（TS 的 `noUnusedLocals` 对导出符号不生效）——本轮收尾后全仓此类导出为 0。
