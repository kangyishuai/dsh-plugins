# 文档索引

> English readers can start with the [root README](../README.md) and the plugin READMEs. The design and testing notes below are in Chinese.

| 文档                                                  | 内容                                                                                                                            | 什么时候读                         |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| [plugin-conventions.md](plugin-conventions.md)        | 插件包结构、命名、版本与兼容性、测试要求、**界面（UI）约定**                                                                    | 写新插件之前                       |
| [architecture/](architecture/README.md)               | 组成地图、模块边界、**机器可执行的架构规则**、任务池与轮次记录                                                                  | 改多个包、拆模块、做重构之前       |
| [runtime/](runtime/)                                  | 按版本记录宿主服务、界面接口和兼容性实测。当前目标在 [AGENTS.md](../AGENTS.md#仓库性质)                                         | 调用宿主 API 或 DSH 升级时         |
| [adr/](adr/README.md)                                 | 架构决策记录：为什么这么设计                                                                                                    | 想改设计、或者好奇「为什么不……」时 |
| [testing/](testing/)                                  | 各插件与索引源的测试清单。Nightly 的必跑项、跳过条件和本地门禁见[测试规范](plugin-conventions.md#61-桌面端自动化测试是硬性要求) | 发版前、DSH 升级后                 |
| [projects 远程使用](deployment/projects-l1-remote.md) | 连接远程 DSH 实例并验证项目插件                                                                                                 | 远程使用 projects 时               |

DSH 运行时前瞻记录：[0.4.1-alpha.1 只读兼容审计](runtime/compat-0.4.1-alpha.1.md)（不改变当前目标）。

仓库级的约定在根目录：[CONTRIBUTING.md](../CONTRIBUTING.md)（给人看）、[AGENTS.md](../AGENTS.md)（给 AI agent 看）、[SECURITY.md](../SECURITY.md)。
