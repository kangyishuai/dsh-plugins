# @kangyishuai/dsh-projects

> 把项目做成一等上下文单元：会话归属、项目级指令与记忆注入、每线程独立工作树、可审计的协调器，以及可封顶的成本闸。

[English](./README.md)

非官方 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 插件，与 DeepSeek 无关。

> **关于协调器的上下文（2026-11-17，DSH 0.2.2-rc.3）：** 宿主的按会话 runtime context 不会投递给协调器会话，
> 因此项目规则、记忆索引**与人格**改为**随 wake 信封**送达——每轮一封信，同时带着线程结果。
> 细节见 `docs/runtime/0.2.2-rc.3.md` §11.24–§11.26。

> **状态：M2–M6 已落地。** 项目、上下文注入、隔离的并行线程、可选协调器、带审批的执行流程和项目界面均已通过单元测试、网页端到端测试与桌面只读回归。
> 远端写入（推分支 / 开 PR / 合并）除本地 bare 远端 + 桩 `gh` 外，也已在**真实 GitHub 仓库**上验证。
> 各版本的验证范围见[兼容性](#兼容性)。**项目共享**已推迟（[ADR 0018](../../docs/adr/0018-projects-defer-liveshare-sharing.md)）。

## 做什么

DSH 按工作目录给会话分组，且模型看不到项目级记忆。本插件补上这一层：

- **项目是一等上下文单元** —— 一条持久记录，带目标、目录、预算与策略。会话归属由插件自己存（不依赖不可变的 `cwd` 现算）。
- **项目指令与记忆注入** —— 归属某项目的会话在每次请求前收到该项目的常设规则与 `MEMORY.md` 索引（16k 预算、不与宿主已加载的 AGENTS.md 重复）。实现是全局注册一次、按会话求值：不属于任何项目的会话拿到的始终是空串。- **项目级预算闸** —— 建线程前拦每日线程数与并发上限（token 维度的花费上限随协调器一起做）。
- **暂停 / 归档 / 删除** —— 暂停可逆，拦新建线程，**并且真的暂停项目下的宿主定时任务**（routines 与 `schedule` 提醒停止投递，所以「暂停」真的能止血）；归档/删除走同一套对账，删除时只要还有条目停不掉就**拒绝删除**；删除遵循 ADR 0002：一行影响面（线程数、体积、是否在跑、可否恢复）+ 两段式确认，全部移入 `trash/` 并留 `manifest.json`。
- **应用内通知** —— 全局 overlay 轮询，线程新出现失败或在等你时弹 toast；浏览器 Notification 默认不开。

- **隔离的并行线程** —— 每个任务一个会话。项目目录是 Git 仓库时，线程拿到自己的 worktree（`<仓库同级>/.dsh-worktrees/<仓库名>/`）；不是仓库时**降级为共享目录**并明确告警，而不是建不出线程。
- **本地优势、设置与记忆（B3）** —— 记忆变成「索引 + 独立碎片文件」（`memory/fragments/<slug>.md`，可列、可预览、可逐条忘掉；`MEMORY.md` 里的普通条目也能按稳定内容 id 单独 forget）。项目指令保持 16,000 字符预算，并与宿主 `dsh-agent-instructions` 已注入的 AGENTS.md 去重（重复段落省略并在注入里写明省略了几段），整块用 `<project-context>` 包裹，并显式写明「这是项目记忆，不是 AGENTS.md」。`goal` 上限 8,000 字符并带计数。新建项目带一组保守默认预算（日线程 20 / 并发 2 / 步数 60 / token 不限），可在设置里改。**暂停只停新建线程与定时任务（2026-11-28 起宿主定时任务真的会被暂停），不再静默停掉上下文注入。** 设置页分四个分区（General / Memory / Usage / Debug access）；Usage 只报 token 与上下文占用、**永远不显示金额**（宿主没有价目 API）；通知按项目开关（失败、等你默认开，完成默认关）。`gh auth status` / `gh repo list` 只读检查会给出「没装 / 没登录 / 缺 repo scope」三种可操作提示。项目模板把受管区块幂等写进 `AGENTS.md`（区块外的用户内容不动）。线程重命名与 `@` 候选（项目 + 线程）走 RPC，`@` 源用 `ctx.inject(["inputTriggers"])` 注册，且只有 `registerSource()` 成功返回后才显示 `registered`（服务缺失时面板如实写 `unavailable`，不假装注册过）。三键文件夹授权卡是**执行闸**而不是备注：`Deny` 会让审批执行器在项目目录里跑的 `gh`/`git` 命令被拒，`Allow once` 首次使用即消费（再来被拒），`Set as default` 长期有效，未授权的目录保持旧行为。线程行右键 / Shift+F10 打开宿主 `contextMenus`（自绘 `⋯` 菜单保留为降级路径）；中英文字典已对齐（B3 新增 106 个 key 两边都有）。
- **Library 与产物卡（B5）** —— 项目页「Library」页签合并两块数据。**文件面**走宿主 `workspaceFiles`（scope `{sessionId, workspaceRoot}`，每个项目目录一次 `list`；没有目录或没有会话时如实说明原因）；面板写明**搜索只匹配文件名 / 路径、不搜正文**——这是宿主的边界。**产物面**支持 `artifacts/2` 和 `artifacts/3`。核对版本后用 `list({ projectId })` 读取该项目的工件。列表被截断时会提示还有更多，数量和大小仅统计已显示的工件；因为产物 meta 不保证带 `projectId`，插件在项目记录里**自存 `projectId ↔ artifactId` 映射**（`artifactRefs[]`：id / 标题 / 类型 / 版本 / 字节 / 时间 / 来源会话与工具调用；项目线程里 `recordArtifact` 写入，冷启动可回读）。计量给条数与字节，provenance 说清「来自哪条会话的哪次调用」。artifacts 未装、没有 `version()` 或契约不符时，Library 提示需要兼容版本的 dsh-artifacts并且只列文件面——**绝不显示「这个项目没有产物」**。展开的线程行内嵌产物缩略卡（标题 / 类型 / 版本 / 相对时间 / provenance）；「打开产物库」按钮走宿主右栏 `sidebarRight.openTab("artifact", { params: { projectId } })`，服务缺失时按钮禁用并说明原因。B3 复审修复随这批一起落地：线程默认 effort **白名单删掉**（本部署的 `max` / `xhigh` / `off` 现在都能存住，只保留 40 字符上限）、`locale/{zh,en}.json` 补齐 **44 个缺失的 runtime 键**（实时 CI 文案改成「未实现」，不再承诺会建 webhook）、冒烟开局加 **INFRA 自检**（宿主端口 / 插件激活 / `projects.json` 落盘 / 浏览器结果）失败即 fail-fast 而不混进断言计数、`once` 凭据改到**所有闸通过且占位成功之后**才消费（没落地会回滚），文件夹闸按**命令实际运行的目录**求 mode（线程 worktree 继承其项目目录的授权），`listMemoryFragments` 先校验项目存在再碰文件系统。
- **Claude UI 对齐（M2–M6）** —— 主列改为**单 composer**（新线程/协调者目标切换、圆形 ↵ 发送、控件行在卡片外）并贴底；右栏四视图 + **视图可见性开关**（写项目记录，刷新后仍生效）；行状态副标题（working 动词+秒数、`✓✓✓ 使用 X`、失败/等你/结果摘要，结果摘要只写真实观测值）、步进圆环与任务弹层、产物 chips（含封面）与 diff chip、行尾时长 `now/Nm/Nh/Nd`；协调者结论上浮 + 消息折叠块 + 结论旁产物 chips，协调者默认模型独立于线程默认；**Routines 可编辑**（频率↔手动会真正建/删宿主定时，避免「改手动仍投递」；43 处硬编码中文抽成 i18n）；**PR 流程**含三段式卡、复制链接、**合并**（有 PR 号 + 二次确认 + 危险开关三重门禁，草稿自动 `pr ready`）与统一在线程 worktree 执行；**失败自动重试**是语义明确的替代版本（失败后 60s 重发「继续」，累计最多 2 次，不冒充「用量恢复续跑」）；深浅双主题分层与浅色对比度补强，WebUI 与桌面在 1440×900 下布局几何一致。
- **四个页签，对齐 Claude Projects（界面规范 §7.3 的例外）** —— 面板现在是 `线程 / Library / Routines / 视图`，对齐 Claude「Projects」的 IA（D1/D2 决策，来自 4 条视频调研）。「视图」页签里是可见性复选 + 已保存的筛选视图；记忆迁到 **项目设置 › 记忆**（`data-projects-memory-pane`）。§7.3 默认仍是 ≤3，这个第 4 个页签是对齐宿主产品固定 IA 的**书面例外**。
- **结构性三项（B4）** —— **Routines** 把六档频率（手动 / 每小时 / 每天 / 工作日 / 每周 / 每月）映射到宿主 `schedule`：每小时与三档日历用 `cron`，每天用宿主 `daily`，时间一律补成宿主硬要求的 `HH:mm:ss`（`09:30` 会被 `ScheduleInputError` 拒）。支持创建 / 列表 / 启停（宿主 `paused|active` **加**本地 `enabled` 副本）/ 删除（先删宿主条目，宿主拒绝就不动本地，避免留下继续花 token 的孤儿）/ **Run now** / **History**（宿主投递记录与本地 Run now 记录按时间倒序合并）。UI 在创建处强制写明成本：**每次投递 = 一次模型调用**、新建会话两次投递至少隔 60 秒、手动档不自动跑。**权限开关是「收窄」不是「自动放行」**：本部署 `catalog().defaultPreset` 已是 `danger-full-access` + `approval: never`，所以下拉第一项是「继承宿主默认」，其余选项**全部来自 `catalog()`**（名字不写死），逐项 `resolve()` 后把 `{sandbox, approval}` 翻成人话（只读 / 工作区可写 / 全权限 / 自定义）并标出「比宿主默认更窄」。选择以名字存进项目记录，在**线程或协调器会话创建后**用 `permissionPresets.set(session, name)` 应用；拿不到会话句柄就如实标 `pending`（不假装生效），没有匹配档时用 `session.append('approval/policy' | 'sandbox/mode')` 兜底并标「自定义」。每次应用都做写→回读（`current(session)`；兜底路径读 `approval.overrideOf` / `sandboxPolicy.overrideOf`），面板同时明示「推 / 合并 / 删除永远需要你批准」。**提醒**每条可选两种模式：`timer`（默认，免费）本机计时 + 到期时间落盘，每次启动按盘上记录重建（关机期间到点的在启动时补触发一次并写回 `fired` + 未读，重启不会重复响），到点弹 `shell.overlay` toast；`schedule`（计费）转宿主 `schedule` 并写明「到点跑一次模型、DSH 关着也会跑」。项目默认模式（`reminderDefault`，默认 `timer`）可被单条覆盖；支持取消、提前完成与过期清理（终态超 7 天清掉，pending 永不动）。
- **把桩接通（B2）** —— 项目页有协调者区（一个长期会话：可建、可发一句话、可重开；**不是**宿主 composer），协调者汇报做结论上浮 + thread chip，上下文策略里 `compaction` 一律判空兜底，wake 信封新增「最近线程」「记忆索引」两段；线程内 Tasks 清单（来自宿主 `todo/write` 快照，`✓`/`◌` + n/m，没清单时显示 `none` 而不是 0/0）、线程内 steering（`prompt({mode:'steer'})`）、每线程模型 / effort（`session/selectModel`，下拉取 `modelCatalog`，改完回读 `modelSelection`）、Create PR 条 + PR 徽章（带 CI 状态点）、可展开的线程面板（起始卡、分支/参数 chip）；线程**不可跨项目移动**（`attachThread` 对「已属于别的项目」直接拒绝，只允许挂空槽或先 detach 再挂）；PR/CI 默认轮询（只对有开放 PR 的项目，30–90s 退避，应用关掉即停；档位读 `policy.pr.tier`，可按项目 opt-out），设置与详情页各有一个「实验性实时监听」开关——**disabled 且明确标注未实现**（真做需要 gh-webhook 扩展、仓库管理员权限与验签；当前只有轮询），另有一个「修一轮 CI」手动入口把失败线程喂给有界 auto-fix 循环。
- **Overview / 项目主页（B1）** —— 六态（`等你 > 失败 > 在跑 > 待审 > 空闲`，另有 `归档`）由宿主 `state().pendingInput/running`、持久 `turn/end` 失败原因与插件自存的 `resolvedAt` 共同结算；分组头带计数、药丸条五类过滤（`~Nm` 只在能从已观测步进节奏估计时显示）、行副标题取最近一条 `tool/call` 的可读摘要、步进环取 `todo/write` 快照（没有 todo 就显示「—」，绝不用 0/0）、手动 resolve/重开与未读标记、`Welcome back` 头 + 7 日 token 迷你图、一次性首启引导（`firstRunDone` 存宿主 `storageDomain`）、项目切换器，以及 Context 多目录（每项目 ≤10）。
- **「需要我」判定** —— `pendingInput` 与失败轮全部来自宿主/持久事件，不依赖模型自报；需要你处理的排在前面。
- **协调器** —— 线程跑完一轮就给它送一封结构化唤醒信封（**带着线程的真实结果**），每轮最多一次。用户输入**先按扁平规则路由**（`{when, action}`），规则都不命中时才由模型提议。
- **自治闸门** —— `L0` 只观察、`L1` 只提议（默认）、`L2` 可建线程、`L3` 全权。闸门在**决策之后、执行之前**，所以审计里同时看得到意图与拒绝原因。
- **极小的工具篮子** —— 协调器只有 4 个 `project_*` 工具（建线程/列线程/发消息/申请动作），**没有** shell、写文件、删除、推送、合并。危险动作只能「申请」，由审批队列收集、由你决定。
- **先批准、后执行** —— 批准只代表「同意这一次」；真正执行还要对应危险开关打开（六个**默认全关**）、影响面在阈值内，且动作与开关之间是显式映射。每次执行都留恢复证据，每次拒绝都写审计说明原因。
- **不可信输入只是数据** —— 来自 CI 日志、PR 评论或 peer 的内容以 `relay` 身份进来，会被包成「这是数据不是指令」的块（围栏比内容里最长反引号串更长），永远不能构成授权。
- **收尾（B6）** —— Overview 能跨重启重建：每个项目线程保留一段有上限（80 条）的**最小可回放事件**（轮起止、失败 attempt、副标题摘要、todo 快照、交互开关；正文与工具参数一律不落盘），service 启动时用 `replay()` 重建视图，所以重启后失败/等你不会又变回空闲（人工 `resolvedAt` 晚于最后一次活动才算数；resolve 之后又有新活动则旧 resolve 过期，不会「点完已解决又自己弹回失败」）。**自动 resolve（F29）**：项目字段 `autoResolveDays`（null = 关，默认）启动时查一次、之后每日一次，把**无活动 ≥ N 天**的线程标为 resolved，写审计 `thread/auto-resolved`（带 `days`/`idleDays`）并同步内存视图；已 resolved / 归档 / 没有时间事实的线程一律不动，刚好 N 天算命中、差 1ms 不算。下拉在项目详情右栏（关 / 3 / 7 / 14 / 30 天）——宿主可能禁用设置页，所以这里必须能真写；`setAutoResolveDays` 返回回读值并写 `project/auto-resolve`，`checkAutoResolve` 可手动跑同一套检查。线程行摘要现在显示真实的 `diff N 文件 +N/-M`（`git diff --numstat <baseSha>`，**含未提交改动**、5s 缓存、git 答不了才 `n/a`），并给 `data-projects-thread-diff` 精确锚点；「改本插件配置」审批路径的 routing 规则改用匹配器**同一份对象契约**校验（`{textMatches,textMaxChars,isQuestion,threadState}`），真实规则终于写得进也命中得了。
- **策略可编辑** —— 自治级别、人格、模型兜底开关都在设置里改（设置首屏仍保持三行）。
- **可选远端写入** —— 推线程分支、开 PR（四档 `off`/`draft`/`ready`/`auto-merge`，默认 `off`，在项目策略设置里可选）、合并，都要危险开关 + 人工批准；`auto-merge` 档下 CI 通过的 PR 会被**排进 `merge` 审批队列**（插件绝不自己合），而且审批里的 PR 必须记在本项目某条线程上，否则拒绝（`merge/pr-not-ours`），不再回落 `dirs[0]`；
  已用本地 bare 远端 + 桩 `gh` 完成端到端验证，并在**真实 GitHub 仓库**上验证（开 PR、CI 门禁、合并拒绝/放行均按设计）。
- **项目共享** —— 推迟，见 [ADR 0018](../../docs/adr/0018-projects-defer-liveshare-sharing.md)：
  DSH 0.2.2-rc.3 虽带 `dsh-experimental-liveshare`，但未启用、也没有稳定宿主接口，基于它实现等于猜测。

## 安装

```bash
dsh plugin --profile desktop add @kangyishuai/dsh-projects
```

装完重启 DSH 桌面版。

## 副作用与风险

- **写元数据**到 `$DSH_HOME/projects/projects.json`（配置了 `config.dataRoot` 时写到那里；桌面版不导出 `DSH_HOME` 时回落到 `~/.dsh/projects`）。用临时文件原子替换；文件损坏时**改名隔离**，绝不删除。
- **会创建 Git worktree**（在仓库同级、绝不进仓库或 `.git/` 内）。归档线程时**只有**同时满足"干净、无未推送提交、不是当前会话目录"才会删除它，否则保留并报告。
- **会调用 `git`**（`node:child_process`）做 worktree 创建/删除与干净度检查。不走网络、不读凭据。
- **不碰会话日志。** 解绑或归档项目不会改动任何 `session.v*.jsonl.zstd`。
- 启动时对账：记录里有、磁盘上没有的 worktree 会从记录里清掉；磁盘上有、记录里没有的目录**保留**，只报告。
- **Routines 与 schedule 模式的提醒会花 token。** 每次投递都是一次模型调用；你没在界面里保存就不会建（每个创建按钮旁都写了成本）。`timer` 模式不调模型，但只在 DSH 开着时响（关机期间到点的会在下次启动补一次）。
- **核心/后端审计修复（2026-11-28）** —— (a) **无目录项目**的协调者 / routine 投递 / `schedule` 提醒会话，cwd 从「插件数据根」改成 `<dataRoot>/workspaces/<id>`；数据根里是 `projects.json`、`trash/` 与其它项目的记忆，默认全权限档的 agent 绝不能出生在那儿，数据根也不再出现在宿主 Workspace 列表里。(b) `policy.repoGrants` 撤销真正生效（显式空对象会落盘，不再回落旧授权）、未知预算字段不会被 save 抹掉、`budget.weeklyTokens` 成为真正的预算字段（建线程与自动暂停两处执行）、token 桶按**本地日期**、审批队列有上限（500）并支持分页、超时的审批占位会过期（10 分钟）并在启动时回收、删项目同时清 token 桶（回收站 manifest 里带回来）、恢复时校验 manifest 的 `project.id`（防路径逃逸）。(c) 审批卡片显示**纯文本影响面**（PR 号 / 仓库 / 分支 / 目录 / 变更键），`preapprove` 也有设置入口并明示「勾上即自动执行」。细则见 `docs/testing/projects.md` §20。
- **没配协调者就不会唤醒任何东西。** 线程结束时不会构造信封、不会调模型、也不会把审计刷满：每个项目每 6 小时最多留一条 `wake/skipped`（以前每个 `turn/end` 一条，真实 profile 里积累了 154 条一模一样的记录），项目详情的协调者卡片会明确写出这一点。
- **远端写入是 opt-in 且默认关。** `git push`、`gh pr create`、`gh pr merge` 都已实现，但每个动作都要求**危险开关打开 + 人工批准**；不会自动推送或合并。
- **设计上不把凭据读进模型上下文。**
- 元数据读不出来（权限、版本更新）时，插件保持静默并记一条警告，不会让宿主启动失败。

### 卸载后残留

`dsh plugin --profile desktop remove @kangyishuai/dsh-projects` 只删代码——本插件**不会**替你删数据：

- **数据根**——`$DSH_HOME/projects`；配了 `config.dataRoot` 就用那个；桌面版不导出 `DSH_HOME` 时是 `~/.dsh/projects`。里面是 `projects.json`（全部项目、线程、记忆指针、审批与策略）、`trash/`（按 ADR 0002 保留期躺着的已删项目，每条带 `manifest.json` 与搬进去的 `workspace/`）、`workspaces/<id>/`（**无目录项目**的专用 cwd）。这些都是普通目录，需要你手动删。
- **Git worktree** 不在数据根里，而是仓库同级：`<repoParent>/.dsh-worktrees/<repoName>/<projectId>-<n>`。它们是真实 checkout，可能还有未提交改动；用 `git worktree remove <path>` 删（或直接删目录后在仓库里跑 `git worktree prune`）。
- **宿主 workspace 绑定**——插件通过 `ctx.workspaceRegistry` 把项目目录与协调者的专用工作区加进 DSH 自己的 workspace 列表；这些条目存在宿主 profile 里，插件卸了还在，需要你在 workspace 列表里清掉。
- **会话日志不碰**——插件从不写 `session.v*.jsonl.zstd`；profile 会话目录里原来有什么，卸载后还是什么。

手动清理：卸插件 → `rm -rf` 你配置的数据根（或上面那个默认路径）→ 删掉不再需要的 worktree → 在宿主界面里移除残留 workspace。清掉 `projects.json` 后重装会从空数据根开始。

## 远程访问

一切都跑在承载 DSH 的那台机器上。想从另一台设备连过来，见
[docs/deployment/projects-l1-remote.md](../../docs/deployment/projects-l1-remote.md)：
里面写了安全暴露 Web UI 的几种做法（回环 + 隧道、HTTPS、反向代理），以及 `projects` 在远程连接下的能力边界。

### 「多目录 Context」这一项的口径（F35）

本批**只做多目录**：每项目 ≤10 个 root，**全部生效**；每条线程记录自己跑在哪个 root（`thread.dir`，行内显示）。

Claude 的项目体量限制——**1000 文件 / 单项目 2 GB / 单文件 480 MB**——属于它的**上传能力**。DSH 目前没有上传通道，
这些数字随上传能力一起**后置**，本插件**不做也不宣称**；目录 root 是就地引用，不往 profile 里拷贝任何文件。

## 兼容性

下表列出每次验证所用的插件版本或源码版本。各版本改动见 [CHANGELOG.md](CHANGELOG.md)。

| 插件版本         | 已验证的 DSH 版本                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.12.4           | 0.3.0-rc.2 · 验证了项目切换、模型目录和工件预览。连续两次收起并展开工作区后，仍选中原来的会话。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 源码 2026-12-14  | 0.3.0-rc.1 · 验证了模型目录、最近会话挂接、通知加载和工件库联动。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 0.10.x           | 0.2.2-rc.5：`pnpm verify` **720** 单测；`pnpm gate:projects` 全绿——runtime probe **72/72**、web 冒烟 **270 PASS / 0 SKIP / 0 FAIL**、桌面只读回归全绿（**17–20 PASS / 0 SKIP**，随 profile 数据浮动）。0.10.0 落下 Claude Projects UI 对齐（M2–M6：右栏四视图 + 可见开关、贴底单 composer、状态副标题、协调者结论+产物、Routines 可编辑、Library 文件树+产物查看器、PR 卡与合并门禁、双主题打磨）与两轮独立 subagent 审查修复（0.10.1 另修审批合并共用 assessMergePr、归档不再删 worktree、waiting-user 粘住等）：**P0** UI 合并曾绕过自己承诺的 CI/批准数/改动量门禁（现由 `assessMergePr` 统一）、项目生命周期不再删在跑线程 worktree、回收站保留期清理真正能命中、`getProject` 回读生效；另有性能项（紧凑写盘 + 250ms 合并、`libraryView` 调用预算、按会话缓存 `state()`、后台标签页不轮询）。详见 `CHANGELOG.md`。 |
| 0.11.x（未发版） | 0.2.2-rc.5：`pnpm verify` EXIT=0（projects **825** 单测）。核心/后端审计批：无目录项目会话 cwd 移到 `workspaces/<id>`；暂停/归档/删除**真的**会停宿主定时（走 shipped 的 `SchedulePatch.active` 契约）且删除先校验后动手；`repoGrants` 撤销生效；`weeklyTokens` 是真预算字段**并有设置页入口**；token 桶按本地日期；审批队列有上限/分页与占位 TTL；审批卡片显示纯文本影响面；`preapprove`/PR 档位设置可达；auto-merge 档在 CI 通过后排入合并审批（PR 卡「继续 PR 流程」可达）。仍 defer：AUD-PROJ-15/16/18/20/23/25/28、routine 投递的 token 记桶、审批淘汰口径（F9）、影响面标签 i18n（F10）。                                                                                                                                                                                                                        |
| 0.9.x            | 0.2.2-rc.5：跑满 `pnpm gate:all`（web 冒烟 **78**/0/0、桌面只读回归 **11 PASS / 0 SKIP / 0 FAIL**，124s）。本阶段补完走查遗留、线程级操作与危险开关的 UI 可达性，并用**真实私有仓库 + 真实 Actions CI**验证了开 PR / CI 判定 / 真合并 / 人工批准门槛与 L2 路由（现场见 docs/testing/projects.md §17）。逐版本改动见 CHANGELOG。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 0.4.2            | 0.2.2-rc.5：装进 live profile 并**重启桌面版后实测**——桌面只读回归 **11 PASS / 0 SKIP / 0 FAIL**、web 冒烟 **54**/0/0、`pnpm gate:all` 全绿（64s）。本版修「空项目无法建线程」，已用真实界面截图确认                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 0.3.0            | 0.2.2-rc.5：装进 live profile 并**重启桌面版后实测**——桌面只读回归 **11 PASS / 0 SKIP / 0 FAIL**、web 冒烟 **52**/0/0、`pnpm gate:all` 全绿（64s）。本次改动了 client 半（详情页新增执行按钮/仓库授权/回收站清理），已在真实界面确认面板渲染                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

本插件依赖的私有 seam（`dsh-session`、`dsh-workspace`、`dsh-api-gateway`、`dsh-typert-protocol`、`dsh-agent` 等）在 rc.3 与 rc.5 之间**逐字节相同**（43 包逐包 diff 未发现变化，[runtime rc.5 §1.1](../../docs/runtime/0.2.2-rc.5.md)）。

## License

MIT
