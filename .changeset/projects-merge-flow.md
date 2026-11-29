---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：合并 PR 的判定内核抽成 `lib/merge-flow.js`——PR 字段清单、项目合并策略默认值、
读 PR / 读允许合并方式、`mergeable` 未算好时的有界重试，现在由**两条入口共用**
（UI 合并按钮 `pr-flow.js` 与审批执行 `execute.js` 的 merge 分支）。

**授权语义未动**：审批路径的 `folderGate` / `checkExecutable` 仍各自拥有（「UI 点合并是否等同授权」
是待定产品决策，见 `docs/architecture/tasks.md §0.1` 的 B-1b/P1）。
