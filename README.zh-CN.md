<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.svg">
    <img src=".github/assets/banner-light.svg" alt="DSH Plugins：为 DeepSeek Harness 打造、测试充分的插件" width="640">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/kangyishuai/dsh-plugins/actions/workflows/ci.yml"><img src="https://github.com/kangyishuai/dsh-plugins/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/search?q=%40kangyishuai%2Fdsh-"><img src="https://img.shields.io/badge/npm-%40kangyishuai-cb3837?logo=npm" alt="npm scope"></a>
  <a href="docs/runtime/0.3.0-rc.3.md"><img src="https://img.shields.io/badge/verified%20on%20DSH-0.3.0--rc.3-4b6bfb" alt="Verified on DSH 0.3.0-rc.3"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
</p>

<p align="center">为 <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness (DSH)</a> 打造的插件。每个插件都是独立的 npm 包，发布前都在真实的 DSH 宿主上做过端到端验证。<br><a href="README.md">English</a> · <b>中文</b></p>

## 插件

| 插件                                                                                                                             | 做什么                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 版本                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| [**session-delete**](packages/session-delete/README.zh-CN.md)<br><sub>[截图](packages/session-delete/README.zh-CN.md#截图)</sub> | 真正删除会话，而不只是归档。删掉的会话先进可恢复的回收站；确认框只给一行影响面（体积 · 子会话 · 是否在跑），回车即执行。支持 `⌘⌥⌫` 删除当前会话、工作区一键清空整组会话、回收站分批彻底删除。每次操作都写进审计日志，删完还会给一份残留回执。                                                                                                                                                                                                                                                                                                                       | [![npm](https://img.shields.io/npm/v/@kangyishuai/dsh-session-delete?label=)](https://www.npmjs.com/package/@kangyishuai/dsh-session-delete) |
| [**session-rewind**](packages/session-rewind/README.zh-CN.md)                                                                    | 就地回溯对话：`Esc` `Esc` 或用户消息旁的 ↶ 按钮，可选「仅回退对话」或「对话+文件」。目标及其后的内容从模型上下文和对话里撤回；改过的文件用写前快照+救援点+回收站还原；消息文本/图片回到输入框。回溯面板可见已撤回消息、审计记录、救援点与诊断。日志只追加；输入框里裸 `↑` / `↓` 可召回已发送的提示词，且不回溯任何东西。                                                                                                                                                                                                                                            | [![npm](https://img.shields.io/npm/v/@kangyishuai/dsh-session-rewind?label=)](https://www.npmjs.com/package/@kangyishuai/dsh-session-rewind) |
| [**next-step**](packages/next-step/README.zh-CN.md)                                                                              | 需要继续时在回答下方给一张决策卡：现状摘要（写可核查的事实）、需要你拍板的问题、**1–2 条具体到对象的下一步建议**（下一步很明确时只给一条），点哪句就把哪句原样作为用户消息发出。**出卡频率是用户选的档位**（严格 / 平衡 / 积极）；被拦下的卡一键揭示已算好的候选、不额外调模型。本机记一份复盘日志（不含消息原文）+ Wilson 区间报告，让阈值与措辞按证据调。可选（默认关）在空输入框里给一条灰色幽灵提示，`Tab` / `→` 接受。                                                                                                                                         | [![npm](https://img.shields.io/npm/v/@kangyishuai/dsh-next-step?label=)](https://www.npmjs.com/package/@kangyishuai/dsh-next-step)           |
| [**advisor**](packages/advisor/README.zh-CN.md)                                                                                  | 按需的第二意见：由主模型自己决定何时徵询一个单独配置的顾问模型；顾问读整段对话（含工具调用与结果），返回结构化建议。顾问只给建议，不批准、不执行任何动作。默认关闭；shadow 模式、四级预算与 token 账本让这笔额外调用看得见。                                                                                                                                                                                                                                                                                                                                        | [![npm](https://img.shields.io/npm/v/@kangyishuai/dsh-advisor?label=)](https://www.npmjs.com/package/@kangyishuai/dsh-advisor)               |
| [**btw**](packages/btw/README.zh-CN.md)                                                                                          | 主任务运行时也能提出旁问。答案由独立的子代理生成，默认禁止调用工具，不进入主对话历史。fork 复用主会话提示前缀（实测 57%–94% 走缓存，且无写缓存费用），答案按会话落盘可重开。DSH 原生右侧栏 tab 会流式显示答案并完整渲染 Markdown（主对话变窄但不被遮挡）；支持线程追问、一键转正（保留 Markdown 源码、只插草稿、绝不自动发送）与诚实的范围徽章。                                                                                                                                                                                                                    | [![npm](https://img.shields.io/npm/v/@kangyishuai/dsh-btw?label=)](https://www.npmjs.com/package/@kangyishuai/dsh-btw)                       |
| [**artifacts**](packages/artifacts/README.zh-CN.md)                                                                              | 给会话加本地工件页：一个 `artifact` 工具发布自包含 HTML，时间线只留一行摘要，最新版本在右栏沙箱面板里原地刷新。版本以文件存在 DSH 数据根下，不上传任何地方。                                                                                                                                                                                                                                                                                                                                                                                                        | [![npm](https://img.shields.io/npm/v/@kangyishuai/dsh-artifacts?label=)](https://www.npmjs.com/package/@kangyishuai/dsh-artifacts)           |
| [**projects**](packages/projects/README.zh-CN.md)                                                                                | 把会话、工作区、记忆和任务放在同一个项目里。可为线程创建独立 Git 工作树。按需启用定时任务、协调器和 GitHub 操作。合并按钮会授权当次操作，具体权限见插件说明。                                                                                                                                                                                                                                                                                                                                                                                                       | [![npm](https://img.shields.io/npm/v/@kangyishuai/dsh-projects?label=)](https://www.npmjs.com/package/@kangyishuai/dsh-projects)             |
| [**casefile**](packages/casefile/README.zh-CN.md)<br><sub>[界面](packages/casefile/README.zh-CN.md#工作台)</sub>                 | REA 之上的循证逆向工作台：观察落成可引用的证据、引用它的结论、以及「必须挂新鲜 PASS 检查且与实现 digest 一致」才能关闭的义务。真跑五类检查（构建 / CLI / 网页截图相似度 / 进程副作用 / 项目自测 JSON），实现一变就把已关闭的义务自动重开；覆盖率、未知项、检查新鲜度没有全部对齐就不许关闭项目。导出脱敏规格包、验收报告（Markdown 或可离线归档的单文件 HTML）与确定性的机器可读 bundle；支持**仅限 `scope=selected`** 的 L3 无人值守（按义务种类解锁 + 预算上限），并能按稳定契约摄入外部 agent 的报告（只记录、不背书）。不做 MCP 桥、不带分析引擎、无 DRM 绕过。 | [![npm](https://img.shields.io/npm/v/@kangyishuai/dsh-casefile?label=)](https://www.npmjs.com/package/@kangyishuai/dsh-casefile)             |

**让模型调用插件工具时，请选择标准模式。** 从 [DSH 0.3.0-rc.3](docs/runtime/0.3.0-rc.3.md) 起，内置聊天模式只允许网页搜索和读取链接。顾问、工件、案卷、会话删除和回滚候选工具在该模式下不可用。聊天模式下仍可使用下一步建议卡、`/btw` 和已配置的 `/advisor ask`。

## 安装

**从发现页安装（推荐）。** 打开 DSH 的 **插件 → 发现 → 添加索引源**，填入：

```
https://cdn.jsdelivr.net/npm/@kangyishuai/dsh-plugin-index/index.json
```

本仓库的插件就会带着自己的图标、简介、分类和版本列表出现在发现页里，点一下即可安装。索引（含每个插件的图标）在每次发版后从 npm 重建，列出来的版本一定真实存在。

**或者用命令行：**

```bash
dsh plugin --profile desktop add @kangyishuai/dsh-session-delete
dsh plugin --profile desktop add @kangyishuai/dsh-session-rewind
```

装完重启 DSH 桌面版。用法、副作用和兼容性见各插件的 README。

## 这些插件怎么做

- **删除与恢复。** 会话删除默认移入回收站。清空回收站会永久移除数据。会话回滚支持恢复工作区文件，遇到外部改动冲突时会阻止覆盖。请先核对确认框中的影响范围。
- **数据与授权。** 插件在本地保存数据。项目插件可操作 Git 工作树，授权后还能推送分支、创建或合并 PR。案卷的检查器可运行本地命令。使用前请阅读对应插件的副作用说明。
- **模型费用。** 下一步建议默认开启，通过条件检查后才请求模型，必要时会重试。顾问默认关闭。旁问、项目中的定时任务和子会话等也可能消耗模型额度。
- **兼容性。** 插件直接使用 JavaScript，无需构建。我们在隔离环境中验证网页和桌面功能。各包的兼容表和[运行时记录](docs/runtime/)列出测试版本与覆盖范围。

> **声明：** 这是个人维护的社区项目，与 DeepSeek 没有关联，也未获其认可。插件还比较新，重要数据请自行备份。

## 参与贡献

欢迎提 issue 和 PR。建议先读 [CONTRIBUTING.md](CONTRIBUTING.md)，里面有环境准备、常用命令、提交规范和发版流程。设计文档见 [docs/](docs/README.md)。

## 安全

请私下报告漏洞，见 [SECURITY.md](SECURITY.md)。

## License

[MIT](LICENSE)
