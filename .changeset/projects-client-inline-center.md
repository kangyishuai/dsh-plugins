---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：`client.js` 再抽两个重复组合常量——`inlineCenter`（8 处居中 inline-flex）、
`chipButton`（7 处小号胶囊按钮）。文件 18,647 → 18,621 行，ARCH006 基线同步收紧；
四轮合计 18,765 → 18,621（−144 行）。`chipButton` 是 `styles.secondaryButton` 的快照，
成立前提是该对象为模块级常量（本文件如此）。
