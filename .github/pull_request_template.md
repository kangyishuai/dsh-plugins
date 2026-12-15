## 改了什么

<!-- 一两句话。关联 issue：Closes #... -->

## 自查清单

- [ ] PR 标题符合 Conventional Commits（squash 后就是 main 上的提交信息）
- [ ] 分支名是 `<type>/<plugin>-<主题>`
- [ ] 只改了一个插件的目录（共享文件 `docs/`、根配置等单独提交）
- [ ] `pnpm verify` 本地通过
- [ ] 需要发版的改动已经加了 changeset（`pnpm changeset`）
- [ ] 合并分级已核对（[CONTRIBUTING §自动合并分级](https://github.com/kangyishuai/dsh-plugins/blob/main/CONTRIBUTING.md#自动合并automerge分级)）：满足 A/B 档才加 `automerge` 标签（加了之后由 guard 校验并武装，**不要**手动 `gh pr merge --auto`），C 档（`.github/`、`scripts/`、根依赖、`types/`、`docs/adr/`、`NOTICE`、`feat`、跨包）不加
- [ ] 涉及插件代码时，已按[本地试装](https://github.com/kangyishuai/dsh-plugins/blob/main/CONTRIBUTING.md#本地试装插件)重新打包、安装并重启桌面版，确认实际界面与回归结果
- [ ] 破坏性操作有确认框，写明了影响面（数量、大小、是否 live、能否恢复）
- [ ] README 的「副作用与风险」「兼容性」两节已更新
- [ ] 借用了第三方代码的话，已经确认许可证并在 NOTICE 里注明出处

## 在哪个 DSH 版本上验证

<!-- 例如：桌面版 0.2.1-rc.5，macOS -->
