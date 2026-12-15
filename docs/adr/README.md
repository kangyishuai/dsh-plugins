# 架构决策记录（ADR）

## 如何使用这些记录

ADR 记录决策形成时的背景和取舍。新决策从 [0000-template.md](0000-template.md) 建立，按编号递增。保留已接受的正文。若决定被取代，新写一条 ADR 并将旧条目标为「已被 ADR-xxxx 取代」。

- **合并与发版**。0014 的增补记录了机制演变。当前采用[贡献指南的分级与标签流程](../../CONTRIBUTING.md#自动合并automerge分级)，仅由 guard 开启自动合并。
- **已结束的讨论**。0025 的共享运行时包、0027 的工件审计落盘以及 0029 的合并授权已经定案。现行结论和重新评估条件见[架构任务池 §0](../architecture/tasks.md#0-产品与架构决策)。
- **路径配置**。0034 记录案卷的迁移决定。项目插件保留了显式 `dataRoot` 直接指定插件目录的行为。配置前请核对[各包路径规则](../architecture/cross-cutting.md#data-root数据根解析)。

## 决策索引

| 编号                                                      | 标题                                                                   | 状态   |
| --------------------------------------------------------- | ---------------------------------------------------------------------- | ------ |
| [0001](0001-plain-js-with-jsdoc.md)                       | 纯 JS + JSDoc，不引入构建步骤                                          | 已接受 |
| [0002](0002-destructive-operations.md)                    | 破坏性操作的统一处理方式                                               | 已接受 |
| [0003](0003-session-delete-product-shape.md)              | session-delete 的产品形态                                              | 已接受 |
| [0004](0004-session-delete-architecture.md)               | session-delete 的架构：三内核 + 两阶段提交 + 能力降级                  | 已接受 |
| [0005](0005-dsh-version-compatibility.md)                 | 插件与 DSH 版本的兼容与升级策略                                        | 已接受 |
| [0006](0006-session-rewind-architecture.md)               | session-rewind：只追加的回溯标记                                       | 已接受 |
| [0007](0007-session-rewind-file-restore.md)               | session-rewind：文件还原的写前快照与救援点                             | 已接受 |
| [0008](0008-session-rewind-non-destructive-recall.md)     | session-rewind：非破坏性召回（召回 vs 回溯分工）                       | 已接受 |
| [0009](0009-next-step-architecture.md)                    | next-step：一个包两个面，状态属于会话数据                              | 已接受 |
| [0010](0010-advisor-architecture.md)                      | advisor：模型自主时机的按需顾问，成本与原因必须可见                    | 已接受 |
| [0011](0011-advisor-currency.md)                          | advisor：人民币设置与 USD 内部账本口径                                 | 已接受 |
| [0012](0012-advisor-cache-pricing.md)                     | advisor：缓存读/写 token 的单价与两阶段成本                            | 已接受 |
| [0013](0013-next-step-gating-telemetry.md)                | next-step：三档判定、展示与生成解耦、本地事件与复盘                    | 已接受 |
| [0014](0014-automerge-tiers.md)                           | 自动合并分级：release / 文档 / 证据齐全的单插件改动                    | 已接受 |
| [0015](0015-plugin-index-source.md)                       | 自建插件索引源：发版后用 npm 数据包 + jsDelivr 发布                    | 已接受 |
| [0016](0016-btw-fork-subagent.md)                         | btw：建在 fork 子代理上，而不是直接调用 llm                            | 已接受 |
| [0017](0017-artifacts-update-mechanism.md)                | artifacts：摘要行 + 右栏面板 + 元数据封面                              | 已接受 |
| [0018](0018-projects-defer-liveshare-sharing.md)          | projects：项目共享推迟到宿主提供稳定 LiveShare 接口                    | 已接受 |
| [0019](0019-projects-authorization-model.md)              | projects：危险动作可配置，授权来源不可伪造                             | 已接受 |
| [0020](0020-projects-no-cloud-execution.md)               | projects：不做云端执行 / 多租户 / 多设备同步                           | 已接受 |
| [0021](0021-projects-auto-fix-boundary.md)                | projects：auto-fix 只改实现、不碰测试                                  | 已接受 |
| [0022](0022-btw-bounded-context-cost.md)                  | btw 超大会话的受限上下文模式，默认关闭                                 | 已接受 |
| [0023](0023-next-step-grounded-cards.md)                  | next-step：卡片必须落在对话上（落地不变量）                            | 已接受 |
| [0024](0024-casefile-evidence-closure-and-l3-boundary.md) | casefile：证据-义务闭包与 L3 无人值守的边界                            | 已接受 |
| [0025](0025-shared-code-boundary.md)                      | 插件包之间不共享运行时依赖：规范副本 + 逐字节机器锁                    | 已接受 |
| [0026](0026-oversize-file-ratchet-vs-decomposition.md)    | 超限文件棘轮（ARCH006）优先于「文件内拆分」                            | 已接受 |
| [0027](0027-audit-record-envelope.md)                     | 审计记录的最小信封：不改名迁移，新记录带同一组字段                     | 已接受 |
| [0028](0028-module-extraction-criteria.md)                | 拆壳的三条判据与两个坑（依赖方向 / 门面是否契约 / 状态与写入者一起搬） | 已接受 |
| [0029](0029-merge-verdict-kernel-vs-authorization.md)     | 抽合并判定内核、但不合并授权：重复与差别要分开处置                     | 已接受 |
| [0030](0030-client-half-chunk-split.md)                   | client 半拆分：用包内动态 chunk，但只搬「首帧之外」的东西              | 已接受 |
| [0031](0031-function-size-ratchet.md)                     | 函数级体积棘轮：文件拆小之后，函数也不能长成新的上帝函数               | 已接受 |
| [0032](0032-display-format-unification.md)                | 显示格式统一：字节数与 token 数只有一份规格，各包副本逐样本对齐        | 已接受 |
| [0033](0033-projects-assembly-layer-freeze.md)            | `projects` 详情页装配层冻结：量化「再拆是负收益」，给出复核条件        | 已接受 |
| [0034](0034-data-root-and-plugin-dir.md)                  | 案卷数据根迁移和 `pluginDataDir`，项目插件例外见上方配置说明           | 已接受 |
| [0035](0035-artifacts-local-first.md)                     | artifacts：本地优先，发布目标可插拔                                    | 已接受 |
