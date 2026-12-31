# @kangyishuai/dsh-advisor

## 0.6.11

### Patch Changes

- [#603](https://github.com/kangyishuai/dsh-plugins/pull/603) [`4c06903`](https://github.com/kangyishuai/dsh-plugins/commit/4c06903fc71f6d9e617ece093cc1c3b5058ed2a9) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 收紧 advisor 的私有存储权限：在 POSIX 上，插件激活/构造时会创建或收紧 `<dataRoot>/advisor` 为 `0700`，并把已知数据文件（`usage.jsonl`、`usage.jsonl.1`、`advice.jsonl`、`decisions.jsonl`、`decisions.jsonl.1`、`budget.json`）及可识别的原子写临时残留收紧为 `0600`；`<dataRoot>/advisor.settings.json` 及其可识别临时残留收紧为 `0600`。迁移只改权限、不改内容；公共 `<dataRoot>` 本身绝不 chmod（仅缺失时按默认权限创建），未知顶层/`advisor/` 内未知条目（含未知符号链接）与硬链接不迁移，已知路径的符号链接/非目录/非普通文件 fail-closed 并只 warn、不阻断启动。每次私有读写都经过异步守卫：目录逐段 lstat 拒绝符号链接/非目录/越界并以 `0700` 创建缺失段，并发创建遇到 `mkdir EEXIST` 会重新 lstat 确认真实目录（符号链接/普通文件 fail-closed）；文件读写使用 `O_NOFOLLOW` 并按 fd 复查类型，写入/追加/原子写拒绝符号链接、非普通文件与 `nlink > 1` 硬链接；读取不安全路径抛稳定的 `AdvisorStorageError`（调用方按既有语义告警降级），缺失返回空。`appendPrivateJsonLine` 保留滚动语义（超过阈值 rename 到 `.1`，旋转失败继续往旧文件追加）并让滚动目标同样受守卫，滚动后的 `.1` 也为 `0600`。设置、账本、建议、预算池、决策日志与 `AdvisorService` 激活路径全部接入；`dataRoot` 是公共、可共享的 DSH 数据根，只有 `<dataRoot>/advisor` 是插件专用私有目录（以及插件自有的 `<dataRoot>/advisor.settings.json`），公共 dataRoot 及其上层符号链接不 chmod、不作为私有越界边界；`pluginDataDir` 不适用。`pnpm advisor:review` 也通过同一守卫读取决策日志（符号链接/越界 fail-closed，缺失与坏行语义不变）。这些模式保证只在 POSIX 上成立（Windows 跳过整组权限测试）。

## 0.6.10

### Patch Changes

- [#572](https://github.com/kangyishuai/dsh-plugins/pull/572) [`a953eea`](https://github.com/kangyishuai/dsh-plugins/commit/a953eea52850520486a98799de9ef2e446c10d0a) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 适配 DSH 0.4.0-rc.1：projects 的 Library 文件面改用 `workspaceFiles.scopeOf` 与绝对坐标，routine/提醒在可确定唯一工作区时改用 `workspaceId`；session-delete 的 `workspace/session-stop` 载荷改为 `sessionIds`；advisor 移除已删除的 `agent/request-error` 统计分支，并在 `dsh.client.inject` 补上拆分后的 `@deepseek-ai/dsh-client-commands`。

## 0.6.9

### Patch Changes

- [#541](https://github.com/kangyishuai/dsh-plugins/pull/541) [`2fb8a8c`](https://github.com/kangyishuai/dsh-plugins/commit/2fb8a8c354e6bfd6dc59d6e8f46a1b8225bf98cb) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 适配 DSH 0.3.0-rc.1 的会话存储接口，恢复顾问加载和建议记录读写，同时兼容原有会话接口。

## 0.6.8

### Patch Changes

- [#501](https://github.com/kangyishuai/dsh-plugins/pull/501) [`b46f6fb`](https://github.com/kangyishuai/dsh-plugins/commit/b46f6fb337618d370f5dd2056cd441e5364ea228) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 统一字节数 / token 数的显示格式（B-8，ADR 0032）：按 1024/1000 进档，缩放后 <阈值保留一位小数并去掉 `.0`（如 `1 MB` 而不是 `1.0 MiB`）、≥阈值取整，`999.5` 进位，非法值统一为 `0 B` / `0`。此前各包单位名（KB vs KiB）与精度不一致。

## 0.6.7

### Patch Changes

- [#482](https://github.com/kangyishuai/dsh-plugins/pull/482) [`ad76242`](https://github.com/kangyishuai/dsh-plugins/commit/ad76242a9818918ef49cf1e0effcfe38f67fc119) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 命令回执（`[data-advisor-receipt]`）在宿主不广播 `command/executed` 的版本上不再缺失：除事件外再兜底监听**新增**的命令节点（宿主锚点 `[data-chat-flow-kind="command"]`），只处理注册之后出现的节点，刷新历史不会补弹。修复 [#469](https://github.com/kangyishuai/dsh-plugins/issues/469) 的桌面回归断言。

## 0.6.6

### Patch Changes

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：client 半里「槽位 props 没有 `t` 时的兜底」此前有 4 份拷贝
  （3 份 `passthroughKey` + 1 份 `fallbackTranslate`，其实是同一策略），收敛成一个 `tOf(props)`；
  兜底语义写在一处——**原样返回键，宁可显示键名也不假装翻译过**。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：`/advisor` 命令处理（子命令解析 → 改设置 / 跑顾问 / 出报告 / 体检 → 拼回执，
  121 行）从 `service.js` 拆进 `lib/command-handler.js`，能力显式注入。`service.js` 1,359 → 1,267 行，
  只剩 RPC 与装配。

- [#435](https://github.com/kangyishuai/dsh-plugins/pull/435) [`2d8d1a0`](https://github.com/kangyishuai/dsh-plugins/commit/2d8d1a042ec1ef97e2df9eff75ed24d123792176) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：把 2,134 行的设置分节 chunk 再拆一片（ADR 0030 Stage 5b）。
  
  | 文件 | 行数 | 说明 |
  | --- | --- | --- |
  | `client.advisor-settings.js` | 1,707 | 设置分节组件本体（状态 / 加载保存 / 渲染装配） |
  | `client.advisor-fields.js` | 565 | **新增**：字段原语（group/subgroup/fieldShell/数字/开关/下拉/模型/强度） |
  | `client.js` | 3,334 | +31 行装载与注入（已按 `oversizeAdjustments` 登记） |
  
  字段原语原是组件闭包内函数（23 个闭包引用），改用「env 每帧注入」：`buildAdvisorFields(fieldsEnv)`
  解构后**调用点一个都没改**。两片现在都在 2,000 行以内，之前的中间态基线登记已删除。
  
  `chunk-inventory` 守卫同时升级为**跨包**扫描（不再只盯 projects），并排除文档里的示例文件名。
  验证：`pnpm probe:client-chunk --plugin advisor` → `advisorFields`/`advisorSettings` 均 true；
  advisor 单测 264 pass；`pnpm verify` V=0。

- [#448](https://github.com/kangyishuai/dsh-plugins/pull/448) [`9f75f6a`](https://github.com/kangyishuai/dsh-plugins/commit/9f75f6a06280dc6eb99cea3ca60178e2a9a954cd) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化，除加载期降级）：**数据模型层**（RPC 返回值归一化与解释 / 设置草稿比较合并 /
  金额与计数格式化 / 路由与回执解析，49 个纯函数，1,196 行）搬进同包 chunk
  `lib/client.advisor-model.js`（ADR 0030 Stage 6g）。`client.js` 3,358 → 2,455 行（净 −903）。
  
  按第 9 条铁律的正确切法：先扫副作用（`ctx.` / `React.useEffect` / `addEventListener`）排除，
  只搬纯函数；13 个被设置分节共用的常量留在 client、chunk 用 deps 取；
  client 侧用运行时解析的函数表（`deferredChunkTable`）接线，避免 stub 固化。
  
  验证：`pnpm probe:client-chunk --plugin advisor` → 三片全 true；advisor 单测 264 pass；
  **`pnpm smoke:advisor` 16 PASS / 0 FAIL**；`pnpm verify` V=0。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 测试补充（无行为变化）：为跨半手抄常量补对照测试 —— advisor 的 `COMMAND_NAME`（命令名漂移会让
  提示与实际注册的斜杠命令对不上）、session-delete 的 `BATCH_CHUNK`（分块超上限会「全选后点了没反应」）。
  约定写进 `docs/plugin-conventions.md` §7.7.5。

- [#434](https://github.com/kangyishuai/dsh-plugins/pull/434) [`b325689`](https://github.com/kangyishuai/dsh-plugins/commit/b325689d7d8538794da3f8e00c21c41b3ff0305c) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化，除加载期降级）：设置分节 `AdvisorSettings`（2,054 行，占 client.js 39%）
  搬进同包 chunk `lib/client.advisor-settings.js`，`createAdvisorSettings(deps)` 注入 35 项模块级
  常量与纯函数；client 侧用 `AdvisorSettingsLazy` 惰性包装（组件身份稳定，chunk 未到达时渲染 null）。
  `client.js` 5,267 → 3,303 行（净 −1,964）（ADR 0030 Stage 5a 跨插件推广）。
  
  新 chunk 2,134 行属搬迁中间态（>2,000 新文件上限，已按规矩在基线登记），下一阶段继续拆。
  真机/自动化验证：`pnpm probe:client-chunk --plugin advisor` → `advisorSettings: true`；
  advisor 单测 264 pass；`pnpm gate:all` 8/8 插件全绿。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：设置文件补上结构版本 —— `SETTINGS_SCHEMA_VERSION = 1` 与
  `DEFAULT_SETTINGS.schemaVersion`，归一时恒写当前版本。没有版本号时，「旧文件里的旧默认值」和
  「用户显式选择」无法区分，改默认值就等于改用户设置。纯增量字段：旧文件没有它也能读。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - **用户可见文案变化**：成本行里的 token 数改为 K/M 两档（1.2M tokens 现在显示 `1.2M`，
  此前显示 `1234.0k`）。同时把该纯函数抽成 `lib/format.js` 并补单测（挡住「该进位没进位」的写法）。
  
  跨包说明：`btw` 有一份口径相同、档位更全的实现（`btw/lib/format.js`，K/M/B/T）；两个包不共享
  运行时依赖（ADR 0025），因此各留一份，差异记录在 `docs/architecture/tasks.md §5` 的 B-8。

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

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 删除已无调用方的旧实现与死线缆面（纯删除，无行为变化）：
  
  - advisor：删掉 4 个零调用的 Remote 端点（state / settings / routes / report）。客户端用的
    9 个方法保持不变，删完后声明与调用严格 1:1。
  - next-step：删掉被 `generation-budget.recoveryFor` 取代的 `prompt.recoveryPlan`（两套恢复词表合一）。
  - projects：删掉 worktree V1 删分支判据（@deprecated、生产零调用，`git branch --merged` 两向误判）；
    `shouldDeleteBranchV2` 更名为 `shouldDeleteBranch`。测试专用参照实现移出 `lib/`。
  - btw / session-delete / casefile：删掉零调用导出（`parseInline`、`NOTICE_STATES`、
    `describeTrashRoot`、`DEFAULT_SETTINGS` re-export），两个仅文件内使用的函数收回 export。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 删除最后一批全仓零引用的导出（纯删除，无行为变化）：
  
  - advisor：`CURRENCIES`（币种校验由 `normalizeCurrency` 内联实现）
  - casefile：`findPageTarget`（CDP 目标发现，awaitLogin 内部用自己的轮询）、
    `OBLIGATION_STATUSES` / `CHECK_VERDICTS` / `PROJECT_STATES`（校验用内联字面量）
  - projects：`FORGET_KINDS`（forget kind 校验内联）、`FREQUENCY_LABELS`、`SCHEDULE_ACTIONS`
  
  删前逐个确认它们声称的规则仍然存在，删的是「只剩注释价值的旧脚手架」。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：收窄没有调用方的导出（advisor 7 个、artifacts 2 个），并新增
  `scripts/test/export-surface.test.js` 守住「`lib/` 的导出必须真的有人用」。
  `export` 会掩盖死代码（TS 的 `noUnusedLocals` 对导出符号不生效）——本轮收尾后全仓此类导出为 0。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：三处「从宿主上下文取服务」的实现升级为跨包规范副本
  `host-service-lookup`（`cross-cutting.md` 规格 + 逐字节块，ARCH008 机器锁）。
  它是「两条路都试、任何异常都退化成 undefined」这条规则的唯一权威——不是随手写的容错。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：**本地日键**升级为跨包规范副本 —— `advisor/lib/day.js` 的 `dayKey` 与
  `projects/lib/store.js` 的 `localDateKey` 合并为同一份实现（统一命名 `localDateKey`），
  规格写进 `docs/architecture/cross-cutting.md`，由 ARCH008 逐字节锁定（新增「发现式」检查，
  带同名标记的副本自动受锁）。数据格式里的 `dayKey` 字段名保持不变（那是存储契约）。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修复（内存缓慢增长）：两处「每会话一张表」补淘汰上限 —— `advisor` 的每会话回合表（512 条）与
  `next-step` 的曝光去重表（4096 条）。宿主没有会话关闭事件可挂，这类表只增不减；长跑进程里会随
  会话数累积。淘汰策略在注释里写明了各自治什么（回合号重数 / 极老会话曝光可能重复计一次），
  均不影响正确性。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 设置/偏好的「读 → 合并 → 写」改为进程内按文件串行（`serializeByPath`，随原子写规范副本一起分发）：
  
  - 此前同一个设置文件被两处并发保存时（设置页 + 命令、两个面板同时改），后写的会把先写的字段吞掉。
    受影响：advisor 设置、btw 设置、next-step 设置、session-delete 界面偏好。
  - 单纯整份替换不需要排队（原子写本身是原子的），只有读-改-写需要。

## 0.6.5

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

## 0.6.4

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

- [#383](https://github.com/kangyishuai/dsh-plugins/pull/383) [`ca82d56`](https://github.com/kangyishuai/dsh-plugins/commit/ca82d5697132a2a7b5abb3e0cd53cfeac9ce1d0e) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 发版后真机复审发现的一组用户可见缺陷：
  
  - **advisor（P2，遮挡输入区）**：命令回执/轻提示原来固定在 `right:24px;bottom:24px`，1280×820 有会话时
    回执盖住 composer（y=700–736）与发送按钮（y=748–782）。改为渲染时测量 `[data-composer-input]` 顶部、
    `bottom = innerHeight - composerTop + 12`（无 composer 回退 24px），resize / composer 变高时重算；
    回执 `max-height` 按可用空间收缩，避免顶出视口。纯函数（`toastBottomOffset` 等）有单测，桌面冒烟新增
    「回执与 composer/发送按钮无重叠」几何断言。
  - **projects（O1/O3/O4）**：① 列表页删除项目后回收站区块不即时刷新（仍显示「回收站是空的」直到整页刷新）——
    删除成功 bump `trashEpoch`，回收站按 `reloadToken` 复用既有 `listTrash` 路径重载；② Routine 删除没有确认框
    （会撤掉宿主定时任务并丢历史，违反 ADR 0002）——新增一行影响面（routines 名/频率/宿主 scheduleId/投递状态/
    不可恢复性）、默认聚焦主按钮、Esc/取消，确认后才执行；③ Routine 创建成功后表单不清空、容易重复建——
    成功清空名字/指令并把频率/时间回默认，失败保留输入。
  - **casefile（A5）**：概览卡渲染服务端中文 summary 与原始 kind 枚举（`binary × 1`）。改为按结构化字段 +
    locale 组装摘要，kind 走本包既有 `vocab` 中英映射；补 i18n parity 与真实页面渲染测试（中英两套断言）。
  - **btw（B7）**：`/btw` 执行回执是 `div + onClick`，键盘不可达。改为 `role="button"` + `tabIndex=0` +
    Enter/Space 触发、默认聚焦环样式；点击开面板的既有行为与 toast 样式不变。
  - **session-delete（O2，真机复审归到 projects 条目但代码在本包）**：删除确认框写「正在运行，会先停止」，
    但侧栏同一会话显示「空闲」——`plan.live` 实为「会话已在本机宿主进程注册」而非「回合在跑」。影响面改述为
    「本机已打开，会先关闭」（英文 `open in this window; closed first`），不再声称正在运行；确认时 digest
    校验继续拦截预览后变化。
  
  另修正两条与本次改动无关、但会让 `pnpm verify` 随本地时段/并行负载随机变红的既有计时用例
  （advisor 账本恢复注入可测时钟、btw 设置保存态改状态轮询），生产行为不变。

## 0.6.3

### Patch Changes

- [#352](https://github.com/kangyishuai/dsh-plugins/pull/352) [`5a9bc5b`](https://github.com/kangyishuai/dsh-plugins/commit/5a9bc5bb606cfda427fabded5e0113b3d4fed4bd) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 审计（2026-11-28）P2/P3 修复：钱与预算层改为**原子追加 + 串行写队列**（usage/advice/decisions 不再「读全文 + 覆盖写」，工作区预算池的读-改-写不再丢更新），账本行记录**本地日键**并在重启时恢复会话/小时计数；`timeoutMs` 改为插件侧**硬超时**（到点 abort、提前返回 `timeout`、不落账），日预算/工作区池在发送前把**本次预估花费**算进去且两个闸统一为「已达上限即拒绝」。
  
  决策日志现在能真正回填三种下场（`accepted` / `user-typed-other` / `no-action`，并过滤宿主注入的 `user/message`），`/advisor report` 会显示可追踪分母；脱敏补上小写键名、JWT 与裸 `Bearer` token；client 内嵌字典与 `LOCALE_EXTRA` 的 30 个重复键已去重。残余风险（硬超时是插件侧执行、`/advisor` 在空白会话不可见、决策日志只记主会话）已写进 README「副作用、限制与风险」。

- [#371](https://github.com/kangyishuai/dsh-plugins/pull/371) [`c02cae9`](https://github.com/kangyishuai/dsh-plugins/commit/c02cae9c61758fa52cebc6b5e4ed6f12cd8e979f) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 用户模拟审计（2026-11-28）的 advisor 交互修复：`/advisor status|doctor|on` 等命令回执现在**第一行就是用户实际敲的命令行**（宿主通用命令卡片只显示命令名、单行省略号截断，多行输出要点第二层折叠），并新增插件自己的命令卡片（`conversation.chat.commandview` 的 `advisor` 渲染器）显示原始命令行 + 完整多行输出、不省略；宿主会在本地命令执行成功后广播 `command/executed`，插件据此把多行输出放进右下角的**命令回执面板**（常驻到手动关闭，空白会话里也能看到）。设置页首屏的「模式」行新增**生效状态徽标**：保存的 `mode` 只是偏好，`advisory` 但没选模型时显示「已关闭：未选择顾问模型」，`/advisor status` 与 `/advisor doctor` 同样分开报「模式」（保存值）和「生效」（真实状态）；`/advisor on` 在未配置模型时不再偷偷把保存的 `mode` 改成 `advisory`。工具结果不再把「顾问已关闭 / 未配置 / shadow」这类内部开关状态交给主模型，改成中性跳过并明确要求模型不要把它写进给用户的回复。斜杠菜单里的命令描述改为中英双语（host 半自己读 `locale/*.json` 的 `host` 段，宿主没有 locale 服务），并统一了用户可见文案里的繁体字「徵询」→「征询」。

## 0.6.2

### Patch Changes

- [#113](https://github.com/kangyishuai/dsh-plugins/pull/113) [`653bdb5`](https://github.com/kangyishuai/dsh-plugins/commit/653bdb5d21ac2c7ced31db1094f97069975f9333) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 区分「超时」与「取消」两个失败码：`AbortSignal.timeout(timeoutMs)` 触发的**超时**现在返回
  `code: "timeout"` 与文案「顾问调用超时（N 秒）」，只有用户 `/advisor cancel` 或回合中断才叫
  `aborted`。此前两者都归成 `aborted`，与 README 承诺的失败码清单（`timeout` 与 `aborted` 分列）
  对不上，真机上把一次 90 秒超时误报成了「被中止」。
  
  新增纯函数模块 `lib/abort-reason.js`（`classifyAbort` / `formatTimeout`）以便单测覆盖——`call.js`
  本身 import 宿主包，测试环境加载不起来。

## 0.6.1

### Patch Changes

- [#108](https://github.com/kangyishuai/dsh-plugins/pull/108) [`0863809`](https://github.com/kangyishuai/dsh-plugins/commit/086380951e59dbf57132943bb72fb51c1016bd68) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修决策日志的原因码归类：`aborted` / `blocked` 的回合现在直接记 `skipped-aborted` / `skipped-blocked`，
  不再落到 `skipped-other`。真实日志里出现过「回合被中断」被归为未识别的情况。

## 0.6.0

### Minor Changes

- [#98](https://github.com/kangyishuai/dsh-plugins/pull/98) [`87182b9`](https://github.com/kangyishuai/dsh-plugins/commit/87182b95f6ae22b439e967242d3e61d9c40386ef) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 新增**决策日志与复盘**，用来回答「该徵询的时候有没有徵询」：
  
  - `<DSH_HOME>/advisor/decisions.jsonl` 一个回合一行（没徵询的回合也记）：是否徵询、原因码、
    回答长度 / 工具调用数 / 是否报错、徵询后的 severity 与成本，以及用户下一条消息是否照着建议做（outcome）。
  - `pnpm advisor:review` 按「长/短回答 × 有无工具 × 有无报错」分桶给出徵询率与采纳率，
    并列出两类可疑样本：疑似漏徵询（有工具 + 长回答却没问）与疑似无效徵询（问了但用户另说别的）。
  - 只写本地文件：不联网、不改变徵询时机、不增加模型调用（仍是 `postAnswer: off` 的工作方式）。

- [#99](https://github.com/kangyishuai/dsh-plugins/pull/99) [`9204f38`](https://github.com/kangyishuai/dsh-plugins/commit/9204f38d39d35639357994b5a946fb3910e3d3e4) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 把设置从「通用设置里的一大张卡」搬到**独立设置分节 设置 → 顾问**：
  
  - 首屏只留三行摘要：模式（可直接改）、路由、预算；
  - 其余项（基础 / 预算 / 隐私 / 高级与状态 / 状态诊断）收进「更多设置」折叠，默认收起；
  - 保存 / 重新加载动作条位置不变，行为不变；不看设置的人少滚动一屏。

## 0.5.1

### Patch Changes

- [#80](https://github.com/kangyishuai/dsh-plugins/pull/80) [`3d05174`](https://github.com/kangyishuai/dsh-plugins/commit/3d05174af557f2f912494cd5935d320fe27425a2) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Fix the warning text in the settings card and the per-turn warning, which never followed the light/dark theme.
  
  Both rules used `--dsw-alias-state-warning-primary`, a token the host theme does not define — the real name is `--dsw-alias-state-warn-primary`. A misspelled `var()` does not fail loudly: it silently falls back to the hardcoded `#b7791f`, so the "unsaved changes" hint and the per-turn warning kept the same colour in both themes instead of using the host's warning palette.
  
  They now use `--dsw-alias-state-warn-label` (the host's own warning *text* token) with `--dsw-alias-state-warn-primary` as the fallback, matching how the host styles warning copy.
  
  A regression test now asserts that the injected stylesheet only references theme tokens that really exist in the host theme, and that both warning rules use the host warning tokens.

## 0.5.0

### Minor Changes

- [#64](https://github.com/kangyishuai/dsh-plugins/pull/64) [`cf76f4d`](https://github.com/kangyishuai/dsh-plugins/commit/cf76f4d2cccb2c5968d4ebaf671c5bf25f6e4041) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Add cache-token pricing: `priceCacheReadPerMTok` / `priceCacheWritePerMTok` (0 = unpriced, with a status warning), include cache read/write tokens in cost and budget accounting, record cache-write tokens in the ledger, and recompute/charge the two-pass evidence call after its usage is merged.

## 0.4.0

### Minor Changes

- [#62](https://github.com/kangyishuai/dsh-plugins/pull/62) [`ebd331e`](https://github.com/kangyishuai/dsh-plugins/commit/ebd331e0dd4b93ce74f90691ba39720f4b9ecce8) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Add first-class CNY support: `currency` (USD/CNY) plus a manual `usdToCny` rate; budget and unit-price settings are stored in the selected currency while the ledger, workspace pool and guards stay in USD. Old `maxCostPerDayUsd` / `workspaceMaxCostPerDayUsd` keys migrate as USD, switching currency converts the form amounts at the rate, and status/preview/doctor/advisor-line output uses the selected currency.

## 0.3.0

### Minor Changes

- [#58](https://github.com/kangyishuai/dsh-plugins/pull/58) [`f2ac925`](https://github.com/kangyishuai/dsh-plugins/commit/f2ac925dc633ee90fa41320a308921998d0a0def) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Rework the settings card: `off` shows a compact state, basics and advanced settings are separated with advanced folded by default, field help moved behind an inline `?` button, and money fields now accept decimals (budgets 2, unit prices 4).

- [#61](https://github.com/kangyishuai/dsh-plugins/pull/61) [`962a735`](https://github.com/kangyishuai/dsh-plugins/commit/962a735ce7b02da6a8de61606c45d2379bdaea36) Thanks [@kangyishuai](https://github.com/kangyishuai)! - The advisor line can show a bounded preview of what was actually sent: `tracePrompt` (default `preview`) stores the first and last 2,000 characters of the redacted transcript in the session record, with a “View sent content” toggle in the expanded line; `off` stores metadata only.

- [#60](https://github.com/kangyishuai/dsh-plugins/pull/60) [`9e58651`](https://github.com/kangyishuai/dsh-plugins/commit/9e586511e9fffe804a2753c4a03879f6c732ab82) Thanks [@kangyishuai](https://github.com/kangyishuai)! - The advisor turn line now shows the trigger, local time, advisor model, characters sent and the usage/cost summary for each consultation; new advice records store `requestChars` so the line can show the sent size.

## 0.2.0

### Minor Changes

- [#55](https://github.com/kangyishuai/dsh-plugins/pull/55) [`7a750a7`](https://github.com/kangyishuai/dsh-plugins/commit/7a750a7875798cd4df3ea8df87011f32bf26f8fd) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Close the gaps that previously depended on users declaring everything by hand, and make the advisor able to check facts.
  
  - Built-in model catalog: capability ranks and reference unit prices used as a fallback when `tiers` / prices are not declared. Unknown models stay "unverified" instead of being guessed.
  - `allowedModels` allowlist (filtered in the picker, enforced in `setModel` / `updateSettings`) and a shared **workspace budget pool** (`<DSH_HOME>/advisor/budget.json`) counting calls and estimated cost per local day across sessions.
  - `/advisor preview` shows exactly what would be sent (nothing is sent) and `/advisor confirm` authorises the first cross-provider consultation.
  - Opt-in two-pass evidence (`advisorTools`): the advisor may request files from the session working directory (≤5 files, ≤64 KiB each, read-only, `../` and symlink escapes rejected) and revise its advice against the quoted evidence.
  - Optional post-answer review (`postAnswer: "card"`), dedupe + immune window for passive deliveries, adoption confidence levels, a cross-session advice ledger with `/advisor report all`.
  - The settings card exposes every new field (workspace ceilings, allowlist, post-answer, evidence, preview and confirm).

## 0.1.0

### Minor Changes

- [#47](https://github.com/kangyishuai/dsh-plugins/pull/47) [`488a0c3`](https://github.com/kangyishuai/dsh-plugins/commit/488a0c3e1bcc3ce44a6e666c5ff82da788b5fc83) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Add `@kangyishuai/dsh-advisor`: the main model can consult a separately configured (usually stronger) model at key moments — before committing to an approach, when an error keeps recurring, and before declaring a task done.
  
  - Registers an `advisor` tool (no required parameters) and an `/advisor` command (`status` / `on` / `off` / `shadow` / `ask` / `cancel` / `report` / `doctor` / `<provider>/<model> [effort]`).
  - The advisor reads the rendered conversation **including tool calls and results**, and answers with a structured verdict (`reviewed` / `declined`, severity, risks, acceptance criteria, evidence anchors).
  - `off` / `shadow` / `advisory` modes; shadow runs the advisor after a completed turn and only records it, never feeding it back.
  - Token ledger at `<DSH_HOME>/advisor/usage.jsonl` plus four budget ceilings (per turn, session, hour, per-day cost), because the host does not record usage for extra model calls.
  - Model and thinking effort are chosen from the providers already configured in DSH (Settings → Models); the plugin never stores base URLs or API keys.
  - Breaks nothing by default: the plugin starts in `off` mode.
  - A settings card in **Settings → General**: mode, provider/model picker, thinking effort from the model's real metadata, four budget ceilings with unit prices, privacy scope, ledger summary and `doctor` output.
  - Evidence-anchor verification (a cited tool-call id / message id / path that does not exist downgrades the advice) and a conservative adoption report (`/advisor report`), plus a compact advisor line under each turn.
