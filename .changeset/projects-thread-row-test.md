---
"@kangyishuai/dsh-projects": patch
---

内部整理（无产品代码改动）：给搬进 chunk 的线程行渲染补**结构级回归网**
`test/thread-row.test.js`（4 条用例）——直接驱动 `lib/client.thread-row.js` 的 `threadRowView(row, focused, ctx)`：

- 锚点与状态映射（`data-projects-thread-row` / `-state`，覆盖 working/failed/waiting-user/idle/resolved）
- 文案全部走 `t()` 键名（渲染结果里不允许出现硬编码中文）
- 结构快照：元素类型 + 全部 `data-projects-*` 锚点集合（抗重构，不比对样式）

现在是**产品代码零改动**的一批，只是把「靠真机点一遍」变成可自动回归的测试。
