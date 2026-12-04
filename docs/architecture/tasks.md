# 优化任务池

> 这个文件是**唯一的**待办来源：每轮从这里取任务，做完把状态改掉并写进 [progress.md](progress.md)。
> 状态：`已完成` / `进行中` / `待开始` / `阻塞`（阻塞必须写清楚等什么）。
>
> 排序原则：先做「同一概念多份实现」（Single Source of Truth）和「删代码」类，再做拆模块；
> 需要产品决策的一律先挂「阻塞」，不挡其它任务。
>
> **最后复核：第 46 轮（2026-11-29）** —— 逐条对照代码现状：已完成项标注了证据文件与行数，
> 被后续轮次覆盖的条目合并（例如 R-2 由 P3 落地、C3 并入 C2），剩余项的「剩余」部分一律具体到文件。

## 0. 被阻塞：需要产品 / 重大架构决策

| #    | 事项                                                                                                                                                                                                                                                                                                                                                                                             | 阻塞原因                                                                                                                                                                                                | 相关                                                                                                                                                                                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B-1  | 是否引入共享运行时包（`@kangyishuai/dsh-plugin-kit`）                                                                                                                                                                                                                                                                                                                                            | 影响发布面与兼容矩阵，见 [ADR 0025](../adr/0025-shared-code-boundary.md)。触发条件已写明                                                                                                                | 已定案：**不做**（理由见 §5）                                                                                                                                                                                                                                                                            |
| B-2  | 统一 `config.dataRoot` 的语义（现在是「数据根」和「插件目录」两种）                                                                                                                                                                                                                                                                                                                              | 已完成（[ADR 0034](../adr/0034-data-root-and-plugin-dir.md)，兼容窗口缩短为**立即移除**）：casefile 已实现 `dataRoot`=数据根 + `pluginDataDir` 覆盖，不保留旧语义/不做旧布局检测；其它 7 包语义本就一致 | [ADR 0034](../adr/0034-data-root-and-plugin-dir.md)、cross-cutting.md                                                                                                                                                                                                                                    |
| B-1b | projects：UI 点击「合并」按钮是否等同「这一次」的授权（现按文件夹授权闸门判断）                                                                                                                                                                                                                                                                                                                  | 安全语义，两条路径现状不一致（见 P1），需产品确认                                                                                                                                                       | 已完成（2026-11-30：点击即授权 + 「以后不再询问」按钮；`canMergePr` 三种授权来源；quiet 标记只在合并成功后写入 `policy.merge.quietFolders`；审计加 `pr/merge-quiet-folder`）                                                                                                                             |
| B-3  | 每个 `client.js` 单文件 2k–19k 行，拆分需要先定 UI 组件边界                                                                                                                                                                                                                                                                                                                                      | client 半无构建、无模块系统（classic script），拆成多文件要宿主支持或用 `__ModuleLoader__` 多次注册；需先验证宿主行为                                                                                   | 已定案（[ADR 0030](../adr/0030-client-half-chunk-split.md)）：真机验证通过并跨 6 个插件落地（projects / btw / advisor / session-rewind / casefile / session-delete，第 235 轮又新增 artifacts 的 `client.library.js`）。剩余只有 `projects/client.js` 的装配层（拆它是负收益，见 ADR 0030 四条成本结论） |
| B-4  | 治理重构的分支 / 合并节奏：现在全部提交在一条长期分支上                                                                                                                                                                                                                                                                                                                                          | 未推送、未开 PR；长期分支会积累合并风险，每轮开 PR 又有评审成本                                                                                                                                         | 已完成（PR #413 早已合并；此后「每轮开分支 + PR + CI 绿后按分级合并」已是常规流程，第 235 轮 10 个 PR 均按此走完）                                                                                                                                                                                       |
| B-5  | 审计落盘 vs logger：**已拆成两半并定其一** —— [ADR 0027](../adr/0027-audit-record-envelope.md) 定「最小信封」（action + 时间戳 + 可选 sessionId），不做字段改名迁移；session-rewind 写入路径补 `ts`，`audit-envelope-covered.test.js` 守两包真实写入。**仍需拍板**：`artifacts` 要不要也落盘（当前只进 `ctx.logger`，ADR 0002 允许）                                                             | 部分定案                                                                                                                                                                                                | 已定案：**不做额外落盘**（logger 已满足 ADR 0002 §4；理由见 §5）                                                                                                                                                                                                                                         |
| B-7  | **ARCH006 棘轮与「文件内拆分」冲突**：已由 [ADR 0026](../adr/0026-oversize-file-ratchet-vs-decomposition.md) 定案 ——**规则不变、不执行会让文件变大的拆分**；`projects/client.js` 的复杂度治理冻结在当前状态，直到满足其一：① 找到等价的真实删除（第 91 轮扫过：0 重复函数体 / 0 重复样式键 / 0 未用 i18n 键）；② 显式拍板允许「真实拆分」做一次性基线调整。量化快照：`pnpm report:client-halves` | —（已完成：真实拆分走 ADR 0030 chunk，装配层冻结依据见 ADR 0033）                                                                                                                                       | 已完成（第 235 轮：按 ADR 0030 拆出两片 chunk —— `client.artifact-view.js` 508 行 + `client.b3-views.js` 570 行，`client.js` 6,591 → 5,774；web 273/桌面 24/gate:all 8/8 全绿。`ProjectDetail` 本体是装配层，量化依据见 [ADR 0033](../adr/0033-projects-assembly-layer-freeze.md)）                      |
| B-8  | 显示格式跨包统一：`formatTokens`（advisor 简化版 vs btw 分档版）、`formatBytes`（projects 4 档 vs session-delete 5 档）——同一语义两套实现，但**精度/档位是各自 UI 的既定观感**，统一会改用户可见文案                                                                                                                                                                                             | —（已完成：统一到 ADR 0032，用户可见文案变化已在各包 CHANGELOG 记录）                                                                                                                                   | 已完成（第 235 轮：统一到 ADR 0032 规格；8 份副本由 `format-canonical.test.js` 逐样本锁死）                                                                                                                                                                                                              |

### 0.1 逐条：现状证据 / 选项 / 建议

> 这一节写给**做决定的人**：每条都给出「现在的证据」「可选方案及代价」「我的建议」。
> 数字与文件位置取自各轮实测，可直接复核。

**B-1 共享运行时包（`@kangyishuai/dsh-plugin-kit`）**

- 现状：跨包重复已用「规范副本 + 逐字节机器锁」解决，现有 **7 个**概念
  （`data-root` / `atomic-write` / `local-date-key` / `locale-flatten` / `message-text` / `host-service-lookup` / `subagent-session`），
  共 30 处副本、全部由 ARCH008 锁定；测试侧共享则走 `scripts/lib/`（不进发布包）。
- 选项 A：维持现状。代价 = 新增概念时要「改文档 + 同步 N 份副本」（有机器兜底，漏了会红）。
- 选项 B：引入共享包。代价 = 8 个包的**发布依赖**变成矩阵问题（宿主注入 vs npm 依赖）、
  版本对齐成本、以及 ADR 0001「无构建」的边界。
- **建议 A**：副本数量（6）远小于收益阈值，且 ARCH008 已把「漂移」变成红灯。
- **2026-12-03 收口**：改为统一（[ADR 0032](../adr/0032-display-format-unification.md)）。理由：用户会同时看到
  「2 MiB」与「2.0 MB」，而「未知 vs 零」的差异在真实 UI 里没有产品意义；副本仍内联，但行为由
  `scripts/test/format-canonical.test.js` 逐样本锁死。

**B-8 显示格式跨包统一（`formatTokens` / `formatBytes` 各两套）**

- 现状（第 171 轮实测）：
  - `formatTokens`：`advisor` 3 行（≥1000 一律 `x.xk`）；`btw` 完整版（k/M 分档，且 999.5 会升档）。
    对 1.2M tokens，advisor 显示 `1234.0k`、btw 显示 `1.2M`。
  - `formatBytes`：`projects` 4 档（B/KB/MB/GB，GB 两位小数）；`session-delete` 5 档（含 TB，
    ≥10 时取整）。
- 共同点：都是「给人看的容量/用量字符串」；不同点：**精度与档位是各自 UI 的既定观感**。
- 选项 A：维持现状（各包保留自己的显示契约）。代价 = 「同一语义两套实现」继续存在。
- 选项 B：统一到 `btw` 的 `formatTokens` + `session-delete` 的 `formatBytes`，并锁成第 8 个规范副本。
  代价 = **用户可见文案变化**（advisor 的 `1234.0k` → `1.2M`；projects 的 GB 两位小数 → 视大小取整），
  需要跟着改快照/文档，且属于产品观感决策。
- **建议 B**，但**等拍板**：技术上统一成本很低（两个纯函数 + ARCH008 锁），真正的成本是「改文案」这件事
  该由谁决定。在此之前不动，避免"顺手改文案"。

**B-1b projects：UI 点「合并」是否等同「这一次」的授权**

- 现状：审批路径按「动作 + 参数」判定；UI 点击路径按**文件夹授权闸门**判定。两条路径的**前置条件不同**。
- 选项 A：统一为「文件夹授权」→ 更宽松，但可能让一次误点合并受保护分支。
- 选项 B：统一为「逐次审批」→ 更安全，但每次点合并都弹确认（当前 UI 无此交互）。
- **建议 B + 记住选择**（「本文件夹内的合并不再询问」勾选项），把选择权交给用户而不是代码常量。

**B-2 统一 `config.dataRoot` 的语义**

> 方向已定：[ADR 0034](../adr/0034-data-root-and-plugin-dir.md)（讨论中）——统一为全局数据根 + 新增 `pluginDataDir` 作为插件目录覆盖，casefile 旧布局保留一个发布版本的检测与告警。待确认兼容窗口。

- 现状：两种语义并存 —— 有的包认为它是**数据根**（再拼插件目录），有的认为是**插件目录**本身。
  代码里靠每个包自己的 `paths.js` 吸收差异；`dataRootSites` 基线已清空（说明调用点已收敛）。
- 选项 A：维持「数据根」语义（推荐，文档已如此描述）。存量用户若配了插件目录，行为不变仍可工作？
  → **不可**：语义解释权在包内，用户看到的是「同一个配置项在不同插件里指向不同层级」。
- 选项 B：加新字段（如 `pluginDataRoot`）+ 弃用旧字段，两版共存一个 minor。
- **建议 B**：这是**对外配置契约**，只能加字段不能改语义；成本 = 一次 minor 版本 + 文档迁移说明。

**B-3 / B-7 client 半拆分（含 ADR 0026 的棘轮冲突）**

- 现状量化：8 个 client 共 **42,549 行**，**25 个 ≥200 行的函数**，最大 `ProjectDetail` 7,227 行
  （`pnpm report:client-halves` 可复现）。文件内拆分受 ARCH006 限制（见 ADR 0026）。
- 选项 A：维持单文件。代价 = 大函数继续变大，但规则机械、可量化。
- 选项 B：允许「真实拆分」做一次性基线调整（ADR 0026 的选项 ②）。
- 选项 C：验证宿主能否多次注册 client 模块（B-3 原意）→ 需要先在 0.2.2-rc.5 上做实验，
  **这是唯一能真正减少单文件体积的路径**。
- **建议 C**（先做实验，不改产品），因为它把「要不要拆」变成可验证事实而不是审美判断。

**B-4 分支 / 合并节奏**

- 现状：全部提交在一条长期分支（当前 **274 个**提交、未推送）。
- 选项 A：继续单分支。风险 = 与 main 的差异越来越大，合并冲突成本后置。
- 选项 B：按包拆 PR（每包一个 PR）。成本 = 评审开销；收益 = 冲突面小、可回滚。
- 选项 C：阶段性 push + 开一个大 PR（保留单分支开发体验）。
- **建议 C**：先让 CI 在远端验证一遍（`verify` × 2 个 Node 版本 + 私密检查），再决定是否拆。

**B-5 `artifacts` 审计要不要**额外**落盘**

- 现状：`artifacts` 的审计**只进 `ctx.logger`** —— 这正是 [ADR 0002](../adr/0002-destructive-operations.md) §4
  规定的机制（「写审计日志：通过 `ctx.logger` 记录操作对象、结果和失败原因」），**规范上是达标的**。
  另外两个包（`session-delete` / `session-rewind`）额外写了 JSONL 文件（带 2 MB 滚动）。
- 选项 A：维持 logger。代价 = 进程退出后审计不可追溯（取证能力**增强**项，不是合规缺口）。
- 选项 B：额外落盘（复用已建立的滚动 + 最小信封模式）。成本 ≈ 40 行 + 3 条测试。
- **建议 B，但属于增强而非修补**：破坏性操作的留痕要求已被 logger 满足；落盘的价值在「宿主日志被轮转/清掉之后仍能取证」。

## 1. 跨包横切概念（顺序即优先级）

| C7 | `subagent-session` 规范副本（第 168 轮）：`isSubagentSession` 在 next-step / session-rewind 各一份，判据是同一组宿主事实（header.origin / delegationDepth）；ARCH008 发现式检查自动接管，负向验证过 | 已完成 |
| C8 | 主目录解析单源（第 185 轮）：`casefile/lib/paths.js` 新增 `homeDir()`（`$HOME` → `$USERPROFILE` → 注入值，空串不命中），`spec-actions.js` 两处直读 env 改用它；守卫禁止别处再直读 | 已完成 |

一份规格 = [cross-cutting.md](cross-cutting.md) 里的一个 `canonical:` 块 + 所有副本逐字节一致。

| #    | 概念                                                                                                                                                                                                                                                                                                                                                                                                                  | 现状                                                                                                                                                              | 下一步                                                                         | 状态   |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ |
| C-1  | 数据根解析 `data-root`                                                                                                                                                                                                                                                                                                                                                                                                | 曾有 8 份实现 4 种语义；现已统一为规范副本                                                                                                                        | 完成                                                                           | 已完成 |
| C-2  | 原子写文件（8 份实现 / 4 种策略，已在三次独立审计里各修一遍同名 bug）                                                                                                                                                                                                                                                                                                                                                 | **已收敛**：`atomic-write` 规范副本（含 async/sync 两种、可注入 fs 端口）+ ARCH010 防回流；顺带修 5 处固定临时名并发互踩、回收站 meta 裸写、只写不读的 `.history` | 完成                                                                           | 已完成 |
| C-2b | 进程内写串行化                                                                                                                                                                                                                                                                                                                                                                                                        | 4 套机制；**读-改-写的 4 处已全部串行化**（advisor/btw/next-step 设置、session-delete 偏好），`serializeByPath` 进规范块                                          | 完成（artifacts per-id 锁 / casefile withLock 是键级锁定，语义不同，暂不合并） | 已完成 |
| C-3  | 回收站不变量与持久格式：**不变量层已完成**（未知条目保留+告警：session-rewind 已修；dry-run 核实为 `plan()`+一次性 token，并补了「plan 只读」断言）。**持久格式版本已对齐**：session-delete `schema:1`、session-rewind `version:1`、artifacts 本轮补 `META_SCHEMA`（写侧统一在 `writeMeta`，读侧忽略未知字段，2 条测试）。**不做**：三家 entry 字段名统一（`entryId`/`id`/`trashKey` 描述的是不同记录，改名会毁数据） | 已完成                                                                                                                                                            |
| C-4  | 审计记录规格（字段规格仍阻塞于 B-5）。**落盘与上限层已完成**：六个写入点全部有 2 MB 滚动 —— advisor（decisions/ledger）、next-step（events）、session-delete（audit.log）、session-rewind（audit.jsonl）；artifacts 走 `ctx.logger` 不落盘（纯函数模块，按 ADR 0002 §4 已足够）。session-rewind 另补了信封字段与写入串行                                                                                              | 已完成（落盘层）                                                                                                                                                  |
| C-5  | 插件设置持久化：**已完成** —— advisor 补 `SETTINGS_SCHEMA_VERSION` + `DEFAULT_SETTINGS.schemaVersion`；`scripts/test/settings-schema.test.js` 要求每个设置文件模块都声明版本（负向验证过）；写串行化已并入 `atomic-write` 规范块                                                                                                                                                                                      | 已完成                                                                                                                                                            |
| C-6  | 目录布局：**本地日键已锁**（`local-date-key`）；**目录名单源** advisor（59 轮）、btw（81 轮）、artifacts（82 轮，`artifactsDir`/`artifactsTrashDir`）已做；其余包本就没有手拼。全仓通用契约 `scripts/test/data-layout-single-source.test.js` 守住「其它 host 文件不许手拼 paths.js 已有的目录名」（负向验证过）                                                                                                       | 已完成                                                                                                                                                            |

| C-9 | **client 半 chunk 协议**：装载（\`client-chunk-loader\`，第 238 轮）与就绪通知（\`client-chunk-ready\`，第 239 轮）两个规范副本 | ARCH008 显式映射 + \`canonicalNesting\` 4；\`chunk-inventory.test.js\` 守「唯一实现 + 每片 chunk 一条声明」 | 完成 | 已完成 |

## 2. 复杂度棘轮（ARCH006 基线里的文件）

超限文件只能变小。**先看能不能删，再看能不能搬**，最后才考虑拆。

**硬约束：`client.js` 不能拆成多个文件。** 宿主只加载 `package.json` 的 `exports["./client"]` 一个
classic script（无打包器，见 [ADR 0001](../adr/0001-plain-js-with-jsdoc.md)），文件之间没有模块系统。
所以 client 半的「变小」只有两条路：**删掉重复**（例如客户端自留的默认值/校验/状态机副本，改由 host 回传）
和**文件内分层**（让读的人能按段跳读，行数不降）。

| #    | 文件                                    | 行数（第 191 轮实测） | 方向与现状                                                                                                                                                                                             | 状态   |
| ---- | --------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| R-1  | `packages/projects/lib/client.js`       | 5402                  | 已完成（19 片 chunk；18,765 → 5,402，−71%。第 237 轮把 19 份装载块合成一处（−393 行）；第 238 轮换成跨包规范副本 + 19 处就绪通知（+21 行，已登记 `oversizeAdjustments`）。余下是装配层，再拆是负收益） | 已完成 |
| R-2  | `packages/projects/lib/service.js`      | 4,553                 | 已完成（§3-P3：7,404 → 4,616，抽出 13 个领域模块；第 106 轮删死方法后再降 33 行）                                                                                                                      | 已完成 |
| R-3  | `packages/session-rewind/lib/client.js` | 3967                  | 已完成（到此为止：两片 chunk，6,394 → 3,955，−38%。余下是 apply 内层 + 可变外层状态，见 ADR 0030 收尾节）                                                                                              | 已完成 |
| R-4  | `packages/session-rewind/lib/files.js`  | 355                   | 已完成（§3-W1：2,731 → 355，拆成 9 个层模块）                                                                                                                                                          | 已完成 |
| R-5  | `packages/advisor/lib/client.js`        | 2464                  | 已完成（三片 chunk：设置分节 / 字段原语 / 数据模型；5,267 → 2,455，−53%。余下是 apply 装配与装载器）                                                                                                   | 已完成 |
| R-6  | `packages/session-delete/lib/client.js` | 1931                  | 已完成（sd-views 一片；3,443 → 1,912）                                                                                                                                                                 | 已完成 |
| R-7  | `packages/next-step/lib/client.js`      | 1247                  | 已完成（ns-views 一片；2,692 → 1,234）                                                                                                                                                                 | 已完成 |
| R-8  | `packages/btw/lib/client.js`            | 1855                  | 已完成（btw-body 一片；2,623 → 1,842）                                                                                                                                                                 | 已完成 |
| R-9  | `packages/casefile/lib/client.js`       | 1246                  | 已完成（cf-panel 一片；2,191 → 1,233）                                                                                                                                                                 | 已完成 |
| R-11 | `scripts/smoke-next-step.mjs`           | 616                   | 已完成（第 235 轮：模板迁到 `scripts/lib/`；1,933 → 735 行）                                                                                                                                           | 已完成 |

> 「行数不降」的条目（R-3/R-6–R-9）做的是**让读的人能按段跳读**（加分区注释、把散落的同主题代码聚到一起），
> 不是为了减少行数。任何需要**新增**包装层的拆分都会踩 ARCH006，见 ADR 0026。

## 3. 包内模块边界

2026-11-29 逐包审计产出（行号按 `eeb5c9d6`）。排序 = 风险调整后可消除的复杂度。
每轮取 1–2 条落地，落地后把状态改掉。公共判断：**熵集中在 `service.js` 与 `client.js`**，
高杠杆项几乎都是「把 `service.js` 里的决策逻辑搬进 host-free 模块」——不改产品语义，只让逻辑可单测。

### P · projects（51 个 lib 文件 / ~51k 行，全仓最大）

| P11 | 项目内容四方法外移（第 166 轮）：`getProjectContent`/`setProjectInstructions`/`appendMemory`/`listAudit` → `project-content.js`（126 行），service 4,616 → 4,564 行 | 已完成 |
| P12 | 包内同体函数合并（第 169 轮）：`overview.assistantText` 与 `service.extractText` → `message-text.js` 的 `messageText()`；守卫禁止两份副本回流 | 已完成 |

| P10 | `store.js` 拆元数据模型层（第 163 轮）：纯函数 → `projects-model.js`，store 1,762 → 1,198 行；对外导出面不变 | 已完成 |

| #   | 事项                                                                                                                                                                                                                                                                                                                                                                                                           | 状态                                                                                                                                  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | **Merge 单实现**：UI 按钮路径（`service.js:2066-2243`）与审批路径（`execute.js:696-820`）各写一遍 assess/plan/retry，且硬前提不一致（审批过 folderGate/checkExecutable，UI 按钮不过）→ 抽 `merge-flow.js`                                                                                                                                                                                                      | 已完成（第 254 轮复核：`merge-flow.js` 判定内核单源；`autopr.canMergePr` 三种授权来源含 UI 点击；`pr-flow` 与审批执行器共用同一判据） |
| P2  | **Automation supervisor**：已完成 —— `lib/automation.js`（182 行）拥有 auto-resolve / auto-retry / PR 轮询开关的启停与扫描；提醒定时器在 `lib/reminder-timers.js`、唤醒对账在 `lib/coordinator-wake.js`。定时器纪律（进程内资源、`unref()`、dispose 全停、单例防重入）集中一处，句柄由 `this.timers` 容器持有                                                                                                  | 已完成                                                                                                                                |
| P3  | **已完成拆分目标**：projects `service.js` 7404 → 4624 行（−38%），抽出 13 个模块 —— Routine 引擎（767）、PR 生命周期（450）、线程/协调者创建（325）、项目回收站（310）、删除项目（287）、Preset 应用（227）、协调者唤醒（222）、库视图（219）、后台自动化（182）、PR 轮询（172）、分支清理（155）、提醒定时器（124）、会话作用域（32）。service 只剩 Remote 转发与跨领域编排；后续只做增量（新领域出现时再抽） | 已完成（主体）                                                                                                                        |
| P4  | **service.js 拆壳**：主体已由 P3 完成（4,617 行 = RPC 声明 + ctx wiring + 跨领域编排）。**剩余范围**：4 个测试文件仍在读 service 源码做文本断言（`service-wiring-guards` / `autoresolve` / `coordinator-wiring` / `pin`），逐步改成行为断言（见 §4-T16）                                                                                                                                                       | 已完成（第 132 轮复核）                                                                                                               |
| P5  | **Action registry**（安全面）：动作词表 5 份（`tools:18`、`executor:12/404`、`execute:44` + client 3 份手抄）+ `switchForAction` 映射 → 一张表，并补「每个动作必须有 planner + executor」机械测试                                                                                                                                                                                                              | 已完成（第 133 轮）                                                                                                                   |
| P6  | projects 审批队列抽出（AUD-PROJ-08/09）：`lib/approvals.js`（243 行）拥有队列上限、淘汰已了结、占位 claim/TTL 接管、过期回收、已执行不可再动、分页；store 保留同名门面方法。store.js 1919 → 1788 行；新增 6 条脱库单测（含「淘汰后必须真的写回 state」这条易错点）                                                                                                                                             | 已完成                                                                                                                                |
| P7  | client 内部组件化 + parity 测试：**3 张手抄常量表补上对照测试**（危险开关键 / PR 档位 / 可预授权动作），并把危险开关键收敛为 `executor.js` 的 `DANGER_KEYS`（此前 executor 的 switch、service 的审计面、client 各一份）。已完成（`ProjectDetail` 已拆到 662 行；`client-constant-parity.test.js` 覆盖常量表；`DANGER_KEYS` 收敛在 `executor.js`）                                                              | 已完成（第 235 轮复核）                                                                                                               |
| P13 | **chunk 装载协议推广**（第 237–238 轮，已完成）：projects 充轮先合成一处，第 238 轮把其余 7 包的 10 份内联副本全部迁到同一协议；`client-chunk-loader` 成为第 8 个跨包概念（ARCH008 锁），`scripts/test/chunk-inventory.test.js` 守「唯一 require.async + 每片 chunk 一条声明 + key 与 probe 判据一致」                                                                                                         | 已完成（第 238 轮；projects client.js +21 行按 `oversizeAdjustments` 登记）                                                           |
| P8  | 小件清理包：worktree V1（已删）、`artifact-render` 移出 lib（已做）、6 个零调用 RPC（已删）、**memory 布局单源（本轮完成：`lib/memory-layout.js`）**；「53 个只在本文件用却 export 的多余面」由 `export-surface.test.js` 清零                                                                                                                                                                                  | 已完成（多余导出 0 个 offender）                                                                                                      |

层级问题（P4 的动因）：`store.js:12-18` 让**持久化层**依赖呈现词表 / 路由规则 / routine timing；
`service.js:5-16` 直接 import `node:fs` 自写文件操作（与 store 的注入式 I/O 形成两套风格）；
唯一的 `@deepseek-ai` 依赖在 service，导致 7467 行无法被 `node --test` import。

### W · session-rewind

| W9 | `/rewind` 命令分支回到 `command.js`（第 165 轮）：`createRewindCommandHandler` 注入 preview/executeRewind；service 1,070 → 1,021 行 | 已完成 |

| #   | 事项                                                                                                                                                                                                                                                                                                                                                                    | 状态                                                                                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1  | 已完成：rewind `files.js` 2731 → 368 行，拆成 9 个层 —— 存储层 `store-io.js`(614)、计划层 `restore-plan.js`(428)、捕获层 `capture.js`(409)、救援点 `rescue.js`(334)、应用层 `apply.js`(353)、回收站 `trash.js`(237)、审计 `audit.js`(72)、容量治理 `gc.js`(408)、路径原语 `workspace-path.js`(49) + 词表 `reasons.js`(26)。files.js 只剩常量与装配；319 条测试全绿      | 已完成                                                                                                                                                                    |
| W2  | preview 与 execute 合流：`service.preview`(`service.js:614-702`) 与 `rewind-flow` 各自算 cwd/tracking/失败语义（files-unavailable 一处 warning 一处抛错）→ 抽 `rewind-flow.preview()`                                                                                                                                                                                   | 已完成（第 132 轮复核）                                                                                                                                                   |
| W3  | 路径知识收口：**orphans.js 不再自己拼 `<dataRoot>/session-rewind/{sessions,trash,rescues}`**，改为消费调用方注入的 `paths`（就是 `store.paths`），无注入时用 `paths.js` 的 `pluginDataDir` 兜底；service 的两处调用都把 store 布局绑进去。同一棵树现在只有一个布局所有者（files.js）。剩余：`dirBytes` vs files.js 的 `dirStats`、`SAFE_ID` vs `safeSegment` 的判定差异 | 已完成（第 132 轮复核）                                                                                                                                                   |
| W4  | 审计记录 schema 收敛：5 处构造（`rewind-flow:216`、`files:2033`、`service:868/949/1010`），字段已漂移（flow 版缺 `action`，client 按 `action` 分 kind）→ 一个 `buildAuditRecord()`                                                                                                                                                                                      | 已完成（第 186 轮核实：7 处调用全部有 action；新增写入点守卫 + appendAudit 兜底 unknown）                                                                                 |
| W5  | `service.js`(1085) 拆壳 + 删死面：`deps.summarizeFiles` 无调用方且在同步 getter 里返回 async（未处理拒绝）；`discardRescue`/`paths`/`init`/`safeRelativePath`/`sessionCwd` 无消费者；头注释指向不存在的 `./audit.js`                                                                                                                                                    | 已完成（第 190 轮核实：`summarizeFiles`/`discardRescue`/`safeRelativePath`/`sessionCwd`/`init` 在代码里已是 0 处；头注释也已指向 `./audit.js`；service 1,085 → 1,023 行） |
| W6  | `plan.js` 升为唯一投影入口：会话投影 3 份（plan / service ghost describe / client isUserSource）、影响面 3 份（service.preview / tool.describeToolImpact / command.formatRewindReceipt）                                                                                                                                                                                | 已完成（第 132 轮复核）                                                                                                                                                   |

### A · advisor

| A9 | `service.js` 拆命令处理（第 164 轮）：`/advisor` 子命令分支 → `command-handler.js`（146 行），service 1,359 → 1,267 行 | 已完成 |

| #   | 事项                                                                                                                                                                                                                                 | 状态                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
| A1  | 抽 `run-advisor.js`：`service.js:397-959`（562 行决策编排）搬到 host-free 模块（注入 settings/route/call/budget/ledger），service 只留装配 + RPC 壳                                                                                  | 已完成（第 132 轮复核） |
| A2  | 预算闸合一：`guard.checkBudget` 与 `budget.checkPool` 各自 `toUsd`+`{used,limit}`，service 两段拒绝分支各写一遍 → 一个 `limits.js`                                                                                                   | 已完成（第 132 轮复核） |
| A3  | 设置写单通道 + 全走 `fs-atomic`：`settings.js:311-319` 自写**非唯一** `${path}.tmp` 且不走 `serializeByPath`（并发写互相踩）；`setModel` 与 `updateSettings` 重复同一套 effort 校验                                                  | 已完成（第 132 轮复核） |
| A4  | 目录布局收口：`budget.js:75` 字面量 `"advisor"`、`ledger.js:83`、`decisions.js:256`、`settings.js:96`（设置文件在目录之外）→ 一处 paths；`decisions.js` 不再为常量 import `ledger.js`；删 `budget.js:16` 的 `export { dayKey }` 门面 | 已完成（第 132 轮复核） |
| A5  | 删 4 个零调用 RPC：`state`/`settings`/`routes`/`report`（`service.js:1539-1788`，全仓 grep 0 命中），数据已在 `options()` 与 `reportText`                                                                                            | 已完成（第 132 轮复核） |
| A6  | client 去重：`SETTINGS_DEFAULTS`(704-733)/`SETTINGS_LIMITS`(735-761)/clamp*(850-893) 是 host 副本，**已漂移**（client 27 键 vs host 32 键，缺 `immuneTurns/tiers/confirmedHosts/pairingEnforcement/timeoutMs`）→ 只用 host 回传值    | 已完成（第 132 轮复核） |
| A7  | i18n 三存储合一：`locale/*.json` + inline dict(104 键) + `LOCALE_EXTRA`(307 键)，靠文本扫描测试守一致                                                                                                                                | 已完成（第 132 轮复核） |

### C · casefile

| #   | 事项                                                                                                                                                                                                                                                                                    | 状态                                                                                                                                                                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | 闭包不变量                                                                                                                                                                                                                                                                              | `core/closure.js` 收口**时效规则**（`CHECK_TTL_MS` + `ageOfTimestamp`），三个闸门（逐义务关闭 / 项目级关闭 / stale 扫描）不再各写 24h 与时间戳算术；三处的**判定口径**保持不同（逐义务 fail-closed、stale 扫描只看超时），没有强行合并                                        | 已完成（口径合并留给产品）                                                                                                       |
| C2  | casefile 分层：工具动作表（`tool-handlers.js`）+ 规格包/报告/打包/摄入（`spec-actions.js`）+ 回收站（`trash-actions.js`）+ 自主与构建循环（`autonomy-actions.js`）+ 审计口径（`core/audit-origin.js`）；actions.js 1981 → 970 行（−51%）。剩余：模型对象 CRUD 再拆、Remote 声明对照测试 | 已完成（第 189 轮：义务/检查 7 方法搬到 `obligation-actions.js`，actions 966 → 766；拆壳+工具动作表+规格包+回收站+自主度都已分文件）                                                                                                                                          |
| C7  | 堆叠 JSDoc 清理：**已完成并机器化** —— 全仓 29 处已清零，ARCH015（多行块后紧跟 `/**` 即报错，`@typedef` 例外）已接入 `pnpm check`；规则刻意不覆盖「单行注释 + @type 注解」这种既有写法                                                                                                  | 已完成                                                                                                                                                                                                                                                                        |
| C3  | 拆 `actions.js`：**已并入 C2** —— 实际落地为 5 个模块（spec / trash / autonomy / tool-handlers / core 原语）而非原计划的 8 个角色模块；`actions.js` 970 行（−51%）保留为组合根。剩余模型对象 CRUD 属于同质薄方法，继续拆的收益低于维护成本                                              | 已完成（口径调整）                                                                                                                                                                                                                                                            |
| C4  | 拆 `core/store.js`(863) → 原语 / 审计 / 项目库 / trash / 产物+会话 5 模块                                                                                                                                                                                                               | 已完成（148–153 轮：trash / audit-store / builder-sessions / projects / errors / records 六个模块；store 902 → 417 行）                                                                                                                                                       |
| C6  | `artifacts/lib/store.js`（1,068 行）按 ADR 0028 拆「纯 meta 助手」与「有状态工厂」；**多步**：先整段抽出纯函数并让 typecheck 绿，再迁 5 处 import                                                                                                                                       | **根因（第 159 轮定位）**：缺一层共享内核——`ArtifactError` / 全部 typedef / 常量（`ARTIFACT_KINDS`、`KIND_INFO`、`IMAGE_EXT`、`MAX_BYTES`、`META_SCHEMA`）都住在 store 里，被两侧同时使用，任何单侧搬迁都会造成循环。三次尝试（按行号抠 / 按声明分类 / 按连续区段）都栽在这里 | 已完成（160–161 轮：先建 `artifact-types.js` 零依赖内核，再搬纯函数到 `artifact-meta.js`；store 1,068 → 647 行，对外导出面不变） |
| C5  | 结构化错误信封：blockers 现在被 `join("、")` 编进中文消息、客户端再正则解析回 token（靠 `blocker-labels.test.js` 粘合）→ `RemoteError(code,msg,{blockers})`                                                                                                                             | 已完成（第 134 轮）                                                                                                                                                                                                                                                           |
| C6  | 哈希 6 处自建 `createHash("sha256")`                                                                                                                                                                                                                                                    | 用户报告路径 / CLI 检查 / 产物去重 / 工具面哈希 / 导出包摘要 全部走 `core/digest.js`（新增 `hashBytes`）；checks.js 自制 `sha256OfFile` 删除                                                                                                                                  | 已完成                                                                                                                           |

### N · next-step

| #   | 事项                                                                                                                                                                                                                                                                 | 状态                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| N1  | next-step 的 6 个 eligibility 模块合并：**否决** —— 闸门顺序已经只在 `gates.js` 的 `cheapSkipReason()` 一处（9 条有序判定，阈值委派给各自权威）；其余模块是档位/在途登记簿/预算/构建身份/会话投影，合并会得到互不相干的浅模块。理由见进度第 45 轮                    | 已否决                                                                                                                             |
| N2  | 失败原因词表合一：6 套词表 + 24 处 `reason:"…"` 字面量 + client 16 条手抄映射（无守卫测试）→ host enum + classifier + 「每个 reason 都有 client 映射」测试                                                                                                           | 已完成（第 132 轮复核）                                                                                                            |
| N3  | 拆 `service.js`(1552) → `session-view.js`(session/deriveMessages 适配，现在同一轮最多算 3 次) + `card-pipeline.js`(生成编排)，service 只剩生命周期 + RPC                                                                                                             | 已完成（145–147 轮：纯适配 → session-view.js、诊断状态 → diagnostics.js、生成流水线 → card-pipeline.js；service 1,544 → 1,311 行） |
| N4  | 事件日志单一所有者：`events.js` 管路径与滚动，但 `service.js:1440` 又手拼 `events.jsonl.1`；`report.parseEvents` 自己重解析                                                                                                                                          | 已完成（第 132 轮复核）                                                                                                            |
| N5  | 生成策略合并：**兜底预算 500 两份 → 1 份**（`DEFAULT_BASE_TOKENS` 由 generation-budget 拥有，generation-recovery 与其测试都改为 import；测试的基线也从 `DEFAULT_SETTINGS.maxTokens` 派生，不再手抄）。剩余：兜底 500 与设置默认 2000 不一致，是否需要对齐 = 产品决策 | 已完成（第 262 轮：兜底 500 → 2000，且 settings 默认从它派生；空输出兜底升级预算 4000；verify + gate 绿）                          |

### D · session-delete / btw / artifacts

| #   | 事项                                                                                                                                                                                                                                                                                                                              | 状态                                                                                                                                         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | session-delete `operations.js` 拆模块（1531 → 1205 行）：体检段→`lib/health.js`、错误原语→`lib/errors.js`、恢复收尾→`lib/restore-finish.js`、批量骨架→`lib/batch.js`。**`makePlan` 不抽**：Deletion Test 不通过（一次性内聚流程，抽了只是转发层）                                                                                 | 已完成                                                                                                                                       |
| D2  | **三套操作记录 + 3 种审计形状**并入 C-3/C-4：session-delete 持久 JSONL（4KB 行上限、0600）、artifacts 只写 `ctx.logger`（不落盘）、rewind JSONL 无上限无队列——字段集合三者不同。「审计是否必须落盘」是产品决策（ADR 0002 只要求 logger），取证需求已做成持久 JSONL                                                                | 已完成（第 132 轮复核）                                                                                                                      |
| D3  | **artifacts `store.js` 拆 + 单一访问路径**（1076 行）：meta/filter、写与版本、trash 三模块；`tool.js` 现在直连 store 且自带第二套 `{ok:false,code}` 信封（应复用 `library.js` 的校验/写入原语）；删 `index.js` 的 ~30 个零 importer 聚合导出                                                                                      | 已完成（第 132 轮复核）                                                                                                                      |
| D4  | **btw `service.js` 拆 + run-state 合一**（629 行）：命令处理搬 `handle.js`；`notice` 与 `live` 是两个内存 run 状态、各自轮询与清理 → 合一；allowedTools 双权威（config vs settings）；提示词两 owner（`prompts.js` vs `bounded.js`）；成本/耗时 client 有副本（`client.js:350/368`，`format.js` 自称「等价副本」）→ host 预格式化 | 已完成（第 142 轮搬 handle.js；第 143 轮删掉 allowedTools 第三份）                                                                           |
| D5  | **contract 守卫补齐**：session-delete / btw 缺 `remote-declarations` 静态对账（artifacts 已有）；btw / artifacts 的 client 词典与 `locale/*.json` 缺键集对账（session-delete 已有 `client.test.js:220-231`）；artifacts 的 `client.js` 注入 `locale` 却 0 次使用、UI 中文硬编码                                                   | 已完成（第 132 轮复核）                                                                                                                      |
| D6  | **session-delete / artifacts 的 service 样板表驱动**：session-delete 303-486 行是 18 个「try/catch + rethrow」复制；artifacts 4 个破坏性方法各写一遍 try/finally 审计（只有 `declareRemote` 表驱动）                                                                                                                              | 已完成（第 141 轮复核：两半都已抽成包装器 —— session-delete 的 `asRemote(...)`、artifacts 的 `audited(...)`；表驱动 `declareRemote` 亦在位） |
| D7  | 纯删除：`refs.describeTrashRoot`（从未调用）、`btw markdown.parseInline`、`btw notice.NOTICE_STATES`；ADR 0004 的文件图已过时（写着 `lib/reconcile.js`、8 个 host 文件，实际是 `receipts.js`、18 个）                                                                                                                             | 已完成（第 132 轮复核）                                                                                                                      |

## 4. 工具链与防回归

`scripts/` 31k 行 = 仓库的 20%。审计结论：**16 个冒烟脚本里约 3.5k 行（16%）是同构基础设施**，
而 `scripts/lib/` 今天只吸收了 0 行——这是「同一段宿主引导抄 8 份」的根因。

| #   | 事项                                                                                                                                                                                                                                                                                                                               | 状态                                                                                                                                                          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T14 | 架构地图新鲜度：ARCH016 要求 README §2.1 覆盖每个领域模块（名字出现即可）                                                                                                                                                                                                                                                          | 已完成                                                                                                                                                        |
| T26 | 死方法守卫（第 107 轮）：`scripts/test/no-dead-methods.test.js` —— 服务类里零调用且非 Remote 的方法即判死（匹配 `name(` 与 `name?.(`，生命周期钩子在 ALLOWED 里）。当前全仓 0 命中；顺带修掉 `docs/testing/projects.md` 里三处把已删的 `threadStats` 当成现存 RPC 的过期描述                                                       | 已完成                                                                                                                                                        |
| T27 | RPC 契约反方向守卫（第 108 轮）：`scripts/test/client-rpc-declared.test.js` —— 客户端 `call(ctx, "x")` 的每个 x 都必须在 host 半 `declareRemote`（负向验证过）。`artifacts` 走「遍历方法集」声明，给显式 allowlist + 配套断言（改成逐条声明时该断言会红）                                                                          | 已完成                                                                                                                                                        |
| T28 | 数字口径（第 112 轮）：新增 `pnpm report:tests`（只读快照，逐包文件数/用例数）；`docs/testing/index.md §0.0` 明确「文档数字当历史看、现状以 `report:tests` / `verify` 为准」；修正三处最离谱的写死数字。**不给「禁止写死数字」加规则**：历史批次数字本就该反映当时                                                                 | 已完成                                                                                                                                                        |
| T29 | 规则表一致性守卫（第 113 轮）：`scripts/test/arch-rules-documented.test.js` —— 检查器报的 ARCH 规则集合必须与 README §3 表格完全一致（双向），且每条规则都在 `check-architecture.test.js` 里出现过（负向验证过）                                                                                                                   | 已完成                                                                                                                                                        |
| T30 | ADR 索引与状态守卫（第 114 轮）：`scripts/test/adr-index.test.js` —— 每个 ADR 文件都在索引里有一行、索引没有死条目、每个 ADR 都有合法的「- 状态：」行（负向验证过）。顺带修正 tasks §0.1 里对 ADR 0002 §4 的误述（其规定的机制就是 ctx.logger，故 artifacts 只进 logger 是合规、落盘属增强）                                       | 已完成                                                                                                                                                        |
| T31 | 样式键死代码（第 115 轮）：`projects/client.js` 的 `styles` 表删掉 3 个只定义不用的键（threadChip 13 行 + chipMeta + detailHead），文件 18,785 → **18,767**、基线收紧 —— 这是首次在不破例的前提下让棘轮文件变小；`no-dead-methods.test.js` 增加「样式键不许只定义不用」用例（负向验证过）                                          | 已完成                                                                                                                                                        |
| T32 | 文档锚点一致性（第 116 轮）：`scripts/test/docs-anchors.test.js` —— `docs/testing/<pkg>.md` 里以该插件前缀开头的 `data-*` 锚点必须出现在 client 半；`ALLOWED` 只容纳负向断言且被一条用例校验「文档紧邻否定词」。当前 7 个包 0 处真腐烂（9 处差异全是宿主属性或负向断言）                                                           | 已完成                                                                                                                                                        |
| T33 | CI 覆盖 verify（第 117 轮）：`scripts/test/ci-covers-verify.test.js` —— `verify` 的每步都要在 `.github/workflows/ci.yml` 里找到对应命令（`lint` → `biome ci --error-on-warnings`），且映射表不许比 verify 多（负向验证过）。当前 6 步全对齐；顺带核实全仓 0 处游离 TODO/FIXME                                                      | 已完成                                                                                                                                                        |
| T34 | workflow 反向引用守卫（第 118 轮）：`ci-covers-verify.test.js` 追加用例 —— workflow 里的 `node scripts/xxx.mjs` 文件必须存在、`pnpm <task>` 必须是 package.json 的脚本（负向验证过）。当前 5 个 workflow 全部有效；这类错误平时不红，因为 nightly/index/release 不是每个 PR 都跑                                                   | 已完成                                                                                                                                                        |
| T35 | changeset 合法性守卫（第 119 轮）：`scripts/test/changeset-packages.test.js` —— 包名必须 ∈ 已发布包、bump ∈ patch/minor/major、必须有 frontmatter、正文非空（负向验证过）。当前 59 个 changeset 全部合法。包名写错在本地毫无症状，只在发版时才炸                                                                                   | 已完成                                                                                                                                                        |
| T36 | 跨半常量对照守卫（第 121 轮）：`scripts/test/cross-half-constants.test.js` —— client 与 host 两侧同名的全大写常量必须在该包的 `test/*parity*` 里有对照断言（负向验证过）。当前 4 处手抄常量（advisor `COMMAND_NAME`、btw `TOKEN_UNITS`、projects `DANGER_KEYS`/`PR_TIERS`、session-delete `BATCH_CHUNK`）全部达标                  | 已完成                                                                                                                                                        |
| T37 | 跨插件错误码守卫（第 122 轮）：`scripts/test/remote-contract-codes.test.js` —— `artifacts` 实现抛出的 错误码与 `plugin-conventions §8.4` 表格双向一致（负向验证过）。当前 7 个码完全对齐。解析上踩了两个坑：文档里另有格式相同的方法名表格（需限定 §8.4 区段）、区段结束条件不能用 `## `                                           | 已完成                                                                                                                                                        |
| T38 | 桌面冒烟 `--require` 守卫（第 123 轮）：`gate-coverage.test.js` 追加用例 —— 每个 `smoke-<plugin>-desktop.mjs` 必须支持 `--require`，有 `--deep` 写路径时必须有「默认只读」门控说明（负向验证过）。顺带核实 §3 命名的 4 条规则 8 个包全符合（cordis id 因文档写「一般」不加硬规则）                                                 | 已完成                                                                                                                                                        |
| T39 | 破坏性确认框焦点契约守卫（第 124 轮）：`scripts/test/destructive-ui-autofocus.test.js` —— 有破坏性 Remote 的插件必须有焦点契约（宿主 `data-modal-autofocus` **或** 显式 `ref.focus()` + 引用 §7.4.2）。casefile 属后者且故意把焦点给「取消」（比规范更保守，注释已写明）；artifacts 只读走 allowlist（附防腐烂用例）（负向验证过） | 已完成                                                                                                                                                        |
| T40 | 架构地图反向守卫（第 125 轮）：`scripts/test/docs-module-inventory.test.js` —— §2.1 列出的模块文件必须存在于 `packages/<pkg>/lib`（ARCH016 只守「文件→地图」这一半；负向验证过）。当前 8 个包小节全部准确                                                                                                                          | 已完成                                                                                                                                                        |
| T41 | locale 键引用守卫（第 126 轮）：`scripts/test/locale-keys-used.test.js` —— 每个 locale 叶子键必须在该包 lib/test 里出现过（`meta.*` 为宿主读的身份字段，白名单）。顺带删掉 btw 的死键 `answer.questionHeading`（−2 行，负向验证过）。本轮改为**主动枚举**单向守卫关系，而非逐轮碰运气                                              | 已完成                                                                                                                                                        |
| T42 | README 徽章一致性（第 127 轮）：`scripts/test/readme-verified-badge.test.js` —— 两个根 README 的 「verified on DSH」徽章文字版本必须与它链接到的 `docs/runtime/<版本>.md` 一致（负向验证过）。同类关系已核实的还有 index-meta ↔ README 清单/labeler（双向都被 check-plugins 覆盖）                                                 | 已完成                                                                                                                                                        |
| T43 | 守卫负向验证抽查（第 172 轮）：抽查 4 条关键守卫，抓到 `ci-covers-verify` 的假绿——它用 `includes()` 判定，**注释掉 CI 步骤仍算命中**；改为只认「真正会执行的 run 行」，负向验证过                                                                                                                                                  | 已完成（第 172–174 轮抽查 11 条守卫（文本型 + 结构型）：10 条本来有效、1 条有洞已修；教训是负向验证要先断言「改动真的发生了」，否则「绿」可能只是「没改动」） |
| T44 | 吞错必须有理由（第 184 轮）：`scripts/test/silent-catch-reasons.test.js` —— 空 catch（既无语句也无注释）判失败，例外进 ALLOWED 并写理由；当前全仓 162 处只注释 catch 合规、4 处空 catch 已处理（1 处补注释、3 处棘轮文件入白名单）                                                                                                 | 已完成                                                                                                                                                        |
| T45 | 棘轮表新鲜度（第 191 轮）：`scripts/test/ratchet-table-freshness.test.js` —— §2 表里每行行数与真实文件逐一比对，不一致即红（负向验证过）；本轮同时把 5 行过期数字改成实测值                                                                                                                                                        | 已完成                                                                                                                                                        |
| T46 | 审计数字守卫（第 192 轮）：`scripts/test/audit-numbers-freshness.test.js` —— 审计文档「一眼看数」表里 6 个可现算的数字逐项比对（源文件数取架构检查输出），当场抓到两处过期；负向验证过                                                                                                                                             | 已完成                                                                                                                                                        |
| T47 | 基线松动守卫（第 193 轮）：`scripts/test/baseline-tightness.test.js` —— 每个超限文件的行数余量 > 25 行即红（负向验证过）。当场发现 `projects/service.js` 松 72 行、`smoke-projects.mjs` 松 10 行，已收紧                                                                                                                           | 已完成                                                                                                                                                        |
| T48 | 审计文档被链守卫（第 194 轮）：`scripts/test/audit-doc-linked.test.js` —— 每篇 `audit-*.md` 必须被 README 链接且含「七条属性→证据」「仍未收口」两节（负向验证过），防止结论页变成孤立文档                                                                                                                                          | 已完成                                                                                                                                                        |
| T50 | **chunk 装载测试桩单一实现**（第 240 轮）：8 处手写 `require.async` 桩（advisor 2 / artifacts 1 / session-delete 2 / session-rewind 3）迁到共享 `makeChunkAsyncRequire` + `makeVmChunkDefinitionOf`；删除零调用的 `chunkRequire`；守卫（`client-hook-runtime-single-source.test.js`）禁止回流（负向验证过）                        | 已完成                                                                                                                                                        |
| T51 | **工具链公共面收窄**（第 241 轮）：`scripts/lib` 14 个无外部引用的导出 → 12 个收回 `export`、2 个删除（`solidPng` / `INDEX_PACKAGE`）；`export-surface.test.js` 增加「scripts/lib 导出必须有调用方」守卫（负向验证过）                                                                                                             | 已完成                                                                                                                                                        |
| T52 | **测试侧公共助手收窄**（第 242 轮）：`textOf`（9 份）与 `classBodyOf`/`declaredRemotes`（各 6 份）迁到共享实现（`client-test-runtime.mjs` / `remote-contracts.mjs`）；`client-hook-runtime-single-source.test.js` 守卫禁止回流（负向验证过）                                                                                       | 已完成                                                                                                                                                        |
| T53 | **桌面冒烟 CDP 桩共享化**（第 243 轮）：8 个 `smoke-*-desktop.mjs` 的 connect/ensureReady/pressKey 等约 590 行重复 → `scripts/lib/desktop-cdp.mjs`；守卫禁止回流；8 个桌面回归全 PASS                                                                                                                                              | 已完成（第 244 轮：`gate-all.mjs` 也复用同一 helper；`gate:all` 8/8 全绿 810s 验收）                                                                          |
| T54 | **web 冒烟启动公共件共享化**（第 245 轮）：10 个脚本的 hasCommand / readIfExists / waitForBoot 副本 → `scripts/lib/smoke-harness.mjs`（waitForBoot 统一为「抛错 + 日志尾部 + activationFailures」）；守卫禁止回流；gate:all 8/8 + index 冒烟 13/13                                                                                 | 已完成                                                                                                                                                        |
| T55 | **web 冒烟 ego-browser 编排共享化**（第 246 轮）：8 个脚本的 spawn/超时/回收/结果解析 → `smoke-harness.mjs` 的 `runEgoBrowser`；守卫禁止回流；gate:all 8/8（782s）+ index 13/13                                                                                                                                                    | 已完成                                                                                                                                                        |
| T56 | **脚手架模板去重**（第 247 轮）：`templates/plugin-desktop-smoke/smoke.js` 内联的 CDP connect/ready 循环 → 复用 `scripts/lib/desktop-cdp.mjs`；`scaffold-and-check.test.js` 对模板与生成产物双向断言；tsconfig 排除模板（生成后才可解析）；E2E 生成验证过                                                                          | 已完成                                                                                                                                                        |
| T57 | **web 冒烟宿主启动共享化**（第 249 轮）：9 个脚本的 spawn/日志/等启动与 3 种日志面 → `smoke-harness.mjs` 的 `startDshHost`；守卫禁止回流；gate:all 8/8（816s）+ index 13/13                                                                                                                                                        | 已完成                                                                                                                                                        |
| T58 | **会话日志公共件共享化**（第 251 轮）：zstd 切帧 4 份 → `session-log.mjs` 的 `decodeZstdFrames`（含 toString 内联约束）、会话探测 2 份 → `hasAnySession`；守卫禁止再内联魔数/函数名；gate:all 8/8（801s）                                                                                                                          | 已完成                                                                                                                                                        |
| T59 | **本地死函数守卫**（第 252 轮）：`export-surface.test.js` 新增「只声明不调用的本地函数」检查（屏蔽字符串/注释后找声明，client 半除外）；删除真死代码 `softCheck`；正则有界化把守卫耗时从 140s 降到 0.4s（负向验证过）                                                                                                              | 已完成                                                                                                                                                        |
| T60 | **工具链模块地图**（第 253 轮）：`docs/architecture/README.md` 新增 §2.2，列全 27 个 `scripts/lib/*.mjs` 的职责；`docs-module-inventory.test.js` 双向核对表与目录（负向验证过）；§4 补权威位置行                                                                                                                                   | 已完成                                                                                                                                                        |
| T61 | **插件目录名单源**（第 254 轮）：casefile / session-rewind / next-step 的目录名收敛到各自 `paths.js` 的 `PLUGIN_DIR`（next-step 的事件目录也从 events.js 移到 paths.js）；`test-conventions.test.js` 新增守卫；C-6 关闭；gate:all 8/8（824s）                                                                                      | 已完成                                                                                                                                                        |
| T62 | **审计文档大盘守卫扩展**（第 255 轮）：`test-counts-report.mjs` 暴露 `countTests()` 供守卫复用；审计表新增契约守卫用例 / 全部用例 / ARCH 规则数三项校验；正文重复数字改为指向「一眼看数」；「仍未收口」按现状重写；P1 复核收口（负向验证过）                                                                                       | 已完成                                                                                                                                                        |
| T63 | **复制粘贴债守卫 + declare-remote 规范副本**（第 256 轮）：`export-surface.test.js` 新增「跨文件逐字重复函数体」守卫（≥8 行/≥200 字符，规范副本整文件排除 + B-8 白名单）；`declareRemote` 升为第 10 个跨包规范副本（8 个 service.js 锁定）；`waitForTurnEnd` 收进 desktop-cdp；gate:all 8/8（796s）                                | 已完成                                                                                                                                                        |
| T64 | **文档行内引用守卫**（第 257 轮）：`check:docs` 第 8 条校验所有文档 `scripts/**` 行内代码路径存在（159 处），`progress.md` 历史台账显式豁免；`check-docs.test.js` 加用例（负向验证过）                                                                                                                                             | 已完成                                                                                                                                                        |
| T65 | **重复守卫覆盖规范副本文件**（第 258 轮）：`stripCanonicalBlocks()` 只屏蔽 canonical 块（不再整文件跳过），守卫覆盖 33 个文件里的非规范代码；发现并登记 2 组 B-8 client 副本；负向验证（删 allowlist 条目 → 红）                                                                                                                   | 已完成                                                                                                                                                        |
| T66 | **死函数守卫覆盖 client 半**（第 259 轮）：`isStatementFunction()` 区分「语句位置 function 声明」与「作为值的函数表达式」，守卫不再按路径排除 client 半；全仓扫描 0 死函数（负向验证过）                                                                                                                                           | 已完成                                                                                                                                                        |
| T67 | **CI action 版本守卫**（第 260 轮）：`ci-action-pins.test.js` 用登记表锁定 7 个第三方 action 版本，并禁止同一 action 多版本；README §3.1/审计数字同步；负向验证过                                                                                                                                                                  | 已完成                                                                                                                                                        |
| T68 | **最终复审（收敛确认）**（第 261 轮）：main `ddc740e0` 上重跑 verify + gate:all 8/8，核对守卫与任务池；结论「代码层面高价值治理已收敛」，剩余 T16（随改随换）/ N5、B-2（产品决策）                                                                                                                                                 | 已完成                                                                                                                                                        |
| T69 | **N5 兜底预算收口**（第 262 轮）：`DEFAULT_BASE_TOKENS` 500 → 2000 并成为唯一来源，`DEFAULT_SETTINGS.maxTokens` 从它派生；兜底升级预算 4000；测试基线同源（负向/verify/gate 过）                                                                                                                                                   | 已完成                                                                                                                                                        |
| T70 | **B-2 dataRoot 语义统一**（第 263 轮）：[ADR 0034](../adr/0034-data-root-and-plugin-dir.md) 已接受（一版兼容窗口）；casefile 实现 dataRoot=数据根 + pluginDataDir 覆盖 + 旧布局检测/启动告警；README 双语迁移说明 + minor changeset；ADR 0016 编号重复修成 0035 并加编号唯一守卫                                                   | 已完成                                                                                                                                                        |
| T71 | **B-2 兼容窗口缩短为立即移除**（第 264 轮）：删除 casefile 旧布局检测/告警，`dataRoot` 一律按数据根解析；README/changeset/ADR 0034/cross-cutting 同步为「立即移除」；§2.1 地图行数更新（service.js 743）                                                                                                                           | 已完成                                                                                                                                                        |

| T43 | 版本承诺 ↔ 勘察记录双向守卫（第 128 轮）：`scripts/test/runtime-versions-evidenced.test.js` —— README 提到的每个 DSH 版本都要有 `docs/runtime/<版本>.md`，且每份勘察记录都要被别处链接（双向负向验证过）。当前 5 份记录、8 个包 README 全部一致 | 已完成 |
| T44 | 守卫清单（第 129 轮）：`README §3.1` 列出 `scripts/test/` 全部 47 个守卫「防什么」，并由 `scripts/test/guards-inventory.test.js` 双向同步清单与目录（负向验证过）。此前这些守卫只存在于各轮进度记录里，没有可查清单 | 已完成 |
| T45 | 冒烟临时 profile 准备单一实现（第 131 轮，T3 剩余块）：`scripts/lib/smoke-profile.mjs` 的 `prepareSmokeProfile()` 承接 5 个 web 冒烟脚本各抄一遍的 8 步（含两个静默失败点：pnpm store 不匹配、第三方 bundle 继承）；`smoke-browser-scripts.test.js` 守「不许再抄回去」（负向验证过）。5 脚本 −40 行 / 共享模块 +45 行 ；第 239 轮补上最后一个手抄脚本（session-rewind）；现在所有复制 desktop profile 的 web 冒烟都走同一份准备 | 已完成 |
| T25 | 内存侧只增不减（第 103–106 轮）：**已完成 8 张表** —— `advisor.turnOf`（512）、`next-step.impressionsSeen`（4096）、`projects` 的 stats/views/lastMessages/currentTools/pendingArtifactCalls/diffCache（512）。额度来自删除死方法 `threadStats`（31 行，零调用且已非 Remote）——`service.js` 4,623 → **4,617**（基线收紧）。`memory-tracking-bounded.test.js` 要求**淘汰调用点**存在。**剩余**：`sessionHandles`（宿主活句柄，需生命周期 seam 而非淘汰，PENDING 里附原因） | 已完成（1 张按设计保留） |
| T24 | 只增不减资源的边界（第 102 轮）：`casefile` 的 `builder-sessions.jsonl` 改为**去重 + 256 KiB 上限压缩**（保留最新 5000 条唯一 id），`log-writers-bounded.test.js` 增加「按性质」的第三条用例盯住这类文件 | 已完成 |
| T23 | 日志上限的机器守卫（第 101 轮）：`scripts/test/log-writers-bounded.test.js` —— 「模块名像日志 + 源码真的写盘」就必须有 `*MAX_BYTES*` 与滚动；另有一条用例盯住纯函数模块（一旦开始写盘就得补上限）。当前 5 个落盘模块全部达标（负向验证过） | 已完成 |
| T22 | 「保存状态」跨包约定加机器守护：`scripts/test/save-status-contract.test.js` 按 `docs/testing/settings-save-status.md` §3 的分类要求每个包的测试存在且覆盖该类必需特征词（负向验证过）。当前 7 个包全部达标——这轮补的是守护不是用例 | 已完成 |
| T21 | 第 95 轮扫描剩余两组：`serviceOf` 升级为跨包规范副本 **`host-service-lookup`**（advisor/next-step/session-rewind 三份，ARCH008 自动锁，负向验证过）；`crc32` 收进 `packages/casefile/test/helpers/crc32.js` | 已完成 |
| T20 | 测试助手去重（第 95 轮全仓扫描）：`findElement`（9 份）、测试版 `waitUntil`（6 份、两变体）收进 `scripts/lib/client-test-runtime.mjs`，15 个测试文件改 import；守卫禁止测试再自带这两个助手。明确**不合并**冒烟脚本的 `waitUntil`（等真实外部效果 vs 等假渲染 flush，语义不同） | 已完成 |
| T19 | 架构地图新鲜度（第 80 轮）：ARCH016 原来只扫 `lib/*.js` 顶层，`lib/core/*.js` 整批绕过检查 —— 改为递归扫描并补上漏登记的 `casefile/core/audit-origin.js`（负向验证过）；§2.1 的 8 个包头按实测重算 | 已完成 |
| T18 | 全仓重复扫描（第 79 轮）：9 组完全相同函数体 → 6 组是已锁规范副本；新增两个规范概念 `locale-flatten`（advisor/btw）与 `message-text`（advisor/next-step），ARCH008 的发现式清单改为**从文档推导**（此前手工登记，两次忘记） | 已完成 |
| T17 | 治理规则自身的完整性：ARCH011 补正反用例；新增元约束「检查器里的每条规则都必须在单测里出现」（负向验证过）。现状 16 条规则 / 21 条用例 | 已完成 |
| T15 | Remote 声明与实现的一致性：ARCH017 要求每个 `declareRemote(类,"名")` 有同名方法 | 已完成 |
| T1 | 架构检查脚本 + 基线棘轮（ARCH001–011）+ 14 个单测 | 已完成 |
| T2 | `scripts/lib/` 共享逻辑：**冒烟失败报告**抽成 `lib/smoke-report.mjs`（8 份 → 1），并由 `test-conventions.test.js` 禁止再定义本地 `fail`。其余同名函数（`browserScript` 7 份、`run` 3 份、`check`/`decodeZstdFrames`/`commandLogDiagnostics` 各 2 份）判定**不抽**（理由见进度第 40 轮） | 已完成 |
| T3 | `lib/web-smoke.mjs`：临时宿主 boot（mkdtemp→profile→workspace→pack/install→spawn→waitForBoot→ego→解析）8 份 1,156 行 + 收尾 8 份 200 行 → 一份。预计 −1,100 行 | 进行中（第 252 轮收口决策：第 243–251 轮已把 profile/browserScript/桌面 CDP/ego-browser 编排/宿主启动/会话日志单源；剩余 pack→install 与失败现场文案按 Deletion Test 判定不再统一，理由见第 252 轮进度） |
| T4 | 7 份 settings-save-status 的对照表：已完成 —— `docs/testing/settings-save-status.md`（状态机 + 断言清单 + 各包差异），并由 `scripts/test/test-conventions.test.js` 保证「7 份都在」且「无 ≥100ms 固定 sleep」 | 已完成 |
| T5 | 扩 `lib/browser-helpers.mjs`：`purgeLoopbackCookies` 3 份、composer 输入、clickByText、dialog 文本、截图 → 一份（§6.3 三条硬约定集中） | 已完成（第 132 轮复核） |
| T6 | `workspace-register.mjs` 增 `seedTestWorkspace()`，替掉 6 处手写 `workspace.json`（现存 realpath/symlink/原子写保护只有 CLI 用到） | 已完成（第 132 轮复核） |
| T7 | gate / gate-all 的 plan、runner、汇总收敛到 `lib/gate-plan.mjs`（两套 stage 循环 + 两套 runner + 两套报告，−500~600 行） | 已完成（157–158 轮：步骤推导 → `scripts/lib/gate-plan.mjs` + 7 条测试；执行侧/结构侧统一到 `required` 一个字段；修掉「无 client 半被误判 MISS」） |
| T8 | 门禁 SSOT：「哪些插件 / 哪些阶段」现在 4 处手工同步且**已经不一致**（CI dry-run 只列 5/8 个插件）；收敛成一份数据，CI verify 直接调 `pnpm verify`；nightly 的 `probe-runtime` 无 `--surface` 会 SKIP 假绿 | 已完成（第 235 轮） |
| T9 | `checkRepo` 单函数 478 行、`build-index` icon 流水线 → 按规则/阶段拆函数，为「函数级体积棘轮」铺路 | 已完成（第 235 轮：checkRepo 484 → 64 行；**函数级体积棘轮已引入**：ARCH018 + 61 条基线，见 ADR 0031） |
| T10 | 补机器检查：① 禁止冒烟脚本重新定义 `fail`（已做，见 T2）；② **每个 `scripts/*.mjs` 必须有入口**（package.json / workflow / import / 文档），做过负向验证；③ **顶层脚本不许互相 import**（共享逻辑走 `scripts/lib/`）。②③ 已接入 `pnpm test`，扫描跳过 `.` 开头的临时探针文件（并发测试会创建） | 已完成 |
| T11 | `automerge-guard.mjs` 头注释与行为一致（已核对：文件头 4–9 行明确写「武装权只在 guard 手里」，代码里有 `armAutoMerge`） | 已完成 |
| T12 | 测试里的固定 sleep：**已收口** —— 6 份 settings-save-status 统一用 `waitUntil` 轮询、btw 面板降级定时器、projects b4-store 两处改轮询。口径：只有「等异步效果发生」的才改，真实超时语义（`deadline.test.js`）与微任务让出（`sleep(5)`）保留 | 已完成 |
| T16 | 源码文本断言整理：**换了个更好的做法** —— 接线契约没有运行期出口时，把字面量收成「词表 + 快照」（projects 审计动作 118 条 / 21 领域已经建好，`test/audit-actions.test.js`），守卫从逐处正则变成一处清单；`pin.test.js` 里与 Remote 快照重复的断言已删。剩余：`service-wiring-guards`（41 处）/ `autoresolve` / `coordinator-wiring` 的逐处正则；区域截取 helper 已在第 250 轮收敛为 `lib-source-region.js`（6 → 2） | 进行中（第 187 轮：`service-wiring-guards` 引入 `expectRegion` 表驱动 helper 并留一组示范，正则/文案未改；剩余逐处正则**随改随换**，不做一次性大改） |
| T13 | 死 Remote 端点清理：**30 → 3**。casefile 删 13 个（actions 都能经 12 个工具触达）、projects 删 3 个真死方法 + 11 条无人调的声明（方法保留，内部仍在用）。剩 3 个是 casefile 的 L3 入口（setAutonomy / autonomyStatus / loopStatus），等 L3 接线后基线条目自动清空 | 已完成（L3 三个待接线） |

## 4.9 已知门禁偏差（`pnpm gate:all` 8/8，三条全部收口）

第 235 轮把它们全修了，根因是**同一个家族**：apply 阶段 deferred chunk 未就绪，`createStore` / `sanitizePrefs` / `createRecallCache` 返回 `undefined` 被当成正常值存下来。修法是「同语义本地兜底 + 惰性代理」，已发布 `advisor@0.6.7` / `session-rewind@0.8.5`。下表是历史留档，**再出现同现象先查 chunk 时序，不要当成新回归**。

| 插件           | 步骤     | 历史现象                                   | 收口                                    |
| -------------- | -------- | ------------------------------------------ | --------------------------------------- |
| advisor        | 桌面回归 | `[data-advisor-receipt]` 从不渲染          | ✅ 0.6.7（本地 store + 命令节点兜底）   |
| session-rewind | 桌面回归 | 24 条：抽屉打不开、设置分节空白、候选恒 0  | ✅ 0.8.5（store / prefs / recall 兜底） |
| session-rewind | web 冒烟 | 2 条：`SMOKE_STATE 缺失`、找不到可回溯会话 | ✅ 0.8.5（同上；现 63 PASS）            |

## 5. 已确认不做的

> 这一节的作用是**阻止复审时重新提议**。每条都写了「为什么不划算」，评审时直接引用。

原理层：

- 不为了「目录整齐」搬文件：移动文件本身不降低复杂度，除非同时消除重复或缩短依赖。
- 不为了减少行数牺牲可读性（不合并语义不同的概念、不压缩成一行）。
- 不在没验证宿主行为的前提下改 client 半的模块形态（见 B-3）。**2026-11-30 更新**：宿主源码已确认
  支持包内动态 chunk（[runtime §24](../runtime/0.2.2-rc.5.md)），但「发布链路 + 首帧时序 + 桌面缓存」
  三件事仍待真机验证，验证通过前照旧不改形态。
- **不为了过 ARCH006 压缩注释**：`pnpm format` 会把压缩的行展开回去（第 90 轮实测两次）。

具体条目（各轮复核后否决，附理由）：

- **`notice` 与 `live` 合一**（第 72 轮）：前者是「每会话最近一条回执」（给 toast/轮询），
  后者是「按子会话缓冲 `llm/stream` 的 text-delta」（给面板流式显示）。生命周期、消费者、失效条件
  都不同，合并只会得到一个名字好听、内部两套语义的模块。
- **`prompts.js` 与 `bounded.js` 合并**（第 72 轮）：两份提示词**零重叠**——一个生成全量上下文的
  旁问提示，一个生成有界上下文的摘要提示。同一功能的两种策略，不是同一份文案的两处拷贝。
- **`threadRowView` 整体抽取 / `threadRowFacts` 抽取**（第 89–90 轮，[ADR 0026](../adr/0026-oversize-file-ratchet-vs-decomposition.md)）：
  `ProjectDetail` 能减 73 行，但模块级函数自带签名/返回/文档，格式化后文件净涨约 18 行，
  被 ARCH006 挡下；同文件已无等价删减可找。
- **把 `isRecord` / `messageOf` / `clip` 这类 1–3 行工具做成规范副本**（第 110 轮扫描）：
  全仓有 20 组短函数重复，其中 17 组已经是规范副本（`fs-atomic` ×8、`paths` ×8、`serviceOf` ×3）；
  剩下的 `isRecord`（4 处）是 `typeof v === "object" && v !== null` 一行逻辑。
  为一行逻辑维护「文档 + N 份逐字节副本 + ARCH008」的仪式，成本高于漂移风险。
- **三个包的 entry meta 字段名统一**（第 93 轮）：`entryId` / `id` / `trashKey` 描述的是**三种不同记录**
  （会话包 / 文件操作清单 / 工件），改名要迁移已落盘数据，收益只是形式整齐。
- **审计记录字段改名迁移**（[ADR 0027](../adr/0027-audit-record-envelope.md)）：审计是取证面，
  迁移脚本出错就是销毁证据；改为「最小信封」约定（`action` + 时间戳）。
- **7 份 `waitForBoot` 的失败语义合并**（第 75 轮）：7 份的失败判定各不相同（看 `error:` 并抛错 /
  看 `did not activate` 且返回 port 0 / 数 `activationFailures`），且这些脚本**在 CI 里跑不到**——
  「改了就没人能验证」。只抽了真正逐字相同的启动地址正则。
- **`projects` 的 `sessionHandles` 淘汰**（第 106 轮）：它存的是**宿主活句柄**，淘汰仍在使用的句柄
  会打断协调者流程，比内存增长严重。需要的是「会话真正结束」的生命周期 seam，宿主目前没有。

- **`session-delete/lib/operations.js`（1,200 行）再拆**（第 162 轮评估）：它是这个包的**组合根**——
  `capability.js` / `refs.js` / `plan.js` / `trash.js` / `restore.js` / `recovery.js` / `receipts.js` /
  `batch.js` 等 22 个模块都在这里被装配成一组「破坏性会话操作」，并承载**能力刷新 + 引用适配器原地重建**
  这条贯穿式不变量（`refreshHost()` 的签名比较与 `refs.length = 0; refs.push(...)` 是它的核心复杂度）。
  把这层再拆开，等于把「谁在什么时机重建引用」散到多个文件——**复杂度会扩散到所有调用方**，
  正是 Deletion Test 要拦的情形。它也在 ARCH006 的 2,000 行上限之内。

- **B-1 共享运行时包（`@kangyishuai/dsh-plugin-kit`）**（2026-11-30 定案）：7 个跨包概念、约 30 处副本，
  而 ARCH008 已把「漂移」变成红灯；建包会让 8 个发布包引入**发布依赖矩阵**（宿主注入 vs npm 依赖），
  与「无构建」（[ADR 0001](../adr/0001-plain-js-with-jsdoc.md)）冲突。收益（少抄 30 处）远小于成本。
- **B-5 `artifacts` 审计额外落盘**（2026-11-30 定案）：[ADR 0002](../adr/0002-destructive-operations.md) §4
  规定的留痕机制就是 `ctx.logger`，[ADR 0027](../adr/0027-audit-record-envelope.md) 又确认「最小信封」已达标。
  落盘的增量价值只在「宿主日志被轮转/清掉后仍能取证」——**为假设需求加一套 JSONL + 滚动 + 上限**是过度设计。
  真出现取证需求时照抄 `session-rewind` 的 `audit.js` 即可。
- **T9 `checkRepo`（498 行）表驱动化 / 拆文件**（2026-11-30 评估）：498 行里是**25 组互不相同的规则**
  （图片 magic bytes、`settings.section` order 并列、cordis id 唯一性、索引登记、`types/*.d.ts` 等），
  没有可抽的重复块（逐块检查后重复逻辑 < 100 行）。表驱动化会把「读得懂的 if」变成「要查表的 DSL」，
  违背「不为形式统一牺牲可读性」；拆文件只把「一堆检查」变成「一堆模块 + 一张目录」。
  **判据**：等规则数翻倍（比如 > 40 条）或出现第一组真正重复的规则时再评估。
- **B-8 显示格式统一（2026-12-03 结论翻转）**：2026-11-30 曾判定「三种语义不可合并」而部分否决，
  第 235 轮改为**统一**（[ADR 0032](../adr/0032-display-format-unification.md)）——「未知 vs 零」「KiB vs KB」
  放进程序代码里是语义差，放到给人看的列表行里只是噪音；现在单位/精度/非法值只有一份规格，
  8 份副本由 `scripts/test/format-canonical.test.js` 逐样本锁死。此条保留用于复盘判断依据的变化。
- **P7 `ProjectDetail`（7,239 行单函数）组件化 / B-7 棘轮冲突**（2026-11-30 定案，2026-12-03 收口）：
  当初的顾虑是「任何组件化都会让 `client.js` 净涨」。B-3 实验验证了宿主能按需加载包内 chunk 后，
  走 [ADR 0030](../adr/0030-client-half-chunk-split.md) 的路线把 `ProjectDetail` 拆成 17 片 chunk
  （外加上下文式 Hook 与两片纯渲染/表单 chunk），`client.js` 现在只剩装配层（6,591 → 5,381 行），
  **不需要任何一次性基线调整**。

> 拆壳类任务（N3 / D4 / C4）已于第 142–153 轮完成，判据沉淀在 [ADR 0028](../adr/0028-module-extraction-criteria.md)。
