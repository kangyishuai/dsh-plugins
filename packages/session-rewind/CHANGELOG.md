# @kangyishuai/dsh-session-rewind

## 0.8.8

### Patch Changes

- [#595](https://github.com/kangyishuai/dsh-plugins/pull/595) [`9183c1e`](https://github.com/kangyishuai/dsh-plugins/commit/9183c1e6fa5e842fc475059349f0941c54999571) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修复重启后私有存储权限与诊断版本显示：插件激活时立即初始化私有存储，重启后即使还没做任何回溯也会把 `<DSH_HOME>/session-rewind/` 及已有子目录收紧为 `0700`；初始化失败（例如符号链接或目录不可读）会记录 warning，并让本次启动维护 fail-closed 跳过孤儿清理与 blob GC，诊断也会反映初始化失败；初始化或占用读取失败时诊断显示「占用信息不可用」，不再显示误导性的全 0 占用。诊断现在显示安装包里的真实插件版本（随发布自动变化），并与数据格式（schema）版本分开显示；`health` 响应保留 `version: 1` 并新增 `pluginVersion` 与 `usageAvailable`。

## 0.8.7

### Patch Changes

- [#591](https://github.com/kangyishuai/dsh-plugins/pull/591) [`c73fda6`](https://github.com/kangyishuai/dsh-plugins/commit/c73fda6e95b2b8373ea219e978635b1c4a19c756) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 收紧会话回溯的插件私有存储权限：`<DSH_HOME>/session-rewind/` 及其子目录在初始化时创建或收紧为 `0700`（包含既有目录），私有数据根、固定子目录或私有父目录是符号链接时直接拒绝（fail-closed），不会跟随或修改链接目标；新写入的元数据、索引、快照 blob、审计日志与回收站/救援点 manifest 为 `0600`。工作区文件恢复仍按捕获时记录的 mode 写回，回收站和救援点中的用户文件副本也继续保留源文件权限。

## 0.8.6

### Patch Changes

- [#541](https://github.com/kangyishuai/dsh-plugins/pull/541) [`2fb8a8c`](https://github.com/kangyishuai/dsh-plugins/commit/2fb8a8c354e6bfd6dc59d6e8f46a1b8225bf98cb) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 适配 DSH 0.3.0-rc.1 的会话接口与原生方向键历史。开启插件召回后跳过已撤回的消息，关闭后保留宿主行为。修复只读候选工具注册后被立刻卸载的问题。

## 0.8.5

### Patch Changes

- [#484](https://github.com/kangyishuai/dsh-plugins/pull/484) [`635a812`](https://github.com/kangyishuai/dsh-plugins/commit/635a812d47ad44bab722102ce0ecb34f11a78f6c) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修复 deferred chunk 时序导致的回溯不可用（[#453](https://github.com/kangyishuai/dsh-plugins/issues/453) / [#466](https://github.com/kangyishuai/dsh-plugins/issues/466)）：`createStore` / `sanitizePrefs` / `createRecallCache` 在 chunk 就绪前不再返回 `undefined`（`store.set` 崩溃 → 抽屉打不开、设置分节崩、↑ 召回失效）。web 冒烟 63 PASS、桌面回归 35 PASS。

## 0.8.4

### Patch Changes

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 纯注释整理（无行为变化）：清掉最后 10 处**堆叠 JSDoc**（一段多行注释结束后紧跟另一段，
  多为方法搬走后留下的孤儿文档），并在 `scripts/check-architecture.mjs` 增加 **ARCH015**
  机器检查防止再长回来（`@typedef` 声明块例外）。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 原子写收敛为跨包统一实现（`lib/fs-atomic.js`，`pnpm check` 逐字节校验），修掉五处并发写互相踩的缺陷：
  
  - **固定临时文件名的并发写会互相截断/覆盖**：session-delete 的 journal / receipts / 偏好、
    next-step 设置、projects 的 store、advisor 的设置文件都改成唯一临时名（pid + 进程内序号 + 随机后缀）。
  - **回收站条目 meta 之前是裸写**：崩溃会留下「有数据但没 meta」的条目，只能进 unknown；改为原子写。
  - **删掉 `<trash>/.history`**：只写不读（恢复动作本身已进 audit 日志），升级前的旧文件不受影响。
  - 落盘 JSON 统一为「两空格缩进 + 结尾换行」；`projects` 的元数据仍是紧凑 JSON（体积/耗时考虑），
    只是换成了原子写原语。

- [#447](https://github.com/kangyishuai/dsh-plugins/pull/447) [`460593a`](https://github.com/kangyishuai/dsh-plugins/commit/460593a1e3a3090d83d6ff0a9fa83a63d4659167) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修（真机 web 冒烟抓到）：chunk 异步到达后，**惰性包装不会自己重渲染**，设置分节会一直停在 null。
  
  三个插件的 client 半各加一个极小的「chunk 就绪版本」订阅：
  `markChunkReady()`（装载成功时调用）+ `useChunkReady()`（包装组件里
  `useSyncExternalStore` 订阅），chunk 到货即触发一次重渲染。
  `AdvisorSettingsLazy` / `ProjectsSettings` / `RewindSettingsSection` 已接入。
  
  同时**回滚了两处越界拆分**（见下），因为它们在 `apply()` 里执行副作用，不能放进异步 chunk：
  
  - Revert "refactor(advisor): 命令面板与建议加载层搬进 chunk（Stage 6d）"
    —— 把 `settings.section` 注册一起搬走了 → 设置页「顾问」页签直接消失（真机冒烟 3 项红）。
  - Revert "refactor(session-rewind): 抽屉数据层搬进 chunk（Stage 6c）"
    —— 同一类风险（`apply` 期副作用进异步 chunk）。
  
  验证：`pnpm smoke:advisor` 16/16 PASS；三包单测 264 / 884 / 335 全绿；`pnpm verify` V=0。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 数据根解析收敛为跨包统一实现（`lib/paths.js`，逐字节副本由 `pnpm check` 校验），修正三处行为：
  
  - **永远返回绝对路径**：配置或 `$DSH_HOME` 为相对路径、或 `HOME` 缺失时，此前会返回相对路径或 `.dsh`，上层 `join()` 把数据写到进程当前目录；现在统一按进程 CWD 解析成绝对路径，`HOME` 缺失时用 `os.homedir()` 兜底。
  - **session-rewind 包内两处解析合一**：`service.js` 与文件引擎此前一个 `resolve` 一个不 `resolve`，同一份配置可能指向两个位置。
  - **casefile 探测 REA 版本**：两个候选路径（`$DSH_HOME`、`~/.dsh`）本来就是同一个概念，收成「数据根下的 `cordis.patch.yml`」一处。
  
  `config.dataRoot` 的既有语义保持不变（projects / casefile 里它仍然指插件自己的数据目录，README 已承诺）。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 纯注释整理（无行为变化）：清掉 29 处**堆叠 JSDoc**（一段注释结束紧接另一段），
  其中多数是方法被搬走后留下的「真孤儿」——文档描述的方法已不在原处，形成「文档说 A、代码是 B」。
  处理方式：真孤儿删除、叙事+签名两段式合并、params-only 孤儿删除；另把两条真约束
  （`#` 私有方法在 Cordis Proxy 下会抛、`gh` 必须能传 cwd）并入正确的文档位置。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：三处「从宿主上下文取服务」的实现升级为跨包规范副本
  `host-service-lookup`（`cross-cutting.md` 规格 + 逐字节块，ARCH008 机器锁）。
  它是「两条路都试、任何异常都退化成 undefined」这条规则的唯一权威——不是随手写的容错。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：收窄「只在本文件用」的导出面 —— 这些符号从未被同包其它文件、测试或脚本引用，
  去掉 `export` 后模块的公开面与实际契约一致（累计 advisor 15 / btw 5 / casefile 18 / next-step 12 /
  projects 48 / session-delete 10 / session-rewind 10）。顺带删掉 projects 里唯一的死常量 `ARTIFACT_KINDS`。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修复（取证面可靠性）：审计日志 `audit.jsonl` 现在**有上限并滚动**（2 MB → `audit.jsonl.1`，
  旧 `.1` 覆盖），读侧同时读滚动历史与当前文件。此前该文件无界增长（一次回溯写十几条，长期跑会把
  数据根撑爆）；追加也改为进程内串行，避免并发写让两行 JSON 交错、读侧整行丢弃。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（纯增量）：审计记录在写入路径上自动补 `ts`（ISO 8601），与 `session-delete` 的口径一致。
  历史字段 `time`（毫秒）保留、读侧两者都认——ADR 0027 的「最小信封」只约束**新**记录，
  不做字段改名迁移（审计是取证面，迁移出错就是销毁证据）。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部结构整理（无行为变化）：`files.js`（1866 → 1470 行）的**捕获层**抽成 `lib/capture.js` ——
  工具写入 → entry 的全部护栏（大小上限、二进制、符号链接、工作区外、`.git`/`node_modules`、
  存储闸、skipped entry 落盘、自动清理通知）；纯路径校验独立成 `lib/workspace-path.js`。
  新增 5 条捕获层单测（逐条护栏都断言「原因 + 落盘的 skipped entry」）。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：一次回溯的「聊天影响面」四数字（`removedCount` / `removedMessageCount` /
  `tokens` / `crossesOpenToolCall`）收敛到 `plan.js` 的 `chatImpact()`。此前执行响应、审计记录、
  预览回执、agent 工具四处各算一遍，漂移时不会报错，只会让「用户看到的回执」与「落盘的审计」不一致。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部结构整理（无行为变化，W1 完结）：`files.js` **2731 → 368 行**，拆成 9 个职责单一的分层模块 ——
  `store-io`（存储/布局）、`restore-plan`（计划）、`capture`（捕获护栏）、`apply`（写回与回滚）、
  `rescue`（救援点）、`trash`（回收站）、`audit`（审计）、`gc`（容量治理）、`workspace-path`（纯路径校验）
  与 `reasons`（原因词表）。`files.js` 只剩常量与装配，对外 `createFileStore` 形状不变。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部结构整理（无行为变化）：孤儿清理不再自己拼插件数据布局，改为消费调用方注入的
  `paths`（即文件引擎的 `store.paths`），未注入时用 `paths.js` 的 `pluginDataDir` 兜底。
  同一棵数据树现在只有一个布局所有者；新增 1 条「布局可注入」的单测。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部结构整理（无行为变化）：`files.js`（1470 → 950 行）的**救援点层**与**应用层**分别抽成
  `lib/rescue.js`（创建/列出/恢复/丢弃救援点）与 `lib/apply.js`（按计划写回、失败回滚、收尾审计）。
  应用层的依赖全部显式注入（计划层、救援点层、捕获层的路径校验、审计写入口），执行顺序与回滚语义不变。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部结构整理（无行为变化）：`files.js`（2256 → 1866 行）的**计划层**抽成 `lib/restore-plan.js`
  （normalizeQuery / currentStateOf / 哈希比对 / planRestore / summarize），计划不再与写盘回滚混在一起；
  `SKIP_REASONS` / `CONFLICT_REASONS` 这两个对外词表独立成 `lib/reasons.js`（两层共用一份），
  `messageOf` / `isSeq` 收敛到存储层。新增 5 条不经编排层的计划层单测。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部结构整理（无行为变化）：文件引擎的**存储层**从 `files.js`（2731 → 2256 行）抽成
  `lib/store-io.js` —— 布局（paths/session/trash/rescue/blob 路径）、原子写、blob 与 entries 读写、
  `FileStoreError` / 失败码 / `safeSegment` / `hexOf` / `errorCode`。编排层（捕获、plan、rescue、apply）
  只依赖这一层的返回对象；`orphans.js` 与本模块因此共用同一份布局。新增 5 条存储层单测。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修复（数据可解释性）：回收站面板**静默跳过**「manifest 缺失/损坏」的条目。ADR 0002 要求未知条目
  保留并告警——静默跳过会让「面板里少一条」和「已经清干净」无法区分，而目录还占着磁盘。
  现在会 `console.warn` 一句（与 artifacts 口径一致），条目本身保持不动。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：「是不是真人用户消息」的判定收敛为 `plan.js` 的**唯一实现**
  `isHumanUserMessageEvent`（`countVisibleMessages` 与候选消息列表改为复用它）。
  `file-tracking.js` 保留一份等价副本（它的文件头规定刻意不 import 任何东西以便单测），
  由 `test/user-source-single-source.test.js` 保证两边逐形状一致。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 设置/偏好的「读 → 合并 → 写」改为进程内按文件串行（`serializeByPath`，随原子写规范副本一起分发）：
  
  - 此前同一个设置文件被两处并发保存时（设置页 + 命令、两个面板同时改），后写的会把先写的字段吞掉。
    受影响：advisor 设置、btw 设置、next-step 设置、session-delete 界面偏好。
  - 单纯整份替换不需要排队（原子写本身是原子的），只有读-改-写需要。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化，除非历史上有遗漏）：审计记录的 `action` 字段成为**显式必填**——
  写入点守卫（扫描所有 `appendAudit({…})` 调用逐块断言含 `action`，负向验证过），
  以及 `appendAudit` 内的兜底归一化（缺 `action` 时写 `unknown` 而不抛错，审计失败不该让业务失败）。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：`client.js` 里 13 处逐字相同的「异步数据空状态」三行
  （`loading:false` / `errorKey:null` / `errorParams:null`）抽成 `EMPTY_ASYNC_STATUS`，
  各点再补自己的字段。文件 6,417 → 6,394 行，ARCH006 基线同步收紧。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：`/rewind` 命令的**分支决策**（both 模式的预览/确认/冲突判断、运行中会话拒绝、
  回执拼装）从 `service.js` 回到它该在的 `command.js`（`createRewindCommandHandler`，依赖注入
  `preview` / `executeRewind`）。service 1,070 → 1,021 行；解析、分支、文案三个面现在同处一文件。

- [#442](https://github.com/kangyishuai/dsh-plugins/pull/442) [`c44fe33`](https://github.com/kangyishuai/dsh-plugins/commit/c44fe33ecf57196364c599016d95d7223a83f900) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化，除加载期降级）：回溯**模型层**（状态 store / cut 解析 / 草稿召回 / 各类归一化与
  影响面判定 / 格式化，69 个纯函数 + 2 个 store hook，1,490 行）搬进同包 chunk
  `lib/client.rewind-model.js`，`createRewindModel(deps)`（ADR 0030 Stage 6a）。
  `client.js` 4,862 → 3,931 行（净 −931；两轮累计 −2,463）。
  
  - client 侧对 67 个仍被引用的函数保留**同名转发包装**（chunk 未就绪返回 undefined）；
  - `activeSession` / `DoubleEscape` / `useStore` 等两边都要用的声明**留在 client**，chunk 通过 deps 取；
  - `client.test.js` 里的 `applyHarness`（第二套 vm 沙箱）补上 `require.async`。
  
  验证：`pnpm probe:client-chunk --plugin session-rewind` → `rewindModel: true`；
  session-rewind 单测 335 pass；`pnpm verify` V=0。

- [#436](https://github.com/kangyishuai/dsh-plugins/pull/436) [`3708ec6`](https://github.com/kangyishuai/dsh-plugins/commit/3708ec61b7b53f65f130691e8a092a6015b4514b) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化，除加载期降级）：回溯 UI 组件（确认浮层 / 候选列表 / 对话框 / toast /
  抽屉四个页签 / 设置分节 / 会话头部入口，1,704 行）搬进同包 chunk `lib/client.rewind-views.js`，
  `createRewindViews(deps)`（ADR 0030 Stage 5c）。`client.js` 6,394 → 4,862 行（净 −1,532）。
  
  - 测试通过 `__test` 的具名导出调用这些组件，所以 client 侧保留了 19 个**同名转发包装**：
    名字与签名不变，测试无需改动；chunk 未就绪时包装渲染 null。
  - 设置分节的依赖是 `apply()` 里运行时赋值的，改为 chunk 内部持有 + `setSettingsSectionDeps()`
    推送（组件自带兜底），client 侧在 apply 与 chunk 到货两处推送。
  - 两个 vm 测试桩补上了 `require.async`（读文件 → 同 sandbox 执行 → factory 结果 → 同步 thenable）。
  
  验证：`pnpm probe:client-chunk --plugin session-rewind` → `rewindViews: true`；
  session-rewind 单测 335 pass；`pnpm verify` V=0。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：`isSubagentSession` 升级为**跨包规范副本**（第 7 个概念 `subagent-session`）——
  两个包判断「是不是子代理会话」用的是同一组宿主事实（`header.origin === "subagent"` 或
  `header.delegationDepth > 0`），以前是两份自由副本，现在由 ARCH008 逐字节锁住，漂移立刻红灯。

## 0.8.3

### Patch Changes

- [#395](https://github.com/kangyishuai/dsh-plugins/pull/395) [`bb21324`](https://github.com/kangyishuai/dsh-plugins/commit/bb21324258c09e0ce858f455ee3a072bc5c3d85f) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 复审 p3-nits 收口（N1/N2/N3 有用户可见行为变化；N4 只收紧测试）。
  
  - **N1 回溯记录里的文件动作行**：`trash-restore` / `trash-clear` 这类 file-mode 审计行以前按 `mode`
    归一化成对话，时间线显示「对话 · 撤回 0 条上下文记录 · 约 0 token」。现在按动作显示徽章
    （「回收站恢复」/「清空回收站」）与文件口径 meta（「从回收站恢复 {restored} 个文件」/
    「永久删除 {cleared} 个文件 · {bytes}」）；清空行不再渲染恒 0 的「文件：还原 0、回收站 0…」四态行，
    改为可展开的顶层路径列表（新行已有 `files.cleared` / `bytes` / `paths` 字段）。普通对话行与
    救援点行不变。
  - **N2 启动 GC 的诊断**：任一会话 entries 读不出来时本次 GC 仍 fail-closed（一个 blob 都不删），
    warn 现在列出出问题的会话 id（原来只报数量），并补单测；README 中英补「修复前 blob 保留」的运维含义。
  - **N3 从救援点恢复的部分失败**：与回收站恢复同款——服务端部分失败时从 `error.details.files` 取
    restored/failed，显示「已恢复 N 个文件，M 个失败」并刷新救援点与审计列表，不再用通用错误盖掉
    已恢复数量；通用失败（如 `rescue-not-found`）仍按错误码提示并保留确认行。
  - **N4（只改测试，无行为变化）**：`test/overlay-focus.test.js` 的 fake DOM 改为从真实
    `RewindOverlay` 渲染树推导焦点目标（不再手工设定谁带 autofocus）；「真实组件不再产出 autofocus」
    这类 mutation 现在会红。

## 0.8.2

### Patch Changes

- [#390](https://github.com/kangyishuai/dsh-plugins/pull/390) [`0739782`](https://github.com/kangyishuai/dsh-plugins/commit/0739782b72efa5f4fb1ca6328422f175080b7ed7) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 复审 P3 收口：四个插件的用户可见 / 低风险可验证 nits（不含纯重构）。
  
  - **advisor（回执视觉间距）**：回执/轻提示仍贴 composer 上沿，但 `gap` 量的是 `[data-composer-input]`
    顶部，而 composer 卡片顶部还高约 8px（卡片内边距/边框），实际卡片视觉间距只有 4px。`TOAST_LAYOUT.gap`
    12 → 16（= 目标视觉 8px + 卡片 8px），回退 24px / resize / ResizeObserver 路径不变；补「输入框
    top=700 时回执底边到卡片顶 = 8px」断言与 7×8 视口/位置扫描的不变量测试（`bottom ≥ 24`、
    `bottom + maxHeight + edge == viewport`）。
  - **projects（注释/实现一致性）**：`routineDraftAfterCreate` 注释承诺「失败 / 无结果保留输入」，
    实现只挡 `{ok:false}`；补 `!result` 分支并加 `null` / `undefined` 断言（生产路径不可达，属防御性对齐）。
    Debug 分区保存状态行注释补上「通知开关」（N1 修复后它也走同一行）。均为注释/防御性对齐，无用户可见行为变化。
  - **casefile（概览卡 p/q）**：概览卡渲染条件从服务端 `overview.summary` 改为结构化事实
    （`projects / obligations / openUnknowns / byKind`），宿主不返回 summary 时不再整卡消失；无义务时
    `obligations 0/0 closed` / `义务 0/0 已关闭` 改为「义务：已关闭 0 / 共 0」/「obligations: 0 of 0 closed」
    （total>0 文案不变）。渲染断言中英两套，含「无 summary 仍有卡」「空对象不渲染」两个反向用例。
  - **session-rewind（复审 N3/N4/N10/N11）**：
    - N3 回收站「清空」内联确认补默认聚焦：主按钮在执行前带 `data-modal-autofocus`（执行中回落「取消」），
      浮层焦点 effect 增加清空状态依赖，并用内联确认优先的选择器避免被抽屉页签抢走焦点。
      `test/overlay-focus.test.js` 真跑 `RewindOverlay` 的 effect 驱动五态焦点；改回旧选择器或去掉新
      deps 时该测试会红（复审 M4 不再存活）。
    - N4 缺失 trash id 改用新错误码 `session-rewind/trash-not-found`（中英文案「回收站记录不存在…」），
      不再误报「部分文件处理失败」；部分恢复失败时从 `error.details.files` 取 restored/failed 数量，
      显示「已恢复 N / M 失败」并刷新回收站与审计列表。
    - N4 线缆形状修复（复审 B1）：本插件 `rethrowRemote` 原先把 details 包成 `{ details: … }` 交给宿主
      `RemoteError`，而 rc.5 签名第三参就是 details（gateway 原样透传）→ 客户端拿到双层包装，
      `trashPartialOf` / `conflictPathsOf` / `failedPathsOf` 全部读不到。抽 host-free `remoteFailureOf(error)`
      平铺 details 后，部分恢复 toast 才真正可达；新增「service → gateway → client」契约测试
      （把包装改回去时 5 条测试红）。
    - N10 启动/维护 GC 对 entries 读失败 fail-closed：任一会话 `readEntries` 失败就本次不删任何 blob
      （返回 `skipped: "entries-unreadable"`），service 记 warn；超软上限流程遇到 skipped 停止再删 anchor。
    - N11 历史 audit 行（0.7.0 及以前，缺 `removedMessageCount`）在 History 页签改用中性「撤回 N 条上下文
      记录」文案，不再把节点数标成「用户/助手消息」；新行口径不变。
  
  已知竞态（非本批引入、本批不修）：设置自动保存不做串行化/去抖，快速连续修改时最终落盘值不一定是最后
  一次操作、过期响应依赖各插件自己的保存序号/状态行兜底。该限制已如实记录在
  `docs/testing/projects.md`「已知（自动保存非串行）」与 `docs/testing/session-rewind.md`
  「已知竞态（非本批引入，如实记录）」，后续单独立项处理。

## 0.8.1

### Patch Changes

- [#380](https://github.com/kangyishuai/dsh-plugins/pull/380) [`483e815`](https://github.com/kangyishuai/dsh-plugins/commit/483e8151a7867aff613bfa967b5cba0fa2787f8d) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 插件身份（U1-01/U1-19）：8 个包在 `locale/en.json`、`locale/zh.json` 根对象新增 `meta.title` / `meta.description`（英文短描述 + `scripts/index-meta.json` 的中文描述），并用 `"./locale/*.json": "./locale/*.json"` 通配把 locale 目录加进 `exports`（宿主经 Node 解析器读 locale，通配能覆盖未来新增语言，漏文件会让整套 meta/icon 丢失），让「插件 → 已安装」不再只显示 npm 包名 + 英文长描述；每个包新增自绘 `icon.svg`（36×36、透明背景、无文字），在 `package.json` 顶层 `icon` 声明并加入 `files`，8 个插件的图标互不相同。`scripts/check-plugins.mjs` 新增对应机械检查（exports 通配/覆盖、locale 身份与索引源一致、icon 存在/白名单/体积/文件头）。已在 DSH 0.2.2-rc.5 隔离桌面实例实测（暗色主题、中文界面），并用真实 `readPluginMeta()` 复核 8/8 无 error。

- [#382](https://github.com/kangyishuai/dsh-plugins/pull/382) [`95ec48e`](https://github.com/kangyishuai/dsh-plugins/commit/95ec48e24132a310e70928fa4ea5d1c76d887487) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 设置分节的保存方式与反馈统一（用户模拟 U1-10）：
  
  - 每个设置分节固定一行保存状态（`data-<plugin>-settings-status`，`data-state` = `clean` / `dirty` / `saving` / `saved` / `error` / `readonly`），中英双语。
  - 显式保存（advisor / btw / projects 预算）：无改动时保存按钮禁用并显示「已保存」；有改动显示「有未保存更改」；失败显示「保存失败：原因」，按钮仍可重试。
  - 自动保存（session-delete / session-rewind / next-step / projects 策略开关）：落盘后短暂显示「已保存」再回落「· 已保存」；失败显示原因并给可点的重试入口（`data-<plugin>-settings-retry`）。
  - casefile 的诊断分节明确标为只读（「无可保存设置」），不再让人找不到保存按钮。
  - `artifacts` 没有 `settings.section`（只提供右栏工具页签），本次不涉及、不发版。
  - projects 额外保留既有「预算已保存：{summary}」回执（`data-projects-settings-b3-result`，`pnpm smoke:projects`
    有断言），与统一状态行并存；通知开关也改走状态行，不再各自一套反馈。
  - 保存失败后的重试/迟到响应严格绑定**保存时的 projectId**：切换项目会作废旧 pending（草稿/错误态/重试），
    状态行提示「项目已切换，请重新保存」，不会把上一次的 patch 写到另一个项目上。
  - advisor 保留旧锚点 `data-advisor-dirty`（dirty 时出现，语义不变），错误原因也进状态行。
  - 已知（不做）：自动保存**不是串行队列**——同一项目连续快速修改时，最终以最后一次成功的写为准；
    过期响应按保存序号 + projectId 丢弃，不会污染状态行或写错项目。
  - 存储与 RPC 契约未改，只改界面反馈与按钮可用性；每包新增 `test/settings-save-status.test.js`（node:vm 驱动真实 client 组件）。

## 0.8.0

### Minor Changes

- [#366](https://github.com/kangyishuai/dsh-plugins/pull/366) [`66fa453`](https://github.com/kangyishuai/dsh-plugins/commit/66fa453310e2d9299429ba099c89cd676e144302) Thanks [@kangyishuai](https://github.com/kangyishuai)! - session-rewind 审计剩余 P2/P3 收口（AUD-REW-04/06/07/08/09/10/11 + P3 选做），并修复用户模拟发现的 **回溯不可持久**（USIM-U3-01）：
  
  - **重启后仍截断**：冷启动时 chat builder 可能在「当前会话未知」时创建，旧实现把 null 会话 id 永久捕获；`cuts` RPC 又会在宿主 resume 完成前失败一次并被静默吞掉，导致重启后对话流里被撤回的消息重新可见、面板却仍标「已撤回」。现在 builder 在 rebuild 时动态解析并记住会话 id，`cuts` 拉取失败会有限次退避重试，打开回溯面板时也会补种一次。宿主 replay 侧已用真实 v4 日志 + `foldSurface` 验证：marker 的 `surfaceOp.replace` 会让模型上下文保持截断（物理格式把 `sourceEventSeqs` 压缩成 `[start,end]` 区间属正常编码）。
  - **确认框**：新增「可恢复」一行（撤回内容留在已撤回页签；文件写入前建救援点、新建文件进插件回收站）；主按钮默认聚焦（不可执行时回落到取消）、Tab 在框内环绕、关闭后焦点归还触发元素。
  - **回收站有了入口**：`listTrash/restoreTrash` 暴露成 Remote，并入面板「救援点」页签（可恢复，恢复前先建 rescue-of-rescue；也可在影响面预览后清空并写 `trash-clear` 审计）。
  - **`/rewind @<seq> both` 不再直接写文件**：先回执影响面（文件数/跳过数/可恢复性），必须显式带 `confirm` 才执行；会话运行中一律拒绝（提示改用界面确认框）。
    - **迁移说明（破坏性行为变化，故本版本按 minor 发布）**：旧用法 `/rewind @<seq> both` 原先会直接执行；升级后它只回显影响面，执行需 `/rewind @<seq> both confirm`；会话运行中请改用界面确认框（它会先停止当前回合并展示完整影响面）。
  - **被跳过的文件可见**：符号链接 / 工作区外 / 排除目录 / 捕获失败也落 `skipped` entry（相对路径），预览按原因分组报数，成功 toast 报跳过数；`file-tracking` 不再忽略 `recordChange` 返回值。
  - **编排可测**：`executeRewind` 状态机下沉到 `rewind-flow.js`（preview → 救援点 → marker → apply → 部分失败 → 审计），补 14 条单测；删除生产未使用的 `*Response` 死代码，`service.test.js` 改名为 `operations.test.js`。
  - **P3**：恢复侧 8 MiB stat 预检（不再整块读超大文件）、marker 失败丢弃救援点、收回被创建的空目录、诊断文案中英双语、设置低频项与诊断收进「更多设置」、启动时清一次无引用 blob（`gc-blobs` 审计，`gcOnStartup: false` 可关）。
  - **裸 `/rewind` 打开插件自己的候选对话框**（USIM-U2-26）：宿主 `commandUi.decorate` 的 `popupSelect` 在这条路径上实测 ↑/↓/Enter 失效，改用宿主支持的 `ui.kind:"action"`，直接复用与 `Esc` `Esc` 同一套候选对话框（键盘导航、搜索、只列会话消息）。
  - **统计口径统一**（USIM-U2-20）：toast/确认框写「截断 N 条上下文记录（撤回 M 条用户/助手消息）」，面板与回溯记录用同一个 M，不再出现同一动作两个数字。
  - **面板提供「选择消息回退」**（USIM-U2-10）：抽屉不再只能关掉再点行内 ↶；头部提示 + 按钮直接关闭面板并打开候选列表。
  - **追踪范围写进确认框**（USIM-U2-03 / U3-08）：「无文件变更」改为「本轮没有可追踪的文件改动」，并常驻一行说明只追踪本会话工作目录内 `write` / `edit` / `apply_patch`，bash/脚本、子代理与工作区外改动不追踪。
  - **诊断计数如实**（USIM-U3-06）：健康检查曾用 `readAudit({ limit: 1 })` 再把长度当条数，审计永远显示 1 条；现在按真实行数统计（上限 1000，超出显示「至少 N 条」），检查项构造下沉到可单测的 `health.js`。
  - **测试/门禁**：web 冒烟新增 10 条确定性断言（48→58）、桌面只读 +9（51→68 静态断言中只读分节）、`--deep` 新增「修改还原 / 删除文件 / 冲突拒绝」8 条（**脚本未在本分支运行**）；`docs/testing/session-rewind.md` 修正「文件模式已自动化」的失真表述并补 §2.7 重启复核步骤。
  
  - **本批未做 / 后续**：AUD-REW-18（偏好从 localStorage 迁到数据根）defer，原因是需要新增 host 侧配置读写 RPC + 旧 localStorage 迁移，且只影响 `dsh web`（端口随机）的偏好持久性，与本批安全修复无耦合；复审 N3（回收站内联清空确认的默认聚焦）、N4（回收站错误码语义/不可达 partial toast）、N8（`commandUi` `ui.kind:"action"` 未进 runtime 文档/探针）、N9（本 defer 已在此写明）、N10（启动 GC 对 entries 读失败的 fail-closed）、N11（历史 audit 行旧口径回落）均为 P3/P4 follow-up，未在本 PR 阻塞。

### Patch Changes

- [#373](https://github.com/kangyishuai/dsh-plugins/pull/373) [`8d8fe50`](https://github.com/kangyishuai/dsh-plugins/commit/8d8fe502b48bad0789d580c3f4b6e9e384193678) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 确认框默认焦点修正（真机抓到的 §7.4.2 偏差）：打开时预览还在 loading，主按钮 disabled、「取消」拿 `data-modal-autofocus`；预览到达后 autofocus 回到主按钮，但聚焦 effect 只在 overlay 打开时跑一次，焦点就永远停在「取消」上。现在 effect 依赖 `previewLoading/executing/loading`，状态变化会重新聚焦当前 `data-modal-autofocus`。

- [#356](https://github.com/kangyishuai/dsh-plugins/pull/356) [`519537d`](https://github.com/kangyishuai/dsh-plugins/commit/519537dd0a3c70181f25b741d258f05410595244) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修复 2026-11-28 只读审计里的三处 P1 与一处 P2（含独立复审收窄/加固）：
  
  - **AUD-REW-01 孤儿清理不再误删真实会话数据**：枚举存活会话时不再用安全字符集过滤宿主的工作区目录名（`--Users-…--` 首字符是 `-`，旧实现把 46/46 个工作区都滤掉，`existing` 恒为空，每次插件加载就把 `sessions/ trash/ rescues/` 全删）。现在按目录结构枚举（会话目录是叶子目录，`sessions/<workspace>/<session-id>/`）：宿主布局不是该形态（扁平、多一层嵌套、中间层用 project id 等）时得到 0 个存活 id，视为「枚举失败」；**逐 workspace 护栏**——某个非空 workspace 里一个能识别的会话目录都没有，或混进了「不像会话目录」的安全字符集条目（混合/局部未知布局），也记为 `incomplete`/`unknownWorkspaces`；任一 workspace 不可读同样 `incomplete`。这些情况都跳过清理并记 warning，不再当成「全部都是孤儿」。不认识的插件条目保留、列入 `unknownIds` 并告警（诊断里也计数）。启动清理仍然保留，但先把 dry-run 计划写审计（`cleanup-orphans-plan`）再执行，删除失败逐条记录并告警。
  - **AUD-REW-02 删除的文件会被还原（收窄版）**：`planRestore` 只对「agent 删除」（`afterHash === null`）或「上一次回溯自己把该 afterHash 移入回收站」的缺失文件生成 restore 动作并允许重建（父目录 `mkdir -p`）；外部删除的已改动文件仍按 ADR 0007 决策 5 / 冻结设计 §2.3 报 `missing` 冲突、整体拒绝，不静默复活（「上次回溯移入回收站」的重建依赖回收站记录仍在，回收站记录被保留策略清理后会退化为 `missing` 冲突）。预览/确认框新增「其中 N 个文件已被删除，将按记录重建」。重命名（delete + add）回退后源名字恢复、目标名字进回收站。
  - **AUD-REW-03 第二次回溯不再被上一次回溯挡住**：恢复计划改按「目标状态」判定——当前已等于 `beforeHash`（或新建路径已不存在）视为已满足、不产生冲突；当前内容等于该路径记录过的某个状态（例如上次回溯的结果）时继续还原，只有真正既不是 before 也不是任何记录状态的内容才报 `modified-externally` 冲突。
  - **AUD-REW-05 恢复侧补上 canonical 路径校验**：`applyRestore` / `restoreRescue` / `restoreTrash`（以及回滚）在每次写入前共用 `assertWriteTarget`，对父目录重跑 `realpath` + 工作区包含检查、`lstat` 拒绝 symlink。这关掉「计划/预览 → 执行」和「面板任意时刻点恢复」的长窗口；校验与写入之间被并发替换目录不在本插件防护范围（纵深防御，不是沙箱）。

## 0.7.0

### Minor Changes

- [#96](https://github.com/kangyishuai/dsh-plugins/pull/96) [`d3873e7`](https://github.com/kangyishuai/dsh-plugins/commit/d3873e7dcc3d76657207c867684440a2b25adbd8) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 把「设置」从回溯抽屉里挪出来，做成 设置 → 会话回溯 分节：
  
  - 抽屉只剩三个会话级页签（已撤回 / 回溯记录 / 救援点），不再和主操作抢同一个面板。
  - 偏好（默认回退范围、每页数量、列表确认、输入框召回）与诊断（只读工具、数据目录与占用）
    统一放进设置分节，和其它插件的设置页形态一致。
  - 旧状态里的 `settings` 页签会安全回落到「已撤回」，不会白屏。

## 0.6.2

### Patch Changes

- [#72](https://github.com/kangyishuai/dsh-plugins/pull/72) [`695a2c6`](https://github.com/kangyishuai/dsh-plugins/commit/695a2c6d460c16bd4b773f34f5267dc3d18855ee) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Fix unreadable primary button text in the dark theme and the remaining theme-token misuses in the injected stylesheet.
  
  `--dsw-alias-brand-primary` is DSH's inverted surface colour (near-black `#0f1115` in the light theme, near-white `#f9fafb` in the dark one), not a saturated brand accent. The confirm button paired it with a hardcoded `color: #fff`, so in the dark theme it rendered white-on-white at **1.05:1** and its label was invisible. The button now uses the host's semantic pair, `--dsw-alias-button-primary-fill` + `--dsw-alias-label-primary-foreground` (18.1:1 dark / 18.9:1 light), and `--dsw-alias-button-primary-hover` replaces the `brightness()` hover hack.
  
  Same class of problem elsewhere in the stylesheet:
  
  - Link and action buttons (`加载更早`, the toast action, audit and rescue actions) used `--dsw-alias-brand-primary`, which equals the body text colour in both themes, so they had no link affordance at all. They now use `--dsw-alias-link`; the toast action uses `--dsw-alias-toast-label` plus an underline, because the toast surface is dark in both themes and `--dsw-alias-link` would be 2.86:1 there.
  - `--dsw-alias-state-warning-primary` does not exist in the host theme (the real name is `--dsw-alias-state-warn-primary`), so four rules silently fell back to a hardcoded `#c08a2e` that never followed the theme. Warning *text* now uses `--dsw-alias-state-warn-label` (the host's own text token) and the confirmation border uses `--dsw-alias-state-warn-primary`.
  - Three more non-existent tokens are replaced with the real ones: `--dsw-alias-border-secondary` → `--dsw-alias-border-l3` (timeline rail), `--dsw-alias-bg-primary` → `--dsw-alias-bg-layer-2` (timeline dot ring, which previously fell back to `transparent` and disappeared), `--dsw-font-mono` → `--ds-font-family-code`.
  
  Regression guards: a unit test now asserts that the injected stylesheet only references host tokens that really exist and never pairs an inverted fill with a hardcoded white foreground, and the desktop read-only suite computes the confirm button's WCAG contrast in the real Electron renderer (24 assertions now, was 23).

## 0.6.1

### Patch Changes

- [#68](https://github.com/kangyishuai/dsh-plugins/pull/68) [`0fd4faa`](https://github.com/kangyishuai/dsh-plugins/commit/0fd4faa2c8ed893961d9b4bffac29ba0efd5ba5d) Thanks [@kangyishuai](https://github.com/kangyishuai)! - macOS：回溯抽屉与确认框声明 `data-window-drag-exclude`。此前浮层覆盖页头时，拖动浮层会变成拖动整个 DSH 窗口（0.2.2-rc.2 上用真实鼠标拖动复现并复验修复）。

## 0.6.0

### Minor Changes

- [#38](https://github.com/kangyishuai/dsh-plugins/pull/38) [`9753de2`](https://github.com/kangyishuai/dsh-plugins/commit/9753de2a0466317d25d0a67f93bc9f262e05d7cf) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Add non-destructive composer prompt recall: bare `↑` / `↓` in the focused composer walks back and forth through the prompts you already sent in the session (first-line gated, draft stashed and restored at the bottom, IME- and menu-safe), filling the draft only — it never rewinds, sends or writes to the session log. Wired through the host's fixed-input channel instead of registering shortcuts, with a Settings toggle and bilingual docs (ADR 0008).

## 0.5.1

### Patch Changes

- [#35](https://github.com/kangyishuai/dsh-plugins/pull/35) [`01070d1`](https://github.com/kangyishuai/dsh-plugins/commit/01070d1f53e78aed4bc162de2123b23488264b9c) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Repository description and topics now cover both plugins (rewind and delete), so the packages are discoverable from the GitHub side as well.

- [#33](https://github.com/kangyishuai/dsh-plugins/pull/33) [`0246dee`](https://github.com/kangyishuai/dsh-plugins/commit/0246dee767b972bedbb87ff197de229344199e5f) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Ship the README screenshots to npm and keep them sanitized: the confirmation dialog and the rewind panel are generated from a throwaway DSH home containing only a synthetic workspace and session, cropped to the dialog/panel, and have their PNG metadata stripped. No documentation or behaviour change.

## 0.5.0

### Minor Changes

- [#25](https://github.com/kangyishuai/dsh-plugins/pull/25) [`bc13a04`](https://github.com/kangyishuai/dsh-plugins/commit/bc13a0411afd51cd74dc612a5b9633277b2a128d) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Keep every open view of a session in sync after a rewind.
  
  Rewinding in one tab (or window) now immediately hides the withdrawn rows in other views of the same session, without a reload. After a successful rewind the plugin publishes a small notice through `localStorage`; other same-origin views pick it up on the `storage` event and re-read the authoritative cuts from the host — the notice itself is never trusted for rendering, so a stale or forged payload can only trigger an unnecessary refresh.

## 0.4.0

### Minor Changes

- [#18](https://github.com/kangyishuai/dsh-plugins/pull/18) [`1ee4490`](https://github.com/kangyishuai/dsh-plugins/commit/1ee44900f534752b5b82f7713e68a8ca3c4fe5cf) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Rewind history as a timeline, and warn when a rewind would leave session state behind.
  
  - **History → timeline.** The History tab is now a vertical timeline instead of a plain list. It merges rewinds and rescue-point file restores (file restores are now audited too), newest first, with a mode/kind badge, counts, file results and expandable paths.
  - **Session-state hint.** The confirmation dialog now lists session state changed inside the withdrawn range — plan mode, goal, todo list, model selection, permission/sandbox presets, agent preset, scheduled tasks, working directory — and says plainly that rewinding only withdraws messages and does **not** roll that state back.
  
  Both are informational: no extra writes, no behaviour change to the rewind itself.

## 0.3.0

### Minor Changes

- [#16](https://github.com/kangyishuai/dsh-plugins/pull/16) [`7cda33a`](https://github.com/kangyishuai/dsh-plugins/commit/7cda33aa327a195c2374db322e3aebb25bc928c2) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Add a read-only agent tool, `session_rewind_candidates`.
  
  The model can list the messages this conversation can be rewound to (optionally filtered) and preview the impact of rewinding to one of them — how many messages would be withdrawn and whether an unfinished tool call would be truncated. The tool never rewinds, never touches files and never appends to the session log; the actual rewind stays a user action in the UI. Disable it with `readOnlyTool: false`; diagnostics now reports whether it registered.

## 0.2.0

### Minor Changes

- [#14](https://github.com/kangyishuai/dsh-plugins/pull/14) [`fb07180`](https://github.com/kangyishuai/dsh-plugins/commit/fb0718078e5864187435b5a3cac9c0aed3cac3fc) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Rewind through a running turn, and resend right after rewinding.
  
  - A running turn no longer blocks rewinding: the host cancels it (`keepInbox`), waits for idle, drops queued steering messages, then re-plans against the settled surface. The confirm dialog explains this and shows progress instead of refusing.
  - Optional "send this message again right after rewinding" for conversation-only rewinds (off by default), for one-click retries.
  - Audit entries and the toast record whether a turn was stopped and how many steering messages were dropped.
  - Set `cancelRunning: false` to restore the old refuse-when-busy behaviour.

## 0.1.1

### Patch Changes

- [#11](https://github.com/kangyishuai/dsh-plugins/pull/11) [`64822d3`](https://github.com/kangyishuai/dsh-plugins/commit/64822d3cc734524818d55441f7be6a6960543134) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Clean up plugin data for sessions that no longer exist (entries, trash and rescue points) on startup, and report orphan data in the diagnostics tab. Audit history is kept.

## 0.1.0

### Minor Changes

- [#9](https://github.com/kangyishuai/dsh-plugins/pull/9) [`5e4ee0d`](https://github.com/kangyishuai/dsh-plugins/commit/5e4ee0d285ded285857a44802b1b75eb82014199) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Initial release: in-place conversation rewind with an optional file mode.
  
  - Two entries: `Esc` `Esc` opens a searchable candidate dialog, and a ↶ button sits next to Copy on every user message. Both open a dry-run preview (message count, token estimate, scope).
  - Conversation rewind is append-only: one `session-rewind` marker replaces the target and everything after it on the model-visible surface, the log keeps every event, and the composer is refilled with the target text (draft never overwritten).
  - File mode restores files changed by `write` / `edit` / `apply_patch` in the withdrawn turns using pre-write snapshots, refuses to overwrite externally changed files, creates a rescue point before writing (with rollback on failure), moves files created after the target to a plugin trash, and keeps bounded retention/GC.
  - Rewind panel: Withdrawn messages (search, copy, put back in composer), History (append-only audit), Rescue points (restore files), and Settings/diagnostics.
  - `/rewind` / `/rewind @<seq> [chat|both]` commands, image refill, busy/subagent/compaction refusals, and zh/en UI.
