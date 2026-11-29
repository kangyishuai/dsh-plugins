---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：`client.js` 里 8 处「四行齐整」的线程操作终态对象字面量收敛成
`setThreadOk` / `setThreadFail` 两个 helper。文件 18,606 → 18,580 行，ARCH006 基线同步收紧；
六轮合计 18,765 → 18,580（−185 行）。
