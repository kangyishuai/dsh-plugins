---
"@kangyishuai/dsh-session-rewind": patch
---

修复（数据可解释性）：回收站面板**静默跳过**「manifest 缺失/损坏」的条目。ADR 0002 要求未知条目
保留并告警——静默跳过会让「面板里少一条」和「已经清干净」无法区分，而目录还占着磁盘。
现在会 `console.warn` 一句（与 artifacts 口径一致），条目本身保持不动。
