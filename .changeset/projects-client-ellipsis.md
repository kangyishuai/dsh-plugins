---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：`client.js` 里逐字相同的四行样式组合（`minWidth: 0` + overflow/textOverflow/
whiteSpace）出现 9 次，抽成 `oneLineEllipsis` 一份，9 处改用展开。文件 18,765 → 18,747 行，
ARCH006 基线同步收紧。**只替换完全一致的 9 处**：另有 6 处少 `whiteSpace`、7 处少 `minWidth`，
替它们会改掉样式语义。
