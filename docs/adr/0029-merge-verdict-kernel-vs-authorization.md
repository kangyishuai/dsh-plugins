# 0029. 抽「合并判定内核」，但**不合并授权**：两条入口的重复与差别要分开处置

- 状态：已接受
- 日期：2026-11-30
- 相关：[ADR 0002](0002-destructive-operations.md)、任务池 P1 / B-1b、`packages/projects/lib/merge-flow.js`

## 背景

`projects` 的「合并 PR」有两条入口：

| 入口                                | 触发者                   | 前置授权                                                    |
| ----------------------------------- | ------------------------ | ----------------------------------------------------------- |
| UI 按钮 `pr-flow.js` 的 `mergePr`   | 用户在时间线上点「合并」 | 无（不过 `folderGate` / `checkExecutable`）                 |
| 审批执行 `execute.js` 的 merge 分支 | 模型申请、用户批准后执行 | `folderGate` + `checkExecutable` + `consumeOnceFolderGrant` |

两边**各写一遍**同一套判定：`pr view --json <8 个字段>`、`gh api repos/{repo}` +
`allowedMergeMethodsFromRepo`、`assessMergePr(策略阈值)`、以及「mergeable 还在算时 5×2s 有界重试」。

这套重复已经造成过一次真实缺陷：审批路径**曾只查** `checkMergeReadiness`，模型在 `args.impact`
里不填改动量时，`maxDiffFiles`/`maxDiffLines` 阈值就被完全跳过——也就是说「同一件事，点按钮比走审批更严」。

## 决策

**把「判定」抽成一个内核（`lib/merge-flow.js`），把「授权」留在各自入口。**

内核算了这四件事：`MERGE_VIEW_FIELDS`（PR 字段清单）、`mergePolicyOf`（策略默认值 1/20/600）、
`readMergeView` / `readAllowedMergeMethods`（读）、`assessMerge`（判）、`settleMergeable`（有界重试）。

授权不动，理由是它**不是同一语义**：

- UI 按钮的授权就是「用户点了这个按钮」本身（一次点击 = 一次合并）；
- 审批路径的授权是「用户批准了这个**请求**」，而请求里可能包含参数（PR 号、目标分支），
  因此要过 `folderGate` 与 `checkExecutable` 才能执行。

把两者合成一个「统一合并流程」会**把授权语义藏进参数里**（例如 `assumeAuthorized: true`），
将来读者无法从调用点看出「这条路径到底有没有授权」。ADR 0002 要求破坏性操作的授权**在代码里可见**，
所以这条线不能为了「形式统一」而合并。

## 守卫

- 源码级：`service-wiring-guards.test.js` 断言两条入口都从 `merge-flow.js` 取内核，
  且**PR 字段清单在两条路径里各出现 0 次**、在 `merge-flow.js` 里恰好 1 次（各写一份会红）；
- 行为级：`merge-flow.test.js` 锁策略回落、字段清单、未知合并方式、重试语义；
- 顺序级：`mergePr` 仍必须先以「非草稿副本」把所有门禁判一遍，之后才允许 `pr ready`
  （草稿转正是对外可见的副作用，不能先转正再发现不过）。

## 后果

- **正面**：改判定只动一处；两条入口不可能再看到不同的字段集或不同的默认阈值。
- **负面**：`merge-flow.js` 带 134 行（含 JSDoc 与注入说明），本身比它替代的重复代码「更多字」；
  这是有意的——重复代码是两处 30 行，内核是一处 134 行，但只有一处需要维护。
- **未解决**：B-1b（UI 点击是否等同「这一次」授权）仍是产品决策，见 `docs/architecture/tasks.md §0.1`；
  该决策落定后只影响 `execute.js` 的授权前置，不动内核。
