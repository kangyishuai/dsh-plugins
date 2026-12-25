# 优化任务池

这里是架构治理待办的唯一入口。第 267 轮复核（2026-12-15）后，只有 [T16](#4-工具链与防回归) 持续进行，随相关功能改动处理。当前没有需要产品决策才能推进的治理任务。

新增任务先查是否已做过。优先去掉重复实现和无用代码，再考虑拆分。状态用「待开始」「进行中」「已完成」「阻塞」「已否决」或「部分完成」。阻塞时写清所需决定。完成后更新状态，把过程与验证结果写进 [progress.md](progress.md)。

## 0. 产品与架构决策

下表记录已经定案的事项。重新讨论时，请先核对相关 ADR 和触发条件。

| #    | 事项               | 当前结论与依据                                                                                                                                                                                                                                                        |
| ---- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B-1  | 共享运行时包       | 继续使用规范副本和 ARCH008。引入共享包的触发条件见 [ADR 0025](../adr/0025-shared-code-boundary.md)。                                                                                                                                                                  |
| B-2  | 数据根与插件目录   | [ADR 0034](../adr/0034-data-root-and-plugin-dir.md) 的迁移针对案卷。项目插件保留显式 `dataRoot` 直接指定插件目录的行为，详见[路径配置](cross-cutting.md#data-root数据根解析)。                                                                                        |
| B-1b | 项目界面与模型审批 | 用户点击「合并」或已有的文件夹免问记录可授权界面合并。免问偏好只在合并成功后保存。模型申请仍由审批执行器核对权限。两条路径共用 PR 判定，见 [ADR 0029](../adr/0029-merge-verdict-kernel-vs-authorization.md) 与 [pr-flow.js](../../packages/projects/lib/pr-flow.js)。 |
| B-3  | 拆分客户端         | 入口保留首帧逻辑。按 [ADR 0030](../adr/0030-client-half-chunk-split.md) 将可延迟的功能拆为包内动态模块。                                                                                                                                                              |
| B-4  | 分支与合并         | 使用短期分支，按 [CONTRIBUTING](../../CONTRIBUTING.md) 规定的范围、证据和风险分级合并。                                                                                                                                                                               |
| B-5  | 审计记录           | 采用 [ADR 0027](../adr/0027-audit-record-envelope.md) 的最小字段集。工件沿用 `ctx.logger`，额外落盘的取舍见 §5。                                                                                                                                                      |
| B-7  | 文件体积限制       | 保持 [ADR 0026](../adr/0026-oversize-file-ratchet-vs-decomposition.md) 的限制。项目装配层按 [ADR 0033](../adr/0033-projects-assembly-layer-freeze.md) 保留。                                                                                                          |
| B-8  | 字节和 token 显示  | 各包采用 [ADR 0032](../adr/0032-display-format-unification.md) 的统一规则，样例由 `format-canonical.test.js` 校验。                                                                                                                                                   |

### 0.1 历史查证

第 266 轮及以前的完整条目、备选方案和当时的行数见[历史任务表](https://github.com/kangyishuai/dsh-plugins/blob/316ebbed87603ebdd16f98e51196b5c0c511d59b/docs/architecture/tasks.md)。旧表中的 C6、C7、T43、T44、T45 曾分别用于不同任务。引用旧记录时请同时写明章节、主题或轮次。新任务从未使用的编号起排。

## 1. 跨包横切概念

[跨包规范](cross-cutting.md) 定义共享行为和逐字节副本。变更前查阅对应的规范块，修改后运行 `pnpm check:arch`。差异的保留理由见[复用范围](cross-cutting.md#复用范围与保留的差异)。

- C-3 保留各包回收站的记录格式和恢复语义。新增破坏性操作遵循 [ADR 0002](../adr/0002-destructive-operations.md)。
- C-4 的字段与存储决定见 B-5 和 [ADR 0027](../adr/0027-audit-record-envelope.md)。
- 数据根、插件目录、主目录和会话记录接口的读取均以对应规范或包内 `paths.js` 为准。

## 2. 复杂度棘轮

文件和函数的有效上限由[架构基线](../../scripts/architecture-baseline.json)及其中登记的增量决定。下表跟踪本轮和历次治理涉及的文件，行数由 [ratchet-table-freshness.test.js](../../scripts/test/ratchet-table-freshness.test.js) 与源码核对。状态表示拆分任务已完成，超限文件仍受 ARCH006 约束。

| #    | 文件                                            | 行数  | 当前约束         | 状态   |
| ---- | ----------------------------------------------- | ----- | ---------------- | ------ |
| R-1  | `packages/projects/lib/client.js`               | 5,402 | 按基线限制增长   | 已完成 |
| R-2  | `packages/projects/lib/service.js`              | 4,529 | 按基线限制增长   | 已完成 |
| R-3  | `packages/session-rewind/lib/client.js`         | 3,964 | 按基线限制增长   | 已完成 |
| R-4  | `packages/session-rewind/lib/files.js`          | 355   | 已降至通用上限内 | 已完成 |
| R-5  | `packages/advisor/lib/client.js`                | 2,464 | 按基线限制增长   | 已完成 |
| R-6  | `packages/session-delete/lib/client.js`         | 1,931 | 已降至通用上限内 | 已完成 |
| R-7  | `packages/next-step/lib/client.js`              | 1,247 | 已降至通用上限内 | 已完成 |
| R-8  | `packages/btw/lib/client.js`                    | 1,855 | 已降至通用上限内 | 已完成 |
| R-9  | `packages/casefile/lib/client.js`               | 1,246 | 已降至通用上限内 | 已完成 |
| R-10 | `scripts/smoke-projects.mjs`                    | 1,553 | 已降至通用上限内 | 已完成 |
| R-11 | `scripts/smoke-next-step.mjs`                   | 616   | 已降至通用上限内 | 已完成 |
| R-13 | `scripts/lib/smoke-projects-browser-script.mjs` | 4,997 | 按基线限制增长   | 已完成 |

R-10 的浏览器脚本已分离，R-13 单列该模板。R-12 的会话回滚测试已拆到多个文件，原始测量见轮次记录。禁止为满足行数限制压缩注释。修改超限模块前先读 [ADR 0026](../adr/0026-oversize-file-ratchet-vs-decomposition.md) 与 [ADR 0031](../adr/0031-function-size-ratchet.md)。

## 3. 包内模块边界

从[模块地图](README.md#21-各包的分层模块清单2026-12-01-校准)定位职责和入口。新增抽象须让调用方更简单，判断方法见 [ADR 0028](../adr/0028-module-extraction-criteria.md)。客户端动态模块按 [ADR 0030](../adr/0030-client-half-chunk-split.md) 先规划，再验证真实加载、首帧以及桌面回归。

## 4. 工具链与防回归

| #   | 工作与验收方式                                                                                                                                                                                                          | 状态               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| T16 | 修改项目插件的 `service-wiring-guards`、`autoresolve` 或 `coordinator-wiring` 测试时，优先用实际行为或已有契约代替逐处匹配源码的正则。必须检查源码时复用 `lib-source-region.js`。修改检查后要用真实违例做一次负向验证。 | 进行中（随改随换） |

- **T3 已完成**。[第 252 轮决定](progress.md#决策t3-收口)保留各冒烟脚本必要的安装和错误诊断差异。
- **T72、T73 已完成**。会话网页冒烟、跳过条件和 Nightly 结果按[验证规范](../plugin-conventions.md#61-桌面端自动化测试是硬性要求)判定。实测与负向验证见[第 266 轮](progress.md#第-266-轮2026-12-14会话冒烟和-nightly)。
- 检查脚本和规则的当前清单见[架构地图](README.md#3-机器可执行的架构规则)。新增检查前先确认现有规则是否已覆盖。

## 5. 已确认不做的

保留下列决定及其理由，需求或约束变化后再评估。

- **共享运行时包**会让可独立安装的插件承担跨版本依赖，当前使用规范副本。重新评估条件见 [ADR 0025](../adr/0025-shared-code-boundary.md#待确认)。
- **工件审计额外落盘**只有在需要跨宿主日志保留期取证时才有明确收益。当前 `ctx.logger` 满足要求。保留已存在的审计字段和回收站身份键，避免无收益的数据迁移。
- **项目装配层**的拆分边界由 [ADR 0033](../adr/0033-projects-assembly-layer-freeze.md) 给出。`sessionHandles` 保存宿主活句柄，在缺少可靠会话结束信号时不要按容量淘汰。
- **会话删除的 `operations.js`** 集中维护能力刷新和引用适配器的原地更新。拆开这一组操作会让调用方分别承担状态同步。
- **旁问的通知与流式状态、完整与受限上下文提示词**各有不同的用途和生命周期，分别维护。出现同名短函数时，先确认共享的是业务规则，再决定是否建立跨包规范。
