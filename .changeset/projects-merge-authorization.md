---
"@kangyishuai/dsh-projects": minor
---

**行为变更**：合并 PR 的授权模型改为「点击即授权」（B-1b 定案）。

- **UI 合并按钮不再被项目级 `danger.autoMerge` 开关挡住**：用户点「合并」并二次确认，就是这一次的授权；
  `danger.autoMerge` 仍然守**模型发起**的合并（那条走审批队列，需过 `folderGate` / `checkExecutable`）。
- **新增「本文件夹内的合并不再询问」**：二次确认状态下多一个「以后不再询问」按钮；合并**成功后**
  才把当前仓库写进 `policy.merge.quietFolders`，之后该仓库合并点一次即执行。可用
  `setMergeQuiet`… 见下文：清除入口为删除该仓库的 policy 记录。
- 审计新增 `pr/merge-quiet-folder`；`pr/merged` / `pr/merge-refused` 记录增加
  `authorizedByClick` / `quietFolder` 两个字段，便于回答「这次是谁授权的」。
- `canMergePr` 的拒绝原因由 `need-confirm` / `danger-off` 合并为 `need-authorization`。
