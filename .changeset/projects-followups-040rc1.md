---
"@kangyishuai/dsh-projects": patch
---

- 修复弹层在 interaction chunk 晚到时缺少初始焦点与 document 级 Esc/Tab 监听的问题；关闭或卸载时归还焦点，chunk 就绪/selector 变化导致 effect 重跑时不再覆盖打开前的焦点目标。
- 多目录 Library 在某目录缺少直接候选时，按需复用 cwd 落在或覆盖该目录的现有会话作为额外候选（`sessionController.list`，有界超时与条数）；候选仍逐次经 `workspaceFiles.scopeOf` 授权，不创建会话、不绕过宿主权限。partial 提示现在会列出未覆盖的目录，便于用户到对应目录开会话。
