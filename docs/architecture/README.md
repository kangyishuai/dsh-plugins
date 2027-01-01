# 架构：地图、规则与治理

> 这份目录回答三个问题：**这个仓库由什么组成**（地图）、**什么不许做**（规则）、**正在往哪走**（任务池与轮次记录）。
>
> 规则不是口号：能机器判定的一律写进 [`scripts/check-architecture.mjs`](../../scripts/check-architecture.mjs)，
> 在 `pnpm verify`（= CI 的 verify）里跑。改架构规则的唯一方式是改这个脚本 + 更新本文。

| 文档                                                 | 内容                                                              |
| ---------------------------------------------------- | ----------------------------------------------------------------- |
| 本文件                                               | 组成地图、模块边界、依赖方向、机器可执行的规则                    |
| [cross-cutting.md](cross-cutting.md)                 | 跨包横切概念的**唯一规格**（数据根解析 / 原子写等），带锁定代码块 |
| [tasks.md](tasks.md)                                 | 当前任务、既定决策、文件体积复核与历史条目索引                    |
| [progress.md](progress.md)                           | 轮次记录：每轮做了什么、验证了什么、下一步                        |
| [../adr/](../adr/README.md)                          | 架构决策记录：为什么是这样                                        |
| [../plugin-conventions.md](../plugin-conventions.md) | 插件包结构 / 命名 / UI 约定（打包层面的硬规则）                   |

---

## 1. 组成地图

```
packages/<plugin>/            8 个独立发布的 npm 包，彼此零依赖
  lib/index.js                host 半入口（Cordis 插件类），只导出 service 类
  lib/service.js              host 半接线层：Remote 声明 + 工具注册 + 编排
  lib/<domain>.js             host 半领域模块（纯逻辑、可单测、不 import 宿主 RPC 之外的东西）
  lib/paths.js                路径与数据根解析（跨包规范副本，见 cross-cutting.md）
  lib/fs-atomic.js            原子写原语（跨包规范副本，见 cross-cutting.md）
  lib/client.js               client 半：浏览器 classic script（window.__ModuleLoader__.load）；装载 chunk 走 loadClientChunk（跨包规范副本）
  lib/client.<name>.js        可选 chunk（ADR 0030；只有被 loadClientChunk 声明才会加载）
  locale/{en,zh}.json         界面文案
  cordis.patch.yml            宿主接线（bundle patch）
  test/*.test.js              node --test，一个包一个套件
scripts/                      仓库级工具链（门禁、冒烟、检查、发版）
  lib/                        脚本之间共享的小模块（repo / browser-helpers / smoke-failure …）
  test/                       工具链自己的单测
docs/                         公开文档（约定、运行时勘察、ADR、测试清单、架构）
templates/plugin/             `pnpm new` 的脚手架（新插件必须从它生成）
types/                        宿主类型声明的**手写**子集（只写已验证成员）
```

每个包都是「一个宿主插件 = host 半 + client 半」：

```
       浏览器（client 半）                          Node（host 半）
  lib/client.js  ── rpc.call("/api", "<svc>/<method>") ──▶  lib/service.js  (@Remote 方法)
        ▲                                                        │
        └──────────────── Remote 返回值 ─────────────────────────┘
                                                                  ▼
                                                     lib/<domain>.js（纯逻辑）
                                                                  ▼
                                                     lib/paths.js → 数据根 → 磁盘
```

**两半之间唯一的通道是 Remote 线缆**：client 半不能 import host 半的任何东西，反之亦然
（host 半不 import client.js，也不 import client 专属宿主包）。这条边界是 `ARCH003`/`ARCH004` 强制的。

## 2. 依赖方向（每个包内部）

```
index.js ──▶ service.js ──▶ <domain>.js ──▶ paths.js / node: 内置模块
   │             │
   │             └──▶ 宿主 seam（@deepseek-ai/dsh-*，运行时由宿主提供，不进 dependencies）
   └── 只导出，不 import 包内任何模块
```

- **入口是叶子**：任何模块都不许 `import "./index.js"`（`ARCH004`）。
- **接线层唯一**：只有 `index.js` 可以 import `service.js`；domain 模块反向 import 接线层就是分层倒置（`ARCH005`）。
- **包之间零依赖**：包与包不许互相 import，也不许第三方运行时依赖（`ARCH001`/`ARCH002`）。
  这条不是洁癖：插件从 profile 里单独加载，跨包引用会让「只装一个插件」直接坏掉。

## 2.1 各包的分层模块清单（2026-12-01 校准）

行数是机械读数（`pnpm verify` 里的 `docs-module-inventory` 守卫会核对磁盘，漂了会红）；
做「还能不能再加东西」的判断前，先看 [ADR 0026](../adr/0026-oversize-file-ratchet-vs-decomposition.md) 与 [当前体积基线](../../scripts/architecture-baseline.json)。

这一节是给并行 agent 的「新增功能该放哪」速查表：**先找领域模块，找不到再考虑新建**。
行数是本轮的实测值（会漂移，以代码为准）；`service.js` 只做 Remote 转发与跨领域编排；
`client.js` 是 classic script 入口，非首帧功能按 [ADR 0030](../adr/0030-client-half-chunk-split.md) 拆分。ARCH016 校验领域模块清单。

### advisor（29 个领域模块 / 6648 行）

| 36 | `format.js` | **可读性格式化**：成本行的 token 数（K/M/B/T 四档，999.5 进位；与 `format-canonical` 规格一致，见 ADR 0032） |
| 148 | `command-handler.js` | **`/advisor` 命令处理**：子命令解析 → 改设置 / 跑顾问 / 出报告 / 体检 → 拼回执（依赖显式注入） |
| 736 | `private-storage.js` | **私有存储守卫（异步）**：`<dataRoot>/advisor` 0700 / 文件 0600、`advisor.settings.json` 0600、激活迁移（含滚动 `.1` / 临时残留）、读写符号链接与越界 fail-closed、并发 mkdir EEXIST 复核、硬链接迁移跳过/写入拒绝；service 构造时激活，所有私有读写共用 |
`service.js` · `run-advisor.js` · `decisions.js` · `settings.js` · `private-storage.js` · `ledger.js` · `prompt.js` · `call.js` · `transcript.js` · `guard.js` · `catalog.js` · `tool-schema.js` · `redact.js` · `anchors.js` · `command-text.js` · `route.js` · `budget.js` · `messages.js` · `verifier.js` · `adoption.js` · `deadline.js` · `money.js` · `twopass.js` · `tool-result.js` · `day.js` · `trace.js` · `abort-reason.js`

**client 半的 chunk（ADR 0030）**：`client.advisor-settings.js`（设置分节：模型/路由/预算/追踪/范围，1706 行；`createAdvisorSettings(deps)`，client 侧经 `AdvisorSettingsLazy` 惰性挂载）
| 565 | `client.advisor-fields.js`（chunk） | **设置字段原语**：`group`/`subgroup` 分组壳、`fieldShell` 字段壳、数字/开关/下拉/模型/强度控件渲染器；`createAdvisorFields(deps)` → `buildAdvisorFields(env)`（env 每帧注入，ADR 0030 Stage 5b） |
| — **新增** | `client.advisor-model.js`（chunk） | **数据模型层**：RPC 返回值归一化与解释、设置草稿比较合并、金额/计数格式化、路由与回执解析（49 个纯函数）；`createAdvisorModel()` → `buildAdvisorModel(deps)`，client 侧用运行时解析的函数表（deferredChunkTable） |

### artifacts（14 个领域模块 / 4933 行）

| 109 | `artifact-types.js` | **共享内核**：`ArtifactError` + 全部结构 typedef + 类型常量（零依赖，纯函数层与有状态层都只 import 它） |
| 404 | `artifact-meta.js` | **纯函数层**：类型/扩展名/MIME 判定、meta 规整、字节统计、归属、筛选、写入载荷解码（不碰任何状态） |
| 281 | `encrypted-share.js` | **加密分享（v0.3）**：AES-256-GCM + PBKDF2 封装、自包含 HTML 生成、解密失败统一文案（不区分口令错/被篡改） |
| 106 | `annotations.js` | **批注（v0.3）**：单条 ≤500 字 / 单工件 ≤100 条的纯逻辑（归一、追加、删除、摘要）；存储由 store 读写 `notes.json`（损坏不覆盖） |
| 259 | `version-diff.js` | **版本差异（v0.3）**：行级有界 diff —— 公共前后缀裁剪 + 中间段 LCS + 上下文 hunks；纯函数，超限显式 `truncated` |
| 268 | `artifact-storage-io.js` | **受守卫存储适配层**：把 `meta.json` / `notes.json` / `vN.<ext>` 布局映射到 private-storage 的两个信任区域；0600 原子写、独占发布、守卫读取/搬移/删除（不直接 import node:fs）；library/tool 共用的安全错误映射 |
| 1017 | `private-storage.js` | **私有存储守卫（异步）**：`artifacts/` 与 `artifacts-trash/` 目录 0700、已知文件 0600、按已知文件布局识别条目并激活迁移、不可读未知目录跳过、词法+canonical 危险根防线、逐段 lstat 拒绝 symlink/越界、硬链接跳过/写入拒绝、删除/搬移不跟随 |
`store.js` · `library.js` · `version-diff.js` · `annotations.js` · `encrypted-share.js` · `tool.js` · `service.js` · `cover.js` · `route.js` · `audit.js` · `artifact-storage-io.js` · `private-storage.js`

**client 半的 chunk（ADR 0030）**：`client.library.js`（674 行，工件库视图：列表/搜索/类型筛选/回收站浮层；空态区分「搜索无结果 / 还没有工件」、回收站空态带引导（0.6.0）；`createLibraryView(deps)` → `ArtifactLibrary`，只在用户打开页签时渲染，chunk 未就绪返回 null）

### btw（19 个领域模块 / 3712 行）

`markdown.js` · `handle.js` · `service.js` · `threads.js` · `subagent.js` · `bounded.js` · `settings.js` · `private-storage.js` · `live.js` · `messages.js` · `notice.js` · `history.js` · `cost-hint.js` · `prompts.js` · `followup-queue.js` · `format.js` · `limits.js` · `badge.js` · `config.js`

**client 半的 chunk（ADR 0030）**：`client.btw-body.js`（911 行，旁白面板主体 `BtwBody`：答案渲染 / 草稿同步 / 工具栏 / 折叠；`createBtwBody(deps)` → `buildBtwBody(env)`，env 每次 apply 注入）

### casefile（36 个领域模块 / 9764 行）

| 行数 | 模块                       | 职责                                                                                                                           |
| ---- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1075 | `tools.js`                 | tools.js：模型可调用的 12 个 casefile 工具                                                                                     |
| 765  | `actions.js`               | actions.js：casefile 的全部业务动作（纯 Node，不 import 宿主包，可单测）                                                       |
| 244  | `obligation-actions.js`    | **义务与检查**：增改、检查记录、关闭/重开闸门、陈旧刷新（原 actions.js 里 200 行）                                             |
| 639  | `private-storage.js`       | **私有存储守卫（同步）**：数据根 0700 / 文件 0600、旧数据迁移、读写符号链接 fail-closed、硬链接跳过/写入拒绝；所有读写入口共用 |
| 439  | `core/store.js`            | core/store.js：项目文件的读写、版本守卫、审计。纯 Node，可单测                                                                 |
| 99   | `core/records.js`          | **项目内 JSONL 记录**：文件表是唯一权威 + 同一 id 后者胜（文件仍 append-only）                                                 |
| 37   | `core/errors.js`           | **两种错误类型**（存储层 `CaseStoreError` / 业务层 `CasefileActionError`）的唯一定义处                                         |
| 255  | `core/projects.js`         | **项目库**：建/读/改/归档 + 列表 + 「最近打开」（写入原子、更新走锁、列表可降级）                                              |
| 136  | `core/builder-sessions.js` | **builder 会话索引**：集合语义（重复不记账）+ 按字节压缩 + 与读取同一套坏行容错                                                |
| 93   | `core/audit-store.js`      | **审计落盘**：项目内 / 数据根级 `audit.jsonl` 的唯一读写处（两种读法原本各抄一份）                                             |
| 320  | `core/trash.js`            | **项目回收站**：搬迁/列表/恢复/彻底删除 + 条目名与路径的唯一生成处（不认识的条目保留并计数）                                   |
| 743  | `service.js`               | service.js：casefile 的 Host 半。**薄桥接**：数据根解析 + Remote 声明 + 工具注册                                               |
| 614  | `autonomy-actions.js`      | **自主度 / 构建者 / 构建循环**：把「案子推进到下一步」的自动化编排                                                             |
| 511  | `core/report.js`           | core/report.js：覆盖率、关闭闸门与报告渲染。纯 Node，可单测                                                                    |
| 487  | `core/checks.js`           | core/checks.js：build / cli 两类 checker。纯 Node；命令执行通过注入的 runner，便于单测                                         |
| 445  | `core/model.js`            | core/model.js：实体构造、校验与常量。纯 Node，不 import 任何宿主包（可脱离 DSH 单测）                                          |
| 338  | `spec-actions.js`          | **规格包 / 报告 / 打包 / 外部报告摄入**：把案子导出成可交付物，或把外部报告读进案子                                            |
| 309  | `core/brief.js`            | core/brief.js：规格包（SpecPack）生成、脱敏与 Markdown 渲染。纯 Node，可单测                                                   |
| 219  | `core/ingest.js`           | core/ingest.js：外部 agent 产出报告的**通用摄入契约**                                                                          |
| 206  | `core/runs.js`             | core/runs.js：构建/验收运行记录与循环停止条件。纯 Node，可单测                                                                 |
| 202  | `trash-actions.js`         | **回收站**：把案子移入回收站（可还原）、列出、还原、彻底清空                                                                   |
| 187  | `core/png.js`              | core/png.js：极简 PNG 解码 + 像素比对。纯 Node（node:zlib），不引第三方依赖                                                    |
| 183  | `core/login-wait.js`       | core/login-wait.js：等用户完成登录（轮询 CDP 页面就绪条件）                                                                    |
| 138  | `core/autonomy.js`         | core/autonomy.js：自主性阶梯（L0–L3）的解锁与预算判定                                                                          |
| 141  | `core/bundle.js`           | core/bundle.js：机器可读的「证据包」——给另一个 agent 读，也给自己复盘                                                          |
| 131  | `core/digest.js`           | core/digest.js：内容寻址。纯 Node，可单测                                                                                      |
| 117  | `core/manifest.js`         | core/manifest.js：REA 能力清单与契约测试用的纯逻辑                                                                             |
| 115  | `core/app-bundle.js`       | core/app-bundle.js：macOS .app 的一屏摘要（勘察第一跳）                                                                        |
| 111  | `core/ingest-craft.js`     | core/ingest-craft.js：把 Craft Anything 的报告映射成 casefile 的通用摄入契约                                                   |
| 95   | `core/attestation.js`      | core/attestation.js：净室 attestation —— 记录「builder 到底收到了什么、被要求了什么」                                          |
| 87   | `tool-handlers.js`         | 工具动作表：tools.js 的每个工具靠这张表拿到实现                                                                                |
| 20   | `core/audit-origin.js`     | core/audit-origin.js：审计记录的「来源」归一（谁发起：模型/命令/开关），纯 Node                                                |
| 80   | `core/overview.js`         | core/overview.js：跨项目总览（只读聚合）。纯 Node，可单测                                                                      |
| 79   | `core/closure.js`          | core/closure.js：证据闭包的**策略原语**（ADR 0024 的「结论必须有时效」）                                                       |
| 66   | `core/provenance.js`       | core/provenance.js：把"当时用的哪套工具"锚进项目                                                                               |
| 38   | `tool-schema.js`           | tool-schema.js：工具输出的公共 schema 与渲染器                                                                                 |

**client 半的 chunk（ADR 0030）**：`client.cf-panel.js`（1074 行，案卷面板 `CasefilePanel` 等；`createCasefilePanel(deps)` 返回 `{ CasefilePanel, CasefileIcon }`，client 侧惰性构建）

### next-step（25 个领域模块 / 5909 行）

`service.js` · `session-view.js` · `diagnostics.js` · `card-pipeline.js` · `reasons.js` · `prompt.js` · `report.js` · `events.js` · `generation-recovery.js` · `settings.js` · `private-storage.js` · `followup.js` · `card-data.js` · `inflight.js` · `build-info.js` · `generate-status.js` · `projection.js` · `gates.js` · `scheme.js` · `generation-budget.js` · `session-records.js` · `turn-dispatch.js` · `abort-reason.js` · `write-plan.js` · `queue-gate.js`

**client 半的 chunk（ADR 0030）**：`client.ns-views.js`（1643 行，下一步 UI：决策卡 NextStepTail / 幽灵卡 NextStepGhost / 设置分节 NextStepSettings / 诊断文本；`createNsViews(deps)`，client 侧保留同名转发包装）

### projects（69 个领域模块 / 21619 行）

| 行数       | 模块                                    | 职责                                                                                                                                                                                                                                                                                                                                               |
| ---------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4410       | `service.js`                            | host 半的 Typert Remote Service：项目 CRUD、会话归属、上下文注入的挂载点                                                                                                                                                                                                                                                                           |
| 44         | `actions.js`                            | **动作词表的唯一权威**：危险动作全集 + 可预授权子集 + 文件夹闸门子集（申请面/执行面共用，含安全不变量）                                                                                                                                                                                                                                            |
| 639        | `projects-model.js`                     | **元数据模型层（纯函数）**：校验、归一、策略/视图/线程/通知/预算/规则/提醒/例程/路由的形状定义、`normalize()`、`newProjectId()`                                                                                                                                                                                                                    |
| 134        | `project-content.js`                    | **项目内容**：`instructions.md` / `MEMORY.md` / 审计尾巴的读写（含只读视图与字符上限）                                                                                                                                                                                                                                                             |
| 23         | `message-text.js`                       | **消息 → 纯文本**的唯一读数器（原 `overview.assistantText` / `service.extractText` 两份同体副本）                                                                                                                                                                                                                                                  |
| 1216       | `store.js`                              | 项目仓储：元数据的唯一真源（load/save/隔离/destroy 全部经私有存储守卫）                                                                                                                                                                                                                                                                            |
| 1487       | `private-storage.js`                    | **私有存储守卫（同步）**：projects 数据根 0700 / 插件文件 0600、旧数据迁移（root/workspaces/项目/回收站，支持旧/自定义/Unicode id）、读写符号链接与越界 fail-closed、硬链接迁移跳过/写入拒绝、workspace 用户文件不递归 chmod、危险根拒绝；回收站条目/键名与 `isSafeTrashEntryId` 同口径（≤255 UTF-16/UTF-8、拒绝 `..` 子串），识别 hash 条目并收紧 |
| 128        | `project-template-io.js`                | **项目模板落盘**：folderless 项目写私有根（0700/0600、wx 独占），绑定用户目录保持原 mkdir/writeFileSync 语义、不 chmod 用户目录                                                                                                                                                                                                                    |
| 878        | `execute.js`                            | 危险动作的「执行分支」：从 service 抽出，好处是**不依赖宿主包**，可以在单测里直接驱动                                                                                                                                                                                                                                                              |
| 826        | `routine-engine.js`                     | **Routine（定时任务）引擎**：把「六档频率」的项目 routine 映射成宿主的 `schedule`，并负责执行                                                                                                                                                                                                                                                      |
| 638        | `overview.js`                           | Overview 状态机：纯函数、零 I/O                                                                                                                                                                                                                                                                                                                    |
| 461        | `executor.js`                           | 危险动作执行器：闸门与命令计划。纯函数、零 I/O                                                                                                                                                                                                                                                                                                     |
| 186        | `merge-flow.js`                         | **合并判定内核**：读 PR / 允许合并方式 / 判据 / mergeable 有界重试；UI 按钮与审批执行共用（授权前置仍各自拥有）                                                                                                                                                                                                                                    |
| 137        | `client.interaction.js`（chunk）        | **client 半的交互期辅助**：弹层焦点查询 / Esc·Tab 键盘陷阱 / tabs 方向键 / 例程删除影响面文案；由 `client.js` 用 `require.async` 装载（ADR 0030，只搬首帧之外的东西）                                                                                                                                                                              |
| 511        | `client.new-project.js`（chunk）        | **新建项目弹窗组件**：两步（从零开始 / 已有文件夹）→ 目录与仓库上限 → 提交；依赖经 `createNewProjectModal(deps)` 注入（ADR 0030 Stage 2）                                                                                                                                                                                                          |
| 360        | `client.memory.js`（chunk）             | **记忆面板**：碎片列表（新增/预览/逐条忘掉）+ 指令编辑与追加 + 索引；`createMemoryViews(deps)` 构造两个组件（ADR 0030 Stage 3）                                                                                                                                                                                                                    |
| 1211       | `client.panel.js`（chunk）              | **侧栏主面板**：项目列表/分组/搜索、新建入口、回收站入口、行菜单与删除确认；`createProjectsPanel(deps)` 注入模块级工具与兄弟组件（ADR 0030 Stage 3b）                                                                                                                                                                                              |
| 949        | `client.settings-card.js`（chunk）      | **项目设置卡**：授权卡 / 线程默认模型 / 从会话开线程 / @ 源状态（通用·记忆·环境三区混装，按 pane 隐藏）；`createB3ContextCard(deps)` 注入（ADR 0030 Stage 3c）                                                                                                                                                                                     |
| — **新增** | `client.projects-settings.js`（chunk）  | **设置分节 `ProjectsSettings`**（1647 行）：设置页「项目」分节的字段与危险操作开关；`createProjectsSettings(deps)`，client 侧惰性构建（ADR 0030 Stage 6b）                                                                                                                                                                                         |
| 1313       | `client.views.js`（chunk）              | **库视图 + 例程视图**：文件面/产物面/记忆面（含 partial 与截断提示）；六档频率 + Run now + History + 成本提示 + 提醒；`createViews(deps)` 一次构造两个组件（ADR 0030 Stage 3d）                                                                                                                                                                    |
| 986        | `client.misc.js`（chunk）               | **零散视图与浮层**：产物查看器 / 提醒面板 / 回收站面板 / 通知浮层 / 线程重命名；`createMisc(deps)` 构造五个组件，经 `ensureMisc()` 惰性注入给其它 chunk（ADR 0030 Stage 3e）                                                                                                                                                                       |
| 508        | `client.artifact-view.js`（chunk）      | **产物内容查看器**：Markdown 块解析 / 块渲染 / 产物缩略卡 / 进度环（425 行从 `client.js` 搬出）；`createArtifactView(deps)` 返回四个纯渲染函数，主文件惰性代理（ADR 0030 Stage 4j）                                                                                                                                                                |
| 570        | `client.b3-views.js`（chunk）           | **B3 第二批 UI**：会话菜单归属项 / 例程删除确认框 / 权限收窄卡 / 危险开关 / 例程草稿与统计（约 500 行从 `client.js` 搬出）；`createB3Views(deps)` 返回函数表，主文件惰性代理 + 槽位包装 `useChunkReady()`（ADR 0030 Stage 6c）                                                                                                                     |
| 1696       | `client.thread-row.js`（chunk）         | **线程行渲染**：一条线程的整行（状态点 / 标题 / 副标题 / 动作条 / PR 卡 / 补丁面板），1,599 行从 `ProjectDetail` 里搬出；`createThreadRowView(deps)` + 每次渲染传 `ctx`（ADR 0030 Stage 4a）                                                                                                                                                       |
| 599        | `client.project-body.js`（chunk）       | **详情页 tab 内容**：线程列表 / 库 / 例程 / 视图 / 协调者等按 tab 分发（530 行从 `ProjectDetail` 里搬出）；`createProjectBody(deps)` + 每次渲染传 `ctx`（ADR 0030 Stage 4b）                                                                                                                                                                       |
| 667        | `client.detail-coordinator.js`（chunk） | **详情页协调者与线程状态**：发送/重启协调者、steer、模型选择、Create PR、自动修复、目录提交等 state 与回调（524 行 → 自定义 hook `useDetailCoordinator(ctx)`；chunk 就绪前详情页给占位以保证 hooks 顺序，ADR 0030 Stage 4c）                                                                                                                       |
| 664        | `client.detail-overview.js`（chunk）    | **详情页 Overview 交互状态**：药丸过滤 / 分组折叠 / 组内轮播 / 视图可见性 / 命令面板 / 右栏抽屉（504 行 → 自定义 hook `useDetailOverview(ctx)`；与 4c 同款的就绪门禁，ADR 0030 Stage 4d）                                                                                                                                                          |
| 907        | `client.project-rail.js`（chunk）       | **详情页右栏**：指令 / 记忆 / 上下文三段（值行 + 右侧小动作）+ 模板/预算/目录/提醒/库入口 RailSection（816 行从 `ProjectDetail` 里搬出）；`createProjectRail(deps)` + 每帧 `ctx`（ADR 0030 Stage 4e）                                                                                                                                              |
| 395        | `client.project-overlays.js`（chunk）   | **详情页覆盖层**：右栏值行编辑器（目录 / 指令 / 记忆）+ 删除确认 / 清空确认（324 行从 `ProjectDetail` 里搬出，chunk 返回数组由 client `...overlayElements` 摊平）；`createProjectOverlays(deps)` + 每帧 `ctx`（ADR 0030 Stage 4f）                                                                                                                 |
| 395        | `client.project-header.js`（chunk）     | **详情页头部区**：返回 / 标题 / 收藏 / ⋯ 菜单 / 下一步 / 协调者区（329 行从 `ProjectDetail` 里搬出，返回数组由 client `...headerElements` 摊平）；`createProjectHeader(deps)` + 每帧 `ctx`（ADR 0030 Stage 4g）                                                                                                                                    |
| 1795       | `client.project-main.js`（chunk）       | **详情页主内容容器**：页签条 + tabpanel + 窄窗切换 + composer + 右栏挂载位（1,677 行从 `ProjectDetail` 里搬出）；`createProjectMain(deps)` + 每帧 `ctx`（含上游 chunk 产出的 `rail` / `body`）（ADR 0030 Stage 4h）                                                                                                                                |
| 859        | `client.detail-core.js`（chunk）        | **详情页核心状态与回调**：页签 / 数据加载 / 草稿 / 路线 / 删除 / 授权 / 清理 / 回收站 / 目录编辑（721 行 → 自定义 hook `useDetailCore(ctx)`；必须是三个 detail hook 里**最先**运行的那个，ADR 0030 Stage 4i）                                                                                                                                      |
| 451        | `pr-flow.js`                            | **PR 生命周期**：开 PR / 合并 PR 的编排（决策 → 执行 → 写回线程状态）                                                                                                                                                                                                                                                                              |
| 397        | `routines.js`                           | F36 Routines：把「六档频率」翻译成宿主 `schedule` 的 timing                                                                                                                                                                                                                                                                                        |
| 331        | `reminders.js`                          | F30 提醒（双模式）：timer（本机计时，免费）与 schedule（宿主定时任务，会跑模型）                                                                                                                                                                                                                                                                   |
| 326        | `thread-provisioning.js`                | **线程 / 协调者创建**：把「建会话 + 隔离 worktree + 应用 preset + 挂上下文」收成两个入口                                                                                                                                                                                                                                                           |
| 535        | `project-trash.js`                      | **项目回收站**：看（listTrash）/ 清单条（deleteTrashEntry）/ 还原（restoreTrash，预检嵌套 content 并回滚）/ 按保留期清；hash/名字解析为空条目经守卫从 manifest 取 project.id（全部经私有存储守卫，符号链接 fail-closed）                                                                                                                           |
| 302        | `tools.js`                              | 协调器工具篮子：定义与执行映射                                                                                                                                                                                                                                                                                                                     |
| 298        | `thread.js`                             | 建「隔离线程」：先建 worktree，再建会话（cwd 建后不可变，顺序不能反），最后落归属记录                                                                                                                                                                                                                                                              |
| 329        | `project-deletion.js`                   | **删除项目**：影响面预览 + 事务化进回收站（manifest 先写 → 搬内容 → 改 manifest → 删记录，失败回滚；全部经私有存储守卫）                                                                                                                                                                                                                           |
| 283        | `schedules.js`                          | 宿主定时任务（`ctx.schedule`）与项目生命周期的**对账**（审计 AUD-PROJ-02）                                                                                                                                                                                                                                                                         |
| 248        | `memory.js`                             | 项目记忆的写入逻辑：纯函数、零 I/O，方便单测；真正的写盘在 service 里                                                                                                                                                                                                                                                                              |
| 243        | `approvals.js`                          | 待审批队列：追加 / 分页 / 占位（claim）/ 过期收回 / 决议 / 已执行                                                                                                                                                                                                                                                                                  |
| 243        | `wake.js`                               | wake 信封：纯函数、零 I/O                                                                                                                                                                                                                                                                                                                          |
| 239        | `permission-narrow.js`                  | F52 权限**收窄**开关：把宿主 `permissionPresets` 的 {sandbox, approval} 组合翻译成人话                                                                                                                                                                                                                                                             |
| 226        | `preset-application.js`                 | **Preset 应用**：把「权限/工具/模型」预设真正作用到会话句柄上，并记录应用结果                                                                                                                                                                                                                                                                      |
| 223        | `write-paths.js`                        | 面板写路径的「核心」：发一句话 / steering / 换模型 / 开 PR                                                                                                                                                                                                                                                                                         |
| 222        | `coordinator-wake.js`                   | **协调者唤醒**：判定链（步数预算→并发闸→唤醒闸）+ 信封构造 + 限频留痕 + 重启对账                                                                                                                                                                                                                                                                   |
| 630        | `library-view.js`                       | **库视图**（`libraryView`）：文件面 / 产物面 / 记忆面只读视图；直接候选失败后惰性查现有会话（`sessionController.list`），仍仅经 `scopeOf` 授权                                                                                                                                                                                                     |
| 334        | `memory-store.js`                       | F37/F3：记忆碎片的磁盘读写（**根目录可注入**，service 与测试共用同一套实现；读写/原子索引/回滚/删除全部经私有存储守卫）                                                                                                                                                                                                                            |
| 195        | `observability.js`                      | 可观测（规格 §7.7.3）：从**持久会话事件**推导「这一步花了什么、改了什么」                                                                                                                                                                                                                                                                          |
| 191        | `worktree.js`                           | worktree 隔离的纯逻辑：命名、命令计划、判据。**不做 I/O**——                                                                                                                                                                                                                                                                                        |
| 189        | `budget.js`                             | 项目预算闸：纯函数、零 I/O                                                                                                                                                                                                                                                                                                                         |
| 182        | `automation.js`                         | **后台自动化**：auto-resolve / auto-retry / PR 轮询 / 提醒 arm 的启停与扫描（定时器纪律集中在一处）                                                                                                                                                                                                                                                |
| 190        | `autopr.js`                             | auto PR：档位决策与幂等。纯函数、零 I/O                                                                                                                                                                                                                                                                                                            |
| 171        | `pr-poll-runner.js`                     | **PR 轮询的一次性遍历**：按项目 → 按仓库分组跑 `gh pr list`，把 CI 状态写回线程                                                                                                                                                                                                                                                                    |
| 164        | `library.js`                            | F33/F34/U15：Library 的纯逻辑层（不碰宿主服务，便于单测）                                                                                                                                                                                                                                                                                          |
| 163        | `context.js`                            | 项目级上下文的渲染：纯函数，便于单测                                                                                                                                                                                                                                                                                                               |
| 156        | `pr-poll.js`                            | F21 auto-fix / PR 状态轮询：纯函数、零 I/O                                                                                                                                                                                                                                                                                                         |
| 155        | `routing.js`                            | 路由：规则优先、模型兜底。纯函数、零 I/O                                                                                                                                                                                                                                                                                                           |
| 154        | `branch-cleanup.js`                     | **分支/worktree 清理**：合并之后回收「我们自己的」分支                                                                                                                                                                                                                                                                                             |
| 141        | `settings.js`                           | 规格 §7.5 行 5a：模型可以申请「改本插件自己的配置」，但**不能**改安全约束本身                                                                                                                                                                                                                                                                      |
| 135        | `github.js`                             | F4：GitHub 连接检查。宿主没有 GitHub App 授权面，所以「连接检查」只能做**只读**的                                                                                                                                                                                                                                                                  |
| 123        | `reminder-timers.js`                    | **提醒的定时器生命周期**：把「到点要发生的事」挂成宿主进程内的 timer，并负责到点写回                                                                                                                                                                                                                                                               |
| 121        | `folder-auth.js`                        | F55 / U20：本地文件夹授权卡的三键语义                                                                                                                                                                                                                                                                                                              |
| 114        | `approval-view.js`                      | 危险动作审批卡片要展示的「影响面」投影（审计 AUD-PROJ-07）                                                                                                                                                                                                                                                                                         |
| 114        | `git-push.js`                           | 推送类危险动作的纯逻辑：命令形状 + 硬前提判定（规格 §7.5 行 1 / 行 2）                                                                                                                                                                                                                                                                             |
| 113        | `template.js`                           | 一键建项目模板（规格 §7.7.6）：决定"要写哪些文件、写什么"，写盘由 service 做                                                                                                                                                                                                                                                                       |
| 112        | `attach.js`                             | 把一个已归属项目的会话接上项目上下文                                                                                                                                                                                                                                                                                                               |
| 111        | `autofix.js`                            | auto-fix 循环：轮数上限、无进展即停、不碰测试断言。纯函数、零 I/O                                                                                                                                                                                                                                                                                  |
| 109        | `host-instructions.js`                  | F38：读取宿主 `dsh-agent-instructions` **也会注入**的 AGENTS.md / CLAUDE.md 正文                                                                                                                                                                                                                                                                   |
| 109        | `notify.js`                             | 通知的判定逻辑：纯函数、零 I/O                                                                                                                                                                                                                                                                                                                     |
| 100        | `mentions.js`                           | F62：`@` 提及 provider 的数据面。宿主 client 半有 `ctx.inputTriggers.registerSourc                                                                                                                                                                                                                                                                 |
| 98         | `untrusted.js`                          | 不可信输入隔离：纯函数、零 I/O                                                                                                                                                                                                                                                                                                                     |
| 97         | `purge.js`                              | 回收站保留期清理的纯逻辑（规格 §7.5 行 4c）：只挑「已在回收站且超保留期」的条目，                                                                                                                                                                                                                                                                  |
| 237        | `trash.js`                              | 删除项目的安全逻辑：回收站路径与条目名（可逆 `~HH` 编码；>200 字符改用定长 `h~<sha256>` hash 名）、影响面汇总、可恢复性判定、条目名校验。纯函数、零 I/O                                                                                                                                                                                            |
| 90         | `artifact-ref.js`                       | F33 产物归属：从 artifacts 工具的 `tool/result` 里取出可记录的产物引用                                                                                                                                                                                                                                                                             |
| 115        | `model-choice.js`                       | 宿主模型目录的读取、判定与提示（审计 AUD-PROJ-24）                                                                                                                                                                                                                                                                                                 |
| 93         | `project-files.js`                      | 项目内容文件（人可读、可 git 管理）的读取（只读经私有存储守卫，符号链接/非普通文件拒绝、枚举跳过 symlink）                                                                                                                                                                                                                                         |
| 85         | `autoresolve.js`                        | F29 自动 resolve：纯函数、零 I/O（服务层负责启动/每日触发与写审计）                                                                                                                                                                                                                                                                                |
| 80         | `memory-layout.js`                      | 项目记忆的**磁盘布局**：唯一权威来源                                                                                                                                                                                                                                                                                                               |
| 78         | `auto-retry.js`                         | 失败自动重试的判定：只在线程「以失败结束」时再发一句「继续」，生命周期内最多 2 次                                                                                                                                                                                                                                                                  |
| 66         | `coordinator-tools.js`                  | 协调器工具「挂到 agent 作用域」的唯一实现（不依赖宿主包，可单测）                                                                                                                                                                                                                                                                                  |
| 68         | `views.js`                              | 自定义视图（对齐 Claude 的 "+ Add view"）：名字 + 当前状态过滤 + 关键词，存进项目记录（id 用 crypto 随机避免同毫秒碰撞）                                                                                                                                                                                                                           |
| 60         | `exec.js`                               | 子进程调用的薄封装：统一 stdout/stderr/exit code，**永远不抛**（失败也返回 code）                                                                                                                                                                                                                                                                  |
| 49         | `persona.js`                            | 协调器人格：纯函数、零 I/O                                                                                                                                                                                                                                                                                                                         |
| 36         | `row-subtitle.js`                       | 线程行的副标题/工具态投影（纯函数）                                                                                                                                                                                                                                                                                                                |
| 125        | `session-scope.js`                      | 项目目录 ↔ 会话作用域的映射（**纯函数**）：目录关系（exact/ancestor/inside）+ 直接候选/宿主会话的分阶段候选择序                                                                                                                                                                                                                                    |

### session-delete（20 个领域模块 / 6020 行）

| 行数 | 模块                 | 职责                                                                                          |
| ---- | -------------------- | --------------------------------------------------------------------------------------------- |
| 1284 | `operations.js`      | 操作编排层：不依赖 typert，可在单元测试里用假 ctx 跑（真实宿主交互全部经 capability.js 探测） |
| 1096 | `private-storage.js` | session-trash 私有存储守卫：0700/0600 权限、迁移、symlink/硬链接/越界拒绝与启动初始化         |
| 25   | `errors.js`          | 错误原语（`messageOf` / `failure`）：把宿主异常归一成可展示的失败行                           |
| 469  | `service.js`         | Typert Remote 包装层：把 operations 的方法暴露给浏览器，一条 /api 通道                        |
| 479  | `recovery.js`        | 启动对账（AUD-SD-01）：journal 里的 intent 只说明「打算做什么」，真相在磁盘上                 |
| 389  | `refs.js`            | 7 处引用的适配器表。每一处都实现同一组动作：snapshot / remove / restore / inspect             |
| 405  | `trash.js`           | 回收站：原子移动 + meta.json + 恢复 + 彻底删除                                                |
| 278  | `health.js`          | session-delete 的「体检」（只读扫描 + 清理失效引用）                                          |
| 209  | `agent-tool.js`      | 模型工具的两段式控制器：先 plan 拿一次性 token，再 delete                                     |
| 211  | `plan.js`            | plan 是纯函数：输入一份事实快照，输出可展示、可比对的影响面对象                               |
| 187  | `restore.js`         | 恢复之后的校验（AUD-SD-02）：光把目录搬回来不算「恢复成功」——                                 |
| 198  | `journal.js`         | 两阶段提交日志：先写 intent（打算做什么），执行，最后标记 done                                |
| 129  | `locate.js`          | 定位一个会话在磁盘上的目录。优先用后端的 locate()（官方给出的路径），                         |
| 138  | `capability.js`      | 宿主能力探测。整个插件对宿主内部契约的依赖只在这里出现一次，                                  |
| 116  | `audit.js`           | 审计日志：append-only JSONL，一次操作一行。进程内串行写入，单行保持在 4KB 内，                |
| 117  | `preferences.js`     | 界面偏好的持久化：目前只有一项 —— 删除确认框里「同时删除子会话」的初值                        |
| 91   | `restore-finish.js`  | 「一次恢复做完收尾」的共享实现：快照 → 引用恢复（可选重试）→ 回执形状                         |
| 63   | `workspace-state.js` | 工作区存储的只读快照。归档/置顶集合**没有公开的读接口**，只能读 storages/workspace.json：     |
| 75   | `receipts.js`        | 删除回执：每次破坏性操作落一份 JSON，供界面展示与事后核对                                     |
| 61   | `batch.js`           | 批量动作的共享编排：条目解析与上限、逐条执行、结果汇总                                        |

**client 半的 chunk（ADR 0030）**：`client.sd-views.js`（1740 行，删除/回收站 UI 组件：删除确认框 / 回收站面板 / 回执行 / 设置分节 / toast；`createSdViews(deps)`，client 侧保留同名转发包装）

### session-rewind（24 个领域模块 / 7691 行）

| 行数 | 模块                | 职责                                                                                                                               |
| ---- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1035 | `service.js`        | Typert Remote 包装层：服务名 sessionRewind                                                                                         |
| 743  | `file-tracking.js`  | 文件追踪层：把宿主的工具执行事件接到 files.js 的存储上                                                                             |
| 755  | `store-io.js`       | 文件引擎的**存储层**：布局（哪个目录放什么）、原子写、blob、entries、审计文件                                                      |
| 49   | `workspace-path.js` | 工作区路径原语（`safeRelativePath` / `isInside`）：拒绝越界路径的唯一实现                                                          |
| 455  | `plan.js`           | 纯函数层：不 import 任何 @deepseek-ai/*，可以脱离宿主单测                                                                          |
| 428  | `restore-plan.js`   | 回溯**计划**层：把 entries + 现场状态算成「要恢复/要移走/要跳过/有冲突」的清单                                                     |
| 409  | `capture.js`        | **捕获**层：把一次工具写入翻译成可回溯的 entry（读现状、判跳过、落 blob、写 entries）                                              |
| 408  | `gc.js`             | **容量治理**（GC / prune）：把磁盘占用收在软上限内，且**绝不无副本删除数据**                                                       |
| 379  | `orphans.js`        | 孤儿数据清理：会话被删除后，`<DSH_HOME>/session-rewind/` 里可能还留着它的                                                          |
| 355  | `files.js`          | 文件还原引擎（host 侧、可注入、无宿主依赖）                                                                                        |
| 355  | `apply.js`          | **应用**层：按计划把文件写回 / 移入回收站，失败就回滚，并把收尾写进审计                                                            |
| 335  | `rescue.js`         | **救援点**层：回溯前先给受影响文件留一份「反悔药」，以及从救援点恢复回去                                                           |
| 310  | `operations.js`     | 执行层：把一次 Remote 请求拆成「解析会话 → 校验 → 规划 → 追加 marker」的同步逻辑                                                   |
| 261  | `tool.js`           | 只读 agent 工具 `session_rewind_candidates`：让模型自己看清「能退回到哪几步、退回去会丢什么」                                      |
| 253  | `trash.js`          | **回收站**：回溯时被移走的文件暂存在这里，可以逐个恢复，也可以彻底清理                                                             |
| 246  | `rewind-flow.js`    | 一次回溯的编排状态机（可注入、可单测，AUD-REW-10）                                                                                 |
| 239  | `health.js`         | 诊断（doctor）检查项构造：把宿主/文件引擎的事实拼成 checks，**不 import 任何 @deepseek-ai/***，                                    |
| 70   | `startup.js`        | 启动维护编排：先初始化私有存储（失败 fail-closed 并 warn），再清理孤儿数据与无引用 blob                                            |
| 201  | `command.js`        | `/rewind` 命令：解析、`both` 模式的预览/确认/冲突文案、回执格式化，以及 `createRewindCommandHandler`（注入 preview/executeRewind） |
| 108  | `agent-settle.js`   | 回溯前把运行中的回合停下来：取消（保留 inbox）→ 等 idle → 丢弃尚未投递的 steering                                                  |
| 90   | `ghost.js`          | 幽灵历史：把每次回溯遮蔽掉的消息还原成可读列表（只读，不改任何状态）                                                               |
| 110  | `audit.js`          | 审计日志（`audit.jsonl`，append-only）：谁在什么时候做了什么、失败了什么原因                                                       |
| 26   | `reasons.js`        | 「跳过 / 冲突」原因词表：计划、捕获、应用三层与界面共用的对外词表                                                                  |
| 71   | `state-changes.js`  | 「被撤回区间里改过哪些会话状态」的提示                                                                                             |

## 2.2 工具链共享模块（`scripts/lib/`）

> 仓库级工具链（门禁、冒烟、检查、发版）的共享小模块。**新增 / 删除 / 改名时必须同步本表**——
> `scripts/test/docs-module-inventory.test.js` 双向核对本表与 `scripts/lib/` 目录。

| 模块                                      | 职责                                                                                               |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `async-utils.mjs`                         | 冒烟脚本共用的异步原语：`sleep` 与 `waitUntil`                                                     |
| `browser-helpers.mjs`                     | 浏览器侧（ego-browser nodejs 内）共享源码片段：鉴权引导、公告关闭                                  |
| `casefile-png-fixture.mjs`                | 冒烟用最小 PNG 生成器（纯色 8-bit RGB，避免仓库里放二进制夹具）                                    |
| `client-chunk-extract.mjs`                | client 半 chunk 提取器（ADR 0030 的工具化）                                                        |
| `client-test-runtime.mjs`                 | client 半单测基线：迷你 hooks / 浏览器全局 / vm 装载 / `textOf` / chunk 装载原语                   |
| `deep-delete-gate.mjs`                    | `--deep` 删除文件段的判定边界                                                                      |
| `desktop-cdp.mjs`                         | 桌面版 CDP 连接唯一实现：`connectDesktopCdp` / `ensureReady` / 按键桩                              |
| `ego-task-space.mjs`                      | 超时兜底：回收某个 web 冒烟自己的 TaskSpace                                                        |
| `format-canonical.mjs`                    | 显示格式唯一规格：字节数与 token 数（B-8）                                                         |
| `gate-plan.mjs`                           | 单插件门禁的步骤推导（纯逻辑，给定插件/脚本表/选项算步骤）                                         |
| `gate-verdict.mjs`                        | 门禁判定原语：解析计数行、判「假绿」、给阶段放行结论                                               |
| `dsh-surface.mjs`                         | 读取桌面版归档与 npm 宿主包，以及实际运行时版本（探针与主题快照共用）                              |
| `dsh-version.mjs`                         | DSH 版本号唯一解析/比较：semver 优先级、docs/runtime 文件名、shields 徽章解码、README 版本引用抽取 |
| `host-boot.mjs`                           | 本地宿主启动日志里的访问地址契约（`parseBootUrl`）                                                 |
| `host-tokens-snapshot.mjs`                | 宿主主题 token 快照的读取侧（路径 + 解析）                                                         |
| `index-build.mjs`                         | 插件索引构建（`build/index.json`，`pnpm index`）                                                   |
| `next-step-dismiss-fixture.mjs`           | next-step 冒烟在临时 HOME 中自建带可交互卡记录的确定性 v4 会话夹具                                 |
| `pnpm-run.mjs`                            | 跑一次 pnpm 子命令，边跑边转发输出，回传 code 与完整输出                                           |
| `remote-contracts.mjs`                    | Remote 端点契约静态扫描（`classBodyOf` / `declaredRemotes`）                                       |
| `repo.mjs`                                | 仓库级路径/名称/入口判定（`REPO_ROOT`、`NAME_RE`、`isMain`、`toCamel` 等）                         |
| `session-delete-fixture.mjs`              | 会话删除冒烟在临时 HOME 中自建确定性父子会话夹具                                                   |
| `session-rewind-fixture.mjs`              | 会话回溯冒烟在临时 HOME 中自建两个确定性会话夹具                                                   |
| `session-log.mjs`                         | 会话日志公共件：zstd 多帧解码与 v4 项目 key 编码（冒烟合成夹具共用）                               |
| `smoke-failure.mjs`                       | web 冒烟失败收尾：留现场 + 给可操作的下一步                                                        |
| `smoke-harness.mjs`                       | web 冒烟宿主启动公共件：`hasCommand` / `runEgoBrowser` / `startDshHost` / `waitForBoot`            |
| `smoke-next-step-browser-script.mjs`      | next-step 冒烟的 `browser.mjs` 模板（约 1.2k 行字符串）                                            |
| `smoke-profile.mjs`                       | 冒烟脚本共用的临时 profile 准备（复制真实 desktop profile 并清理 pnpm 现场）                       |
| `smoke-projects-browser-script.mjs`       | projects 冒烟的 `browser.mjs` 模板（约 5k 行字符串）                                               |
| `smoke-projects-helpers.mjs`              | projects 浏览器侧公共 harness（页面探针与断言辅助）                                                |
| `smoke-report.mjs`                        | web 冒烟断言报告：失败打印与进程退出码                                                             |
| `smoke-session-delete-helpers.mjs`        | 会话删除冒烟按预览定位父会话，核对桌面操作回执的展开与加载状态                                     |
| `smoke-session-rewind-browser-script.mjs` | session-rewind 冒烟的 `browser.mjs` 模板（约 1.3k 行字符串）                                       |
| `workspace-register.mjs`                  | `--deep` 桌面冒烟的测试工作区注册核心                                                              |

## 3. 机器可执行的架构规则

`node scripts/check-architecture.mjs`（`pnpm verify` 的一部分）逐条检查：

| 规则    | 不变量                                                                                                                                                                                                       | 违规的典型后果                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| ARCH001 | 包之间不互相 import；脚本不 import 插件的入口/接线层                                                                                                                                                         | 单包装载失败；冒烟绕过真实链路                      |
| ARCH002 | 只允许 `node:` 内置模块、`@deepseek-ai/*` 宿主 seam、`react`                                                                                                                                                 | 装线上环境解析不到依赖，插件激活失败                |
| ARCH003 | host 半不许出现 `@deepseek-ai/dsh-client-*` / `require("react")`                                                                                                                                             | host 进程加载浏览器专用包，启动即崩                 |
| ARCH004 | 入口文件是叶子，谁都不许 import                                                                                                                                                                              | 循环依赖 / 双份模块状态（`Server` 被初始化两次）    |
| ARCH005 | 只有 `index.js` 能 import `service.js`                                                                                                                                                                       | 领域逻辑反向依赖 RPC 接线层，无法单测               |
| ARCH006 | 文件行数棘轮：超过 2000 行的文件只能变小，新文件不许超限                                                                                                                                                     | 单文件膨胀成「谁都不敢改」的上帝模块                |
| ARCH007 | 每个包必须有 `lib/paths.js` 并导出 `resolveDataRoot`                                                                                                                                                         | 数据根在多个文件里各算一遍（已发生过 8 份 4 语义）  |
| ARCH008 | 每个跨包概念的规范副本与 [cross-cutting.md](cross-cutting.md) 的代码块**逐字节相同**（含 host 半 \`paths.js\` / \`fs-atomic.js\`、8 个 client 半的 \`loadClientChunk\`、3 个 client 半的 \`useChunkReady\`） | 同一概念在不同包里悄悄分叉                          |
| ARCH009 | `paths.js` 之外不许出现 `DSH_HOME`（棘轮，基线只减不增）                                                                                                                                                     | 新代码继续自算数据根                                |
| ARCH010 | 临时文件名（`.tmp`）的知识只属于 `lib/fs-atomic.js`                                                                                                                                                          | 固定临时名 → 并发写互相截断（已发生过 3 次）        |
| ARCH012 | 声明的 Remote 端点必须被 client 半或冒烟脚本引用（棘轮）                                                                                                                                                     | 死线缆面：端点声明了但没人调，改线缆契约时跟着漂    |
| ARCH014 | 脚本之间只经由 `scripts/lib/` 共享（CLI→CLI、lib→CLI 都禁止）                                                                                                                                                | 两个 CLI 互相 import 会焊死加载顺序/退出码/环境要求 |
| ARCH011 | client 半不许用 `node:` 内置模块或 `process.*`                                                                                                                                                               | 浏览器里直接抛 `process is not defined`             |
| ARCH015 | 禁止堆叠 JSDoc（一段多行注释结束后紧跟另一段 `/**`）；`@typedef` 声明块例外                                                                                                                                  | 孤儿文档让「注释说的」与「代码做的」不一致          |
| ARCH016 | 每个领域模块必须出现在本文件 §2.1 的模块清单里（新增/改名后同步架构地图）                                                                                                                                    | 过期的地图会让并行 agent 按旧结构找位置             |
| ARCH017 | 每个 `declareRemote(类, "名")` 必须有同名方法（宿主网关只 claim 声明+实现的端点，缺方法会让整批 `/api/<plugin>/*` 404）                                                                                      | 这类漂移本地单测全绿、只有真机才暴露                |
| ARCH018 | 函数行数棘轮：超过 250 行的 `function` 声明 / 块体箭头函数只能变小，新函数不许超限（基线 + 登记增量，见 [ADR 0031](../adr/0031-function-size-ratchet.md)）                                                   | 文件拆小了、函数却长成 1,000 行，评审与定位照样退化 |

> **验收审计**：七条工程属性与八条验收标准 ←→ 可复算证据的对照表，见
> [audit-2026-11-30.md](audit-2026-11-30.md)（含「仍未收口」清单）。

**client 半的 chunk（ADR 0030）**：`client.rewind-views.js`（1792 行，回溯 UI 组件：确认浮层 / 候选列表 / 对话框 / toast / 抽屉四页签 / 设置分节 / 会话头部入口；`createRewindViews(deps)`，client 侧未就绪时包装组件渲染 null）
| — **新增** | `client.rewind-model.js`（chunk） | **回溯模型层**：状态 store / cut 解析 / 草稿召回 / 各类归一化与影响面判定 / 格式化（69 个纯函数 + 2 个 store hook）；`createRewindModel(deps)`，client 侧保留同名转发包装（ADR 0030 Stage 6a） |

### 3.1 契约守卫清单

> 守卫的**可信度分层**（结构型 / 契约型 / 文本型）与「必须做一次负向验证」的要求见
> [plugin-conventions §7.8.1](../plugin-conventions.md#781-防回归守卫的三个可信度层级以及必须做的负向验证)。
> （`scripts/test/*.test.js`）

上表是**架构规则**（`check-architecture.mjs`，在 `pnpm check` 里跑）；下面这张表是**仓库级契约守卫**
（`pnpm test` 里的 `scripts/test/*.test.js`）。共同点：它们防的都是「本地全绿、远端才炸」
或「静默丢失」的失败，而不是代码风格。

| 守卫文件                                    | 防什么                                                                                                                              |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `adr-index.test.js`                         | 核对 ADR 文件与索引是否双向对应、编号是否重复。状态需另行核对                                                                       |
| `advisor-review.test.js`                    | advisor-review 脚本的解析/仲裁逻辑                                                                                                  |
| `arch-rules-documented.test.js`             | 检查器实现的 ARCH 规则 == 文档表格（双向）                                                                                          |
| `atomic-write-conformance.test.js`          | 各包 fs-atomic 实现符合 atomic-write 规范副本                                                                                       |
| `audit-envelope-covered.test.js`            | 两个落盘审计的最小信封（action + 时间戳）                                                                                           |
| `automerge-guard.test.js`                   | 自动合并白名单、缺少凭据和请求失败时的操作与评论                                                                                    |
| `changeset-packages.test.js`                | changeset 包名/bump 合法、正文非空                                                                                                  |
| `check-architecture.test.js`                | 16 条 ARCH 规则各自的单测                                                                                                           |
| `format-canonical.test.js`                  | 字节/ token 格式的每份副本与参考规格逐样本一致（B-8 / ADR 0032）                                                                    |
| `check-docs.test.js`                        | 文档链接/锚点/版本引用/行内脚本路径一致性                                                                                           |
| `ci-action-pins.test.js`                    | 第三方 action 钉在登记版本上，且全仓同一 action 只有一个版本                                                                        |
| `check-plugins.test.js`                     | 包构成、exports、locale、files、README 清单                                                                                         |
| `check-public.test.js`                      | 公开边界：notes 不入库、绝对路径、token 形态                                                                                        |
| `ci-covers-verify.test.js`                  | 核对 verify 步骤、工作流引用、Nightly 会话检查和 Dependabot 标题                                                                    |
| `ci-pr-labeler.test.js`                     | PR 打标事件与 CI 名称一致，限制工作流权限和 action，检查标签同步与 PR 编号传递                                                      |
| `client-hook-runtime-single-source.test.js` | 小 hooks 运行时与遍历/轮询助手只有一份实现                                                                                          |
| `client-rpc-declared.test.js`               | client 调用的每个 RPC 都在 host 半声明                                                                                              |
| `client-test-runtime.test.js`               | 共享 client 测试运行时（hooks/浏览器桩）自身行为                                                                                    |
| `cross-half-constants.test.js`              | 跨半手抄常量必须有 parity 对照测试                                                                                                  |
| `data-layout-single-source.test.js`         | 数据目录名只在 paths.js 出现                                                                                                        |
| `deep-delete-gate.test.js`                  | gate --deep 的前置与白名单                                                                                                          |
| `destructive-ui-autofocus.test.js`          | 破坏性确认框的焦点契约（两种合规实现）                                                                                              |
| `docs-anchors.test.js`                      | docs/testing 里的插件锚点都在 client 半存在                                                                                         |
| `dsh-version.test.js`                       | DSH 版本号解析/比较/徽章解码/版本引用抽取（稳定版与预发布版）                                                                       |
| `desktop-cdp.test.js`                       | 桌面测试只清理目标会话内仍与测试内容一致、已完整选中的草稿                                                                          |
| `docs-module-inventory.test.js`             | 架构地图列出的模块都真实存在（文件→地图由 ARCH016 守）                                                                              |
| `ego-cleanup.test.js`                       | ego TaskSpace 清理只清 agent 所有权                                                                                                 |
| `export-surface.test.js`                    | lib 导出都有调用方（无死导出）                                                                                                      |
| `gate-all.test.js`                          | gate:all 的插件清单、阶段顺序、判定                                                                                                 |
| `gate-plan.test.js`                         | 单插件门禁的**步骤推导规则**：skip-desktop / deep±workspace / 缺 web 冒烟 / 有 client 半却缺桌面脚本→MISS / 无 client 半→n/a        |
| `silent-catch-reasons.test.js`              | 吞错的 catch 必须写明理由：块内既无语句也无注释的空 catch 判失败；例外进 ALLOWED 并说明（当前仅 session-delete/client.js 棘轮文件） |
| `ratchet-table-freshness.test.js`           | `tasks.md §2` 棘轮表写的行数必须与真实文件一致（过期即红，负向验证过）                                                              |
| `audit-numbers-freshness.test.js`           | `audit-*.md`「一眼看数」表里的数字必须与仓库现状一致（源文件数取架构检查的输出、守卫/包内测试/概念/ADR/发布包各自现算）             |
| `baseline-tightness.test.js`                | ARCH006 基线不许「松」：每个超限文件的行数余量 ≤ 25 行（负向验证过）；松动的额度会让棘轮失效                                        |
| `baseline-adjustments.test.js`              | 新增功能的超限增量只能走 `oversizeAdjustments` 登记：每条要有 delta/reason/adr/at，累计 ≤ 200 行                                    |
| `chunk-inventory.test.js`                   | ADR 0030 的 chunk 清单表与 `lib/client.*.js` 实际文件双向一致（多一个/少一个都红；负向验证过）                                      |
| `client-chunk-extract.test.js`              | chunk 提取工具的自测：注释/字符串/正则里的括号不干扰跨度、换行保留、副作用函数被排除、tsc 报错按文件分流                            |
| `audit-doc-linked.test.js`                  | 每篇 `docs/architecture/audit-*.md` 必须被 README 链接，且含「七条属性→证据」「仍未收口」两节（负向验证过）                         |
| `gate-coverage.test.js`                     | 每个发布插件被 gate/冒烟/文档三处覆盖 + 桌面脚本支持 --require                                                                      |
| `gate.test.js`                              | 单插件门禁判定，以及会话删除和回滚缺工具、无会话时的真实脚本输出                                                                    |
| `guards-inventory.test.js`                  | 本清单与 `scripts/test/` 目录双向一致                                                                                               |
| `host-boot.test.js`                         | 启动地址解析与 boot URL 单一实现                                                                                                    |
| `host-tokens.test.js`                       | 宿主主题 token 快照与抽取值一致                                                                                                     |
| `index-build.test.js`                       | 索引生成、格式与图标校验、CDN 旧缓存重试和超时提醒                                                                                  |
| `locale-keys-used.test.js`                  | locale 键都被代码引用（meta 为宿主读）                                                                                              |
| `log-writers-bounded.test.js`               | 落盘日志必须有限制与滚动；只增不减的集合索引必须压缩                                                                                |
| `memory-tracking-bounded.test.js`           | 每会话内存表必须淘汰（要求调用点存在）                                                                                              |
| `nightly-summary.test.js`                   | Nightly 区分缺工具、实际通过与失败，拒绝零断言和缺失计数，摘要只包含统计与原因                                                      |
| `no-dead-methods.test.js`                   | 服务类无零调用方法、client 样式表无死键                                                                                             |
| `prepare-dsh-surface.test.js`               | 宿主 surface 准备脚本                                                                                                               |
| `probe-runtime.test.js`                     | 宿主 API/slot/seam 体检                                                                                                             |
| `publish.test.js`                           | 发布目标筛选、空发布的 Changesets 输出、预演无写入与失败退出                                                                        |
| `readme-verified-badge.test.js`             | 根 README 徽章与运行时文档版本一致，插件徽章与 CI 目标版本及兼容表一致                                                              |
| `register-test-workspace.test.js`           | 测试工作区注册脚本                                                                                                                  |
| `remote-contract-codes.test.js`             | artifacts 错误码与 §8.4 表格双向一致                                                                                                |
| `runtime-versions-evidenced.test.js`        | README 提到的 DSH 版本都有勘察记录、记录都被引用（双向）                                                                            |
| `save-status-contract.test.js`              | 保存状态约定每类用例都在（按钮/自动/只读）                                                                                          |
| `scaffold-and-check.test.js`                | 模板生成的新插件能通过 check，拦截无法匹配插件目录的标签规则，并核对 bug 报告下拉登记                                               |
| `settings-schema.test.js`                   | settings 结构版本与默认值                                                                                                           |
| `smoke-browser-scripts.test.js`             | 冒烟脚本的浏览器助手单一实现、会话删除的级联选项和回执加载                                                                          |
| `test-conventions.test.js`                  | 任务池状态合法性、脚本被引用、文件命名等仓库约定                                                                                    |
| `worktree.test.js`                          | worktree 创建/删除与 notes 链接                                                                                                     |

> 这张表与目录**双向**同步：新增 `scripts/test/*.test.js` 时必须在本表登记一行（
> `guards-inventory.test.js` 会把漏登记的判红），删掉文件时也要删本表的行。

**棘轮（ratchet）怎么用**：已知的超限文件登记在
[`scripts/architecture-baseline.json`](../../scripts/architecture-baseline.json)。
它只允许两种改动：

1. **变小**：把文件拆小后，删掉对应基线条目（脚本会 warn 提醒）；
2. **新增**：确实需要时显式加一条，并在 PR 描述里写清理由——这行 diff 本身就是评审点。

禁止为了过检查而调高 `fileLineCeiling`：上限是治理目标，不是障碍。

## 4. 一个概念的权威实现放在哪

| 概念                              | 唯一权威位置                                                                        | 强制方式                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 数据根解析                        | [cross-cutting.md](cross-cutting.md) 的块                                           | ARCH007 + ARCH008（逐字节）                               |
| 原子写文件                        | [cross-cutting.md](cross-cutting.md) 的块                                           | ARCH007 + ARCH008 + ARCH010                               |
| 宿主 seam 用法 / 类型             | `types/*.d.ts` + `docs/runtime/<版本>.md`                                           | `pnpm typecheck` + `probe:runtime`                        |
| 插件打包 / 入口 / 图标 / locale   | `package.json` + `scripts/check-plugins.mjs`                                        | `pnpm check`                                              |
| 破坏性操作（trash / 确认 / 审计） | [ADR 0002](../adr/0002-destructive-operations.md)                                   | 人工评审 + 单测                                           |
| UI 分节 / 页签 / 状态行           | [plugin-conventions §7](../plugin-conventions.md#7-界面ui约定)                      | `pnpm check`（分节 order / 锚点）                         |
| 插件数据目录名                    | 各包 paths.js 的 PLUGIN_DIR                                                         | scripts/test/test-conventions.test.js（禁止其它模块手拼） |
| 工具链共享模块                    | §2.2 表（`scripts/lib/`）                                                           | `docs-module-inventory.test.js`（表与目录双向核对）       |
| 测试与门禁                        | [plugin-conventions §6](../plugin-conventions.md#6-测试与验证) + `scripts/gate.mjs` | `pnpm gate` / CI                                          |

原子写、回收站、审计和设置持久化的共同约束与差异见[跨包规范](cross-cutting.md#复用范围与保留的差异)。当前维护项见[任务池](tasks.md)。

## 5. 给并行 agent 的边界

同一个仓库里多个 agent 并行时，按**包**或**文档/工具链**切分写入范围：

- 一个 agent 只改 `packages/<一个插件>/`：包之间零依赖，互不冲突。
- 改 `scripts/`、`docs/`、根配置、`templates/` 的 agent 单独一个，且不碰任何 `packages/`。
- 跨包改动（例如横切概念规范化）必须**一次改完所有副本**，否则 ARCH008 会拦住半成品：
  `node scripts/check-architecture.mjs` 会列出所有需要同步的文件。
- 每个提交只碰一个插件的目录，或只碰仓库级文件（见 [AGENTS.md §提交约定](../../AGENTS.md)）。

## 6. 怎样做一轮熵审计（可复用的方法）

一轮审计 = 对一组包回答固定的 7 个问题，**每条结论都要能落到 `文件:符号`**，
并且「死代码」必须用全仓 `grep` 验证（包括 `test/` 与 `scripts/`），不能靠印象。

1. **模块图**：每个 `lib/*.js` 的职责一句话、行数、fan-in（谁 import 它）、fan-out（它 import 谁），
   然后聚成簇。fan-in=1 的文件通常是「为了可测性抽出来的批次」，不是独立领域——这是拆分的线索。
2. **职责重叠**：哪几个模块在做同一件事？谁是 canonical？关键判据是**漂移证据**
   （默认值不同、阈值不同、字段不同、两套词表），不是「看起来像」。
3. **包内重复的横切关注点**：数据根/路径、原子写、trash、audit、settings、i18n、错误分类、
   预算记账。同一概念在一个包里出现两次，优先于跨包重复处理（改动面更小）。
4. **死面**：零 importer 的模块、零调用的导出/RPC/flag。**先删，再谈抽象。**
5. **上帝模块**：超过 400 行的文件，逐段列出职责，并给出「删除测试」通过的切分边界
   （切完之后调用方的接口是不是更简单了？只是把代码搬家不算）。
6. **环与分层**：import 环、分层倒置（持久化依赖呈现层、领域依赖 RPC 层）、
   「因为 import 了宿主包所以整块无法单测」的可测性倒置。
7. **最高价值重构**：按「风险调整后可消除的复杂度」排序，每项写清：改什么、验证用哪个测试、
   影响面大小、是否需要产品决策。需要产品决策的一律进 [tasks.md §0](tasks.md)，不阻塞其它项。

禁止项：为了目录整齐搬文件、把语义不同的概念合并、为了行数牺牲可读性、
在没有 parity 测试的情况下手抄两份契约。
