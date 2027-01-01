# DSH 0.4.1-alpha.1 只读兼容审计（目标 0.4.0-rc.2）

2027 年 1 月 1 日在 macOS arm64 上，以 main `8ea83450` 的 8 个插件源码，对照 npm `@deepseek-ai/dsh@0.4.1-alpha.1` 的升级指南与宿主类型/源码做了只读审计。宿主面只安装到临时 npm surface；未修改仓库文件、未触碰 live profile、未启动隔离桌面，也未切换目标运行时。当前目标仍然是 [DSH 0.4.0-rc.2](0.4.0-rc.2.md)。

安装版 `docs/upgrade-guide/README.md` 的 `## v0.4.1-alpha.1` 节共 17 项。索引语义是 `v<T>` 描述离开 vT 到下一版的迁移；本轮同时核对了 alpha.1 包里的源码/类型，确认 `agentPresets.select`、`FsWriteOptions` 必填、`account/getState`、`dsh-tool-cua` 等变化已经反映在 alpha.1 宿主面。下文把这些条目作为 alpha.1 安装包下的前瞻兼容清单处理，**不表示 0.4.0-rc.2 已发生这些变化**。

**结论：静态检索没有发现 8 个插件因被移除的 Host API 或必填签名而无法加载的证据，但有两处源码级静态命中与新的 `ptc` 默认会话模式有关，另有数据/环境相关问题待验证，不能写成“8 个插件已兼容 0.4.1-alpha.1”。**

## npm surface 探针（实跑）

在临时目录安装 `@deepseek-ai/dsh@0.4.1-alpha.1` 后执行：

```bash
node scripts/probe-runtime.mjs --surface <临时宿主面>/node_modules
```

输出合计 **108 项：108 PASS, 0 WARN, 0 FAIL**。安装的 `@deepseek-ai/dsh` 为 `0.4.1-alpha.1`，Node 范围为 `^24.22.3 || >=26.13.1`；本次 `node -v` 为 `v24.22.3`。探针只验证它覆盖的宿主包/服务/slot 契约存在，不加载本仓库插件、不调用模型，也不替代桌面回归。

## 升级指南 17 项与宿主 API

| #   | 指南目录                                          | 变更摘要（宿主 API / 行为）                                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `v0.4.1-alpha.1/agent-preset-select`              | Host 移除 `ctx.agentPresets.recompose(agent.ctx, id)`；改用 `await ctx.agentPresets.select(agent, id)`，按 Agent 串行、检查 Session 锁并记录一次 `agent-preset/selected`，返回解析后的 preset ID；被锁定时抛 `agent-preset/locked`。                                                                                                                                                                                                |
| 2   | `v0.4.1-alpha.1/auto-review-response-review`      | Auto 模式按一次模型响应合并审查工具调用；`run_code` 整体审查（含内层 `tools.*`）。任一调用被拒则同一响应全部不执行；审查失败才询问用户。错误/结果文案与代码调整，新增 `AUTO_REVIEW_STOPPED`、`AUTO_REVIEW_USER_REJECTED`、`AUTO_PRESET_UNAVAILABLE` 等；移除 Auto 插件时在运行中把 Auto 会话切到 Workspace write（持久终端阻止收窄时 Full access）；`permission` 行需配置 `workspace-write` 与 `danger-full-access`。               |
| 3   | `v0.4.1-alpha.1/browser-binary-results`           | 浏览器侧一元 Remote 结果中的二进制从 `Uint8Array` 改为 `Blob`（含嵌套字段、`workspaceFiles.readBytes` 的整文件与范围读），Host 仍返回 `Uint8Array`；文档预览 `content.kind === 'bytes'` 时 `content.data` 也改为 `Blob`。                                                                                                                                                                                                           |
| 4   | `v0.4.1-alpha.1/cordis-bail-result`               | `ctx.bail()` / `ctx.serial()` 在第一个非 nullish 结果停止；监听器返回 `false` 现在会终止派发并成为返回值。移除 `isBailed` 导出；继续传播应返回 `null`/`undefined`。                                                                                                                                                                                                                                                                 |
| 5   | `v0.4.1-alpha.1/cordis-fiber-error`               | `CordisError` 更名 `FiberError`，增加跨副本 `FiberError.is()`；`INACTIVE_EFFECT` 拆成 `NOT_LIVE`（需 live fiber）与 `DISPOSED`（需未永久销毁）。                                                                                                                                                                                                                                                                                    |
| 6   | `v0.4.1-alpha.1/cordis-fiber-liveness`            | `fiber.uid` 弃用（销毁开始后为 `null`，身份用 `fiber.id`）；`assertActive()` 弃用，改为 `assertLive()`；仅 `LOADING`/`ACTIVE` 可注册 effect/listener/child；`runtime.fibers` 改为 `Set`；`schedule.submit` 守卫改用 `!fiber.isDisposed`；`PluginFiber` 需提供 `isLive`。                                                                                                                                                            |
| 7   | `v0.4.1-alpha.1/cordis-fiber-signal`              | live fiber 上取得的 `fiber.signal` 在进入 `UNLOADING` 时同步 abort（早于 `internal/status`）；`LOADING` 时保持到加载结束才 abort；abort 监听器不得改 fiber 状态（不得在其中 `restart()` / `dispose()`）。                                                                                                                                                                                                                           |
| 8   | `v0.4.1-alpha.1/cua-preset-tools`                 | 原生 Computer use 的 tool/instructions/skill 改由 preset 挂载 `@deepseek-ai/dsh-tool-cua` 提供；自定义 preset 与保存的插件列表需显式添加该行；`cua` / `cua_run_code` 由 `exposedTool` 选择；Minimal 不再默认提供，Chat/Minimal 省略。                                                                                                                                                                                               |
| 9   | `v0.4.1-alpha.1/deepseek-credential-sources`      | `ctx.deepseekAccount` 移除 `resolveRequestCredential`、`openChatHistoryExport`、三个通知方法及相关类型；浏览器通知 Remote 从 `account` 迁到 `accountNotifications`，由新 Host 包 `@deepseek-ai/dsh-deepseek-account-notifications` 提供；`deepseekAuth` 增加 `registerSource()` 与 `deepseek-auth/sources-changed`；`deepseekAccount` 增加 `authorize` / `parseApiResponse`。                                                       |
| 10  | `v0.4.1-alpha.1/file-creation-mode`               | `writeText` / `writeBytes` 第三参由可选 guard 改为必填 `FsWriteOptions`（`createMode` 必填，`expected` 可选）；省略或直接传 guard 报 `FS_INVALID_ARGUMENT`；`createMode` 取值 `0o000`–`0o777`，新文件受写入端 umask 影响（`writeBytes` 亦然），替换保留原权限位；SSH helper 协议升到 4、exec-host 协议升到 2.0。                                                                                                                    |
| 11  | `v0.4.1-alpha.1/inbox-admitting-projection`       | Host 增加 `admitting` 投影与 `AdmittingState` / `AdmittingWireState` / `InboxSettlement`（`InboxState` / `InboxWireState` 仍是纯队列）；客户端 `SessionSnapshot` 以 `inbox: InboxDisplay` 取代 `pendingSubmissions`，`PendingSubmissionPlacement` 去掉 `'transcript'`，`ChatFlowOwnerProps` 新增必填 `admittingInputs`；自定义 `conversation.chat.flow` 需在 `RunningStatus` 前渲染它。                                             |
| 12  | `v0.4.1-alpha.1/local-shell-providers`            | `dsh-bash-local` / `dsh-pwsh-local` 要求 peer `dsh-shell-local`（共享执行器另需 `dsh-timeout`、`dsh-error`）；移除 `assertServiceableBashConfig` / `assertServiceablePwshConfig`；用 `ctx.shell.resolve(request)` 校验配置并取得 spec；无效预算抛 `LocalShellError` / `LOCAL_SHELL_INVALID_CONFIG`；调用方取消与 timeout 的结果语义调整。                                                                                           |
| 13  | `v0.4.1-alpha.1/pi-ai-1-12-model-catalog`         | pi-ai 1.12.0 内置目录移除 22 个聊天模型、降低 11 个模型容量、把一个 OpenCode 模型改为纯文本；失效的 `modelOverrides` 会被报告，新增覆盖会被拒绝；仅含被移除 ID 的显式 `models` 条目失去目录默认值；需手动替换默认模型、preset、会话与覆盖配置。                                                                                                                                                                                     |
| 14  | `v0.4.1-alpha.1/schedule-cleanup`                 | Schedule 不再把存储与 Session controller 的清理失败合并成 `SOURCE_DISPOSAL_FAILED`，改由 Cordis 分开报告；`SourceErrorCode` 移除该成员；迁移要求删除相应分支，改为看 Host 日志并验证重启后的投递错误。                                                                                                                                                                                                                              |
| 15  | `v0.4.1-alpha.1/session-modes`                    | Web/Desktop 新会话默认 Agent Mode（`ptc`）；Standard 改名 Legacy 且默认禁用、Minimal 隐藏、内置 Creator（`cordis`）移除；旧 Standard/Creator 会话与定时任务按 Legacy 运行，日志保留旧 ID；`preset-cordis` 覆盖会被警告跳过，`presets/cordis.patch.yml` 导入失败；`agentPresets/list` 仍含 Chat；sdk-preset 默认 `ptc`，headless 默认 `run_code`。                                                                                   |
| 16  | `v0.4.1-alpha.1/sidebar-text-preview`             | 侧栏普通文本/源文件统一使用 Code viewer；viewer 缺失或加载/挂载失败时显示错误，内置 Plain text 选项移除；自定义 client 插件列表需安装并启用 `@deepseek-ai/dsh-client-ui-code-viewer` 与 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`；text renderer ID 从 `.../text` 改为 `.../code`。                                                                                                                                      |
| 17  | `v0.4.1-alpha.1/workspace-installation-directory` | Workspace controller 支持可选 `installationDirectory`（仅安装版 Windows desktop 设置）；`workspace/create`、`workspace/updateEnvironment` 遇到安装目录内/下的文件夹时先以 `workspace/installation-directory` 拒绝，请求带 `acceptInstallationDirectory: true` 才执行；`workspace/checkResources` 增加 `insideInstallationDirectory`；`IWorkspaces` 新增必填 `insideInstallationDirectory()`，`EditProjectDialogInjected` 同步新增。 |

## 逐插件静态矩阵

图例：`—` = 明确不涉及；`改` = 静态命中，需改或需明确降级；`验` = 无法静态确认，需隔离桌面/数据验证。

| #   | 指南项                           | advisor | artifacts | btw | casefile | next-step | projects | session-delete | session-rewind |
| --- | -------------------------------- | ------- | --------- | --- | -------- | --------- | -------- | -------------- | -------------- |
| 1   | agent-preset-select              | —       | —         | —   | —        | —         | —        | —              | —              |
| 2   | auto-review-response-review      | —       | —         | —   | —        | —         | —        | —              | —              |
| 3   | browser-binary-results           | —       | —         | —   | —        | —         | —        | —              | —              |
| 4   | cordis-bail-result               | —       | —         | —   | —        | —         | —        | —              | —              |
| 5   | cordis-fiber-error               | —       | —         | —   | —        | —         | —        | —              | —              |
| 6   | cordis-fiber-liveness            | —       | —         | —   | —        | —         | —        | —              | —              |
| 7   | cordis-fiber-signal              | —       | —         | —   | —        | —         | —        | —              | —              |
| 8   | cua-preset-tools                 | —       | —         | —   | —        | —         | —        | —              | —              |
| 9   | deepseek-credential-sources      | —       | —         | —   | —        | —         | —        | —              | —              |
| 10  | file-creation-mode               | —       | —         | —   | —        | —         | —        | —              | —              |
| 11  | inbox-admitting-projection       | —       | —         | —   | —        | —         | —        | —              | —              |
| 12  | local-shell-providers            | —       | —         | —   | —        | —         | —        | —              | —              |
| 13  | pi-ai-1-12-model-catalog         | 验      | —         | —   | —        | 验        | 验       | —              | —              |
| 14  | schedule-cleanup                 | —       | —         | —   | —        | —         | —        | —              | —              |
| 15  | session-modes                    | —       | —         | 验  | 验       | —         | 改       | —              | 改             |
| 16  | sidebar-text-preview             | —       | —         | —   | —        | —         | —        | —              | —              |
| 17  | workspace-installation-directory | —       | —         | —   | —        | —         | 验       | —              | —              |

## 逐条核对与证据

以下检索均覆盖 8 个插件的 `lib/`（含 `lib/client*.js`）与仓库根 `types/*.d.ts`；测试目录不计入生产结论。

1. **agent-preset-select**：无 `ctx.agentPresets`、`recompose` 或 `agentPresets.select` 调用。唯一相邻引用是 session-rewind 把 `agent-preset/selected` 映射为 `state.agentPreset`（[state-changes.js:18](../../packages/session-rewind/lib/state-changes.js#L18)）以及中英文标签（[client.js:174](../../packages/session-rewind/lib/client.js#L174)、`:400`）；btw 只在一段注释里提到 agent-preset。指南中的 `select` 仍记录同一事件名，因此不需要迁移。
2. **auto-review-response-review**：生产代码检索 `AUTO_|Auto review|auto-review|autoReview|auto_review` 无命中；8 个 `cordis.patch.yml` 都只挂载自身，无 `permission`、`auxiliary-model-auto-review` 或 `safeCalls` 配置。`projects` 的 `permissionPresets` 是 sandbox/approval 档位，不是 Auto 审查错误码/文案解析。
3. **browser-binary-results**：无 `readBytes`、`documentpreview`、`sidebar.right.tab.document`、`arrayBuffer` 或相关 `byteLength` 调用。`Uint8Array` 只出现在自有文件写入/加密内部；artifacts 的 Remote 合约层明确“返回值只放可 JSON 化的字段：Buffer 不上行，二进制一律给 URL”（[library.js:9](../../packages/artifacts/lib/library.js#L9)），client 的 `Blob` 只用于本地 `a[download]` 导出（[client.js:676-683](../../packages/artifacts/lib/client.js#L676-L683)）。projects 只调用 `workspaceFiles.scopeOf/list/search`（[library-view.js:234-236](../../packages/projects/lib/library-view.js#L234-L236)、`:417-419`），没有 `readBytes` 或文档预览 renderer。
4. **cordis-bail-result**：无 `isBailed`、`.bail()`、`.serial()`。四类事件订阅均不是会返回 `false` 的 bail/serial 监听器：`command/executed` 返回空（[advisor client.js:1753-1759](../../packages/advisor/lib/client.js#L1753-L1759)）；`session/event` 返回空（[next-step service.js:387-393](../../packages/next-step/lib/service.js#L387-L393)、projects 同）；`llm/stream` 是 waterfall，返回 `next()` 或 async generator；serial 的 `agent/created` 监听器返回 `undefined`（btw 的 async 回调 [subagent.js:252](../../packages/btw/lib/subagent.js#L252) 不返回 `false`；projects [service.js:598](../../packages/projects/lib/service.js#L598) 调用同步 `onAgentCreated`，该方法无布尔返回值 [service.js:1071-1112](../../packages/projects/lib/service.js#L1071-L1112)）。
5. **cordis-fiber-error**：无 `CordisError`、`FiberError`、`INACTIVE_EFFECT`、`NOT_LIVE`、`DISPOSED` 标识或 `@deepseek-ai/cordis` 导入。
6. **cordis-fiber-liveness**：生产代码无 `fiber`、`assertActive`、`assertLive`、`runtime.fibers`、`schedule.submit` 或 `PluginFiber` 引用。
7. **cordis-fiber-signal**：无 `fiber.signal`；插件只使用自己的 `AbortController`（advisor deadline、next-step service 等），没有持有 fiber signal 或通过 abort 事件改 fiber 状态。
8. **cua-preset-tools**：无 `tool-cua`、`cua_run_code`、`cua-mcp`、`tools.cua` 或 `\bcua\b` 引用；8 个 patch 都没有 preset/plugin 列表配置。btw 的 `subagents.startActivation` 也没有请求 CUA 工具。
9. **deepseek-credential-sources**：8 个包无 `resolveRequestCredential`、`openChatHistoryExport`、`getNotifications`、`getNotificationContent`、`reportNotificationEvent`、`accountNotifications`、`deepseekAuth` 或 `DeepSeekAccount` 引用。唯一相邻调用是 projects 的问候语读取用户名：`rpc.call("/api", "deepseekAccount/getState", ...)`（[client.detail-overview.js:214-223](../../packages/projects/lib/client.detail-overview.js#L214-L223)）；它不使用被移除的通知/凭据导出 API。alpha.1 宿主仍有 `getState`，生成的 Remote key 为 `account/getState`（`@deepseek-ai/dsh-deepseek-account/lib/typert.remote-client.d.ts:15,26`），服务绑定为 `('deepseekAccount', { namespace: 'account' })`（`.../lib/types/index.js:141`）。**相邻观察（不计入指南迁移）**：projects 调用的是 `deepseekAccount/getState` 字符串，而不是 `account/getState`；本轮未做桌面调用验证，不能据此断言 alpha.1 下该问候语路径必然失效，也不能排除 `/api` 另有兼容路由。
10. **file-creation-mode**：无 `ctx.fs`、Host `writeText` / `writeBytes`、`createMode` 或 `FsWriteOptions` 使用；`writeText` 命中全部是 `navigator.clipboard.writeText`。插件持久化走包内 `node:fs` / 自有原子写，与 Host 写入签名无关。alpha.1 `dsh-fs` 的 `writeText` / `writeBytes` 已要求第三个 `FsWriteOptions` 参数（`.../dsh-fs/lib/types/index.d.ts:252,270`）。
11. **inbox-admitting-projection**：无 `pendingSubmissions`、`admittingInputs`、`SessionSnapshot`、`PendingSubmissionPlacement`、`conversation.chat.flow`、`InboxDisplay` 或 `EMPTY_INBOX_DISPLAY` 引用。next-step 读的是 Host 的 `Agent.inbox.nextTurn/nextStep`（[service.js:162-171](../../packages/next-step/lib/service.js#L162-L171)），session-rewind 删的是 `agent.inbox.nextStep` / `remove()`（[agent-settle.js:60-65](../../packages/session-rewind/lib/agent-settle.js#L60-L65)）；alpha.1 的 `dsh-agent` `Inbox` 仍有 `nextTurn`、`nextStep`、`remove()`（`.../dsh-agent/lib/types/runtime-types.d.ts:69-100`），且指南明确 `InboxState` / `InboxWireState` 仍是纯队列。因此不涉及**客户端 SessionSnapshot** 的迁移。
12. **local-shell-providers**：无 `dsh-bash-local`、`dsh-pwsh-local`、`dsh-shell-local`、`ctx.shell`、`assertServiceable*` 或 `LOCAL_SHELL_INVALID_CONFIG` 引用。projects 与 casefile 的 `node:child_process` 只用于自己的 git/系统信息命令，不走 Host provider 包。
13. **pi-ai-1-12-model-catalog**：无 `@deepseek-ai/dsh-llm-pi-ai`/pi-ai 导入，也没有指南列出的被移除模型 ID。advisor 与 next-step 的默认 `provider`/`model` 是空串（[advisor settings.js:38-39](../../packages/advisor/lib/settings.js#L38-L39)、[next-step settings.js:50-51](../../packages/next-step/lib/settings.js#L50-L51)），运行时动态读取模型目录（projects [model-choice.js:18-27](../../packages/projects/lib/model-choice.js#L18-L27)、advisor `listModelsOf`/`modelInfo`）；但三者都会持久化用户已选的 provider/model。若旧设置里保存了被 pi-ai 1.12 移除的 ID，静态代码不能知道，需在隔离桌面用旧配置验证 `advisor`、`next-step`、`projects` 的降级提示/失败行为。故这三个包记为 `验`，不是代码硬命中。
14. **schedule-cleanup**：projects 是唯一大量使用 Host `schedule.*` 的包（创建/编辑/查询/运行/历史），但生产代码无 `SOURCE_DISPOSAL_FAILED` 或 `SourceErrorCode`。它只分类 `schedule_not_found`、`schedule_conflict` 与抛出的错误（[schedules.js:84-93](../../packages/projects/lib/schedules.js#L84-L93)）；alpha.1 `dsh-schedule` 的 `SourceErrorCode` 已是 6 个成员，不含 disposal 错误（`.../dsh-schedule/lib/types/source-types.d.ts:9`）。
15. **session-modes**：无 `preset-cordis`、`presets/cordis.patch.yml` 导入或显式 session mode 配置，8 个 patch 只插入自身。命中来自默认模式改为 `ptc` 后，嵌套工具调用的记录方式与部分插件的假设不一致：
    - **session-rewind（需改）**：文件追踪只收 `.write` / `.edit` / `.apply_patch`，且在 `contextOf` 中 `if (exec.parent !== undefined) return null;`（[file-tracking.js:501-504](../../packages/session-rewind/lib/file-tracking.js#L501-L504)；注释也写明“嵌套执行不追踪”[:9](../../packages/session-rewind/lib/file-tracking.js#L9)）。alpha.1 的 PTC 内层调用构造 `input` 时固定带 `parent: { token: exec.token, host: exec.host }`（`@deepseek-ai/dsh-tool-registry-ptc/lib/types/ptc.js:504-506`）。所以新 `ptc` 会话里 `run_code` 内部的写工具不会进入 `tools/execute` 追踪路径，文件快照缺这些改动，回溯恢复相应不完整。已有 Legacy/Standard 会话仍走旧路径，不受此条影响。
    - **projects（需改）**：thread/coordinator 通过 `sessionController.create({ cwd })` 创建、不指定 `agentPreset`（[thread-provisioning.js:123](../../packages/projects/lib/thread-provisioning.js#L123)、`:233`），在 Web/Desktop 下继承新的默认 `ptc`。它只监听顶层 `tool/call` / `tool/result` 来识别 `artifact` 调用并记录 `artifactRefs`（[service.js:651-686](../../packages/projects/lib/service.js#L651-L686)），并用顶层 `tool/call` 名字更新“最近工具”。alpha.1 的 PTC 内层工具只向 Session 追加 `tool/ptc-dispatch-start` 与 `tool/ptc-dispatch`（`.../dsh-tool-registry-ptc/lib/types/ptc.js:536,563`），顶层直接调用只有 `run_code`。因此项目线程里由 PTC 内层发起的 `artifact` 工具不会被自动归属到项目，工具副标题也会退化成 `run_code`。这是功能退化，不是加载失败。
    - **btw / casefile（待验）**：btw 通过 `subagents.startActivation` 创建子代理，未指定 `agentPreset`（[subagent.js:272](../../packages/btw/lib/subagent.js#L272)）；casefile 通过 `sessions.create({ cwd })` 创建 builder（[autonomy-actions.js:280](../../packages/casefile/lib/autonomy-actions.js#L280)；service 版本 [service.js:237](../../packages/casefile/lib/service.js#L237)）。两者都没有静态的 mode/preset 假设；casefile 的 builder 写门只按 `exec.agent.id` 拒绝自己的写工具（[tools.js:100-113](../../packages/casefile/lib/tools.js#L100-L113)），PTC 内层调用仍带同一 `agent`，静态上不冲突。但它们都会继承新的默认模式，真实行为需在隔离桌面复验。
    - 指南原文（`guide.zh.md`）：**“Web 和桌面端默认使用智能体模式（`ptc`）。……内置创造模式（`cordis`）已移除。”** 迁移说明还明确 **“新建插件任务使用 `ptc`”**、`preset-cordis` 覆盖被跳过、`presets/cordis.patch.yml` 导入失败。
16. **sidebar-text-preview**：无 `documentpreview`、`code-viewer`、`.../text` 或 `.../code` renderer ID；8 个 `package.json` 的 `dsh.client.inject` 没有 `dsh-client-ui-sidebar-documentpreview` / `dsh-client-ui-code-viewer`。artifacts 与 btw 只注册自定义 `sidebar.right.pane.tab`，不注册文档预览 renderer；advisor/next-step 只在 JSDoc 里提到 slot 提供的 `openFile`，没有调用。
17. **workspace-installation-directory**：无 `IWorkspaces`、`insideInstallationDirectory`、`acceptInstallationDirectory`、`EditProjectDialogInjected`、`ctx.workspaces.create` 或 `ctx.workspaces.updateEnvironment` 引用。**相邻观察（不计为签名命中）**：projects 创建协调者时直接调用 `workspaceRegistry.create(cwd, project.name)`（[thread-provisioning.js:242](../../packages/projects/lib/thread-provisioning.js#L242)）；alpha.1 的安装目录拒绝检查只位于 `WorkspaceCommands.create`（`.../dsh-api-workspace-controller/lib/types/commands.js:34-38`），而 `workspaceRegistry.create(path, title?)` 本身签名没有变化（`.../dsh-workspace/lib/types/index.d.ts:295`）。因此该路径不会触发 `workspace/installation-directory`，即新护栏不覆盖 projects 的这条创建路径。此行为只受安装版 Windows desktop 的 `installationDirectory` 影响，本轮未在 Windows 实测；是否需要改走带 `acceptInstallationDirectory` 的公开路径，属于产品/安全决策。

## 宿主行为备注（alpha.1 源码/类型已核对）

- `@deepseek-ai/dsh-fs`：`writeText(target, content, options: FsWriteOptions, ...)` 与 `writeBytes(target, data, options: FsWriteOptions, ...)` 的 options 已是必填（`lib/types/index.d.ts:252,270`）。
- `@deepseek-ai/dsh-agent-preset-registry`：`select(agent, agentPreset): Promise<string>` 存在（`lib/types/index.d.ts:158`），说明还写明变更会先发 `tools/change` 再记录 `agent-preset/selected`（`:150-151`），并可抛 `agent-preset/locked`（`:155`）；该包类型无 `recompose`。
- `@deepseek-ai/dsh-tool-registry-ptc`：PTC 内层调用的 `exec.parent` 固定存在（`lib/types/ptc.js:504-506`）；内层开始/完成的 Session 记录是 `tool/ptc-dispatch-start` / `tool/ptc-dispatch`（`:563` / `:536`），不是顶层 `tool/call` / `tool/result`。
- `@deepseek-ai/dsh-agent`：`Agent.inbox` 仍是带有 `nextTurn`、`nextStep`、`remove()` 的 `Inbox`（`lib/types/runtime-types.d.ts:69-100,206`）。
- `@deepseek-ai/dsh-schedule`：`SourceErrorCode` 当前为 `SOURCE_CLOSED | SOURCE_INPUT_TOO_LARGE | SOURCE_TASK_RECEIVER_UNAVAILABLE | SOURCE_TASK_UNAVAILABLE | SOURCE_TASK_BUSY | SOURCE_TASK_INACTIVE`（`lib/types/source-types.d.ts:9`）。
- `@deepseek-ai/dsh-deepseek-account`：`deepseekAccount` 仍是 service key，wire namespace 是 `account`（`lib/types/index.js:141`）；生成的 Remote key 含 `account/getState`（`lib/typert.remote-client.d.ts:26`）。通知方法由 `dsh-deepseek-account-notifications` 提供（该包 `typert.remote-client.d.ts:12-18`）。
- `@deepseek-ai/dsh-api-workspace-controller`：安装目录拒绝位于 `WorkspaceCommands.create`（`lib/types/commands.js:34-38`）；客户端 `IWorkspaces.insideInstallationDirectory(path)` 是必填（`lib/types/client/service.d.ts:124`）。

## 与目标 0.4.0-rc.2 的关系

- 当前目标运行时仍是 **0.4.0-rc.2**（[AGENTS.md](../../AGENTS.md#仓库性质)）。本审计不切换目标，不改 `AGENTS.md`、不更新根 README 徽章、不向 8 个插件的 README 兼容表添加 alpha.1 行，也不改 `types/*.d.ts` 的依据版本注释。
- 本文是前瞻只读审计；文中的 `改`/`验` 是升级到 alpha.1 时需要处理或验证的事项，不是 rc.2 的现存缺陷。CI/Nightly 仍按 rc.2 目标运行。
- 8 个插件本轮不改发布代码，不需要 Changeset；`pnpm probe:runtime` 对 alpha surface 的 108 PASS 只作参考证据，不替代 rc.2 或未来目标的桌面门禁。

## 未做隔离桌面实测与限制

本轮**没有**启动隔离桌面或 Electron，也**没有**在 alpha.1 宿主里装载 8 个插件、运行 `smoke:*` / `gate:all` / 真实模型调用；没有 Windows 环境。因此：

- `session-modes` 的两处 `改` 是源码级静态结论，未在隔离桌面复现；`btw` / `casefile` 的新默认模式行为未实测。
- `pi-ai` 的 `验` 取决于插件自有设置中是否保存了被移除的模型 ID；本轮未读取真实用户设置，也未用旧配置做桌面验证。
- `auto-review`、CUA preset、sidebar 文档预览和 Code viewer 没有在 alpha.1 桌面中用实际组合验证；本表只说明生产源码是否引用受影响 API。
- Windows 安装目录（`insideInstallationDirectory`）只做了源码路径核对，未做 Windows 安装版实测。
- `deepseekAccount/getState` 的相邻路径观察未做桌面调用验证。

## 若升级到 0.4.1-alpha.1（后续动作）

1. **session-rewind**：让文件追踪在 `ptc` 默认会话下追踪 `run_code` 内层写工具（或明确降级并在 UI/文档中说明），并补一个带 `exec.parent` 的 `tools/execute` 回归测试；同时补真实隔离桌面文件往返测试。
2. **projects**：适配 `tool/ptc-dispatch` / `tool/ptc-dispatch-start` 以恢复 artifacts 自动归属与工具副标题，或明确接受线程里内层工具不可见的降级；在隔离桌面用 PTC 会话验证线程/协调者。
3. **模型设置**：在升级前检查 advisor / next-step / projects 的已存 provider/model，替换 pi-ai 1.12 移除的 ID；必要时给 user-facing 诊断提示。
4. **workspace**：确认 projects 协调者直接 `workspaceRegistry.create` 是否需要改走带 `acceptInstallationDirectory` 的公开路径，并覆盖 Windows 安装版场景。
5. **目标切换前**：用隔离 `DSH_HOME`、独立 Electron `--user-data-dir` 和独立 CDP 端口跑 8 个插件的桌面回归与 `probe:runtime`；通过后才把本文件名升格为版本记录并同步目标引用与插件兼容表。
