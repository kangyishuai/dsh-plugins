---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：`client.js` 里四处逐字重复的属性组合抽成常量——`menuItemProps`（13 处）、
`rowGap6`（11 处）、`rowGap8`（9 处）、`inlineRowGap4`（8 处），共 41 处改用展开。文件 18,721 → 18,647 行，
ARCH006 基线同步收紧；三轮合计 18,765 → 18,647（−118 行）。
`menuItemProps` 必须声明在 `menuItemStyle` 之后（var 提升会让 `style` 静默变 undefined）。
