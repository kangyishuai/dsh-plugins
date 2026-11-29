---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：`client.js` 里逐字相同的三行纵向 flex 栈（`display:flex` / `flexDirection:column` /
`gap:6px`）出现 15 次，抽成 `stackColumn6` 一份，15 处改用展开（各自后续属性保留）。
文件 18,747 → 18,721 行，ARCH006 基线同步收紧。与上一轮合计 18,765 → 18,721（−44 行）。
