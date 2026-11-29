---
"@kangyishuai/dsh-advisor": patch
"@kangyishuai/dsh-btw": patch
"@kangyishuai/dsh-next-step": patch
"@kangyishuai/dsh-projects": patch
"@kangyishuai/dsh-session-delete": patch
"@kangyishuai/dsh-casefile": patch
---

删除已无调用方的旧实现与死线缆面（纯删除，无行为变化）：

- advisor：删掉 4 个零调用的 Remote 端点（state / settings / routes / report）。客户端用的
  9 个方法保持不变，删完后声明与调用严格 1:1。
- next-step：删掉被 `generation-budget.recoveryFor` 取代的 `prompt.recoveryPlan`（两套恢复词表合一）。
- projects：删掉 worktree V1 删分支判据（@deprecated、生产零调用，`git branch --merged` 两向误判）；
  `shouldDeleteBranchV2` 更名为 `shouldDeleteBranch`。测试专用参照实现移出 `lib/`。
- btw / session-delete / casefile：删掉零调用导出（`parseInline`、`NOTICE_STATES`、
  `describeTrashRoot`、`DEFAULT_SETTINGS` re-export），两个仅文件内使用的函数收回 export。
