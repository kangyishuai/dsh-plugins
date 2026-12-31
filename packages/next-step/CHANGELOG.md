# @kangyishuai/dsh-next-step

## 0.5.7

### Patch Changes

- [#605](https://github.com/kangyishuai/dsh-plugins/pull/605) [`cc9c9a7`](https://github.com/kangyishuai/dsh-plugins/commit/cc9c9a7279a2ef569d1a969385abf39a329a640b) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Tighten next-step private storage (POSIX): `<dataRoot>/next-step` is `0700`; the known events/report files and recognizable atomic-write temp leftovers, plus `<dataRoot>/next-step.settings.json` and its temp leftovers, are `0600`. Activation migration changes permissions only and skips unknown entries and hard-linked files; the public `dataRoot` is never chmod'ed. Event/report/settings reads, writes, rotation and report cleanup now go through guarded paths that reject symlinks and out-of-root targets fail-closed, with concurrency-safe directory creation.

## 0.5.6

### Patch Changes

- [#541](https://github.com/kangyishuai/dsh-plugins/pull/541) [`2fb8a8c`](https://github.com/kangyishuai/dsh-plugins/commit/2fb8a8c354e6bfd6dc59d6e8f46a1b8225bf98cb) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 适配 DSH 0.3.0-rc.1 的会话记录和投影注册，保持建议卡片、点击和关闭记录在刷新后可读，并兼容旧宿主。

- [#536](https://github.com/kangyishuai/dsh-plugins/pull/536) [`e58769c`](https://github.com/kangyishuai/dsh-plugins/commit/e58769cd0678bd4fbf857f178ca787928504ed2e) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 兜底生成预算与设置默认同源：`DEFAULT_BASE_TOKENS` 从 500 提到 2000（与 `DEFAULT_SETTINGS.maxTokens` 同一个常量），空输出兜底升级预算相应为 4000。500 在推理模型上会被推理块吃光、稳定产出空文本（2026-11-28 实测），这次把最后一个 500 字面量收掉。

## 0.5.5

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

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 排队闸阈值与兜底预算各自收敛到唯一来源（无行为变化）：
  
  - 「用户已排 ≥2 条消息就不再出卡」这条规则此前写在 `queue-gate.js`（权威常量）、`gates.js`
    （写死 `>= 2`）与 `service.js`（`? 2 : 0` 把布尔反编码成数字）三处；现在闸内部调用
    `shouldSkipForQueue`，service 直接传真实排队数，阈值可覆盖/可关闭也真正生效。
  - 「设置不可用时的兜底输出预算 500」此前在 `generation-budget` 与 `generation-recovery` 各写一份
    （后者靠注释声称口径一致）；现在由 `DEFAULT_BASE_TOKENS` 单点拥有。
  - 相关测试不再手抄默认值：基线预算从 `DEFAULT_SETTINGS.maxTokens` 派生。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：三处「从宿主上下文取服务」的实现升级为跨包规范副本
  `host-service-lookup`（`cross-cutting.md` 规格 + 逐字节块，ARCH008 机器锁）。
  它是「两条路都试、任何异常都退化成 undefined」这条规则的唯一权威——不是随手写的容错。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修复（内存缓慢增长）：两处「每会话一张表」补淘汰上限 —— `advisor` 的每会话回合表（512 条）与
  `next-step` 的曝光去重表（4096 条）。宿主没有会话关闭事件可挂，这类表只增不减；长跑进程里会随
  会话数累积。淘汰策略在注释里写明了各自治什么（回合号重数 / 极老会话曝光可能重复计一次），
  均不影响正确性。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：收窄「只在本文件用」的导出面 —— 这些符号从未被同包其它文件、测试或脚本引用，
  去掉 `export` 后模块的公开面与实际契约一致（累计 advisor 15 / btw 5 / casefile 18 / next-step 12 /
  projects 48 / session-delete 10 / session-rewind 10）。顺带删掉 projects 里唯一的死常量 `ARTIFACT_KINDS`。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：卡片生成流水线（一次补全 → 多层重试 → 宽容解析 → 落地校验）从 service 搬进
  `lib/card-pipeline.js`，能力显式注入（llm / 诊断 / 日志 / 路由 / 语言）。`service.js` 1,544 → 1,311 行，
  只剩 RPC 与编排；连同第 145–146 轮的 `session-view.js`、`diagnostics.js`，N3 拆分完成。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：运行计数与「最近一次没出卡的原因」搬进 `lib/diagnostics.js` 容器，
  `lastSkip` 在结构上只有一个写入点（此前 4 个方法各写一份对象字面量、3 处漏了 160 字截断）。
  四条记录口径（中止/被取代/失败/跳过）现在各有单测钉住。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修复（并发串号）：生成失败的原因改为**随返回值传递**，不再经实例字段 `lastError` 中转。该字段是
  进程级「最近一次失败」，而生成是按会话并发的——用字段传递时，一个会话的诊断事件里可能写着另一个
  会话的失败原因（单会话串行跑永远看不出来）。字段保留给诊断面板，声明处已注明「不许当数据通道」。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：`lastSkip`（「为什么没出卡片」）收敛为**唯一写入点** `setLastSkip(kind, reason)`。
  此前 4 个方法各写一份对象字面量，其中三处漏了 160 字截断，同一块面板上有的原因被截断、有的铺满一行。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：模型路由与界面语言这两个**无状态适配**从 service 类里剥进
  `lib/session-view.js`，接口改成能力注入（`routeFor(services, session, settings)` / `localeName(config)`）。
  该模块不 import 任何东西，可脱离宿主实例单测。「取 live 会话」留在 service —— 它要抛 `RemoteError`，
  属于 RPC 界面的一部分。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：`session-records.js` 里吞掉解析错误的 catch 补上说明注释。
  新增守卫 `scripts/test/silent-catch-reasons.test.js`——块内既无语句也无注释的「空 catch」判失败，
  确属有意降级的必须写注释或进白名单并说明理由（当前仅 session-delete/client.js 因棘轮行数基线入白）。

- [#438](https://github.com/kangyishuai/dsh-plugins/pull/438) [`522d03c`](https://github.com/kangyishuai/dsh-plugins/commit/522d03ceb59778110bd00e179670df5f5be0d2e6) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化，除加载期降级）：下一步 UI 组件（决策卡 `NextStepTail` / 幽灵卡 `NextStepGhost` /
  设置分节 `NextStepSettings` / 诊断文本，1,574 行）搬进同包 chunk `lib/client.ns-views.js`，
  `createNsViews(deps)`（ADR 0030 Stage 5e）。`client.js` 2,692 → 1,234 行（净 −1,458，首次低于 2,000）。
  
  client 侧保留同名转发包装（chunk 未就绪渲染 null）。
  测试侧：新增公共辅助 `scripts/lib/client-test-runtime.mjs` 的 `chunkRequire({ clientPath, ownerId, browser })`，
  三个自己手搓 vm 沙箱的测试文件接上了 `require.async`（此前 chunk 被吞、9 条「⌘↵ 接管」用例假红）。
  
  验证：`pnpm probe:client-chunk --plugin next-step` → `nsViews: true`；
  next-step 单测 307 pass；`pnpm verify` V=0。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 设置/偏好的「读 → 合并 → 写」改为进程内按文件串行（`serializeByPath`，随原子写规范副本一起分发）：
  
  - 此前同一个设置文件被两处并发保存时（设置页 + 命令、两个面板同时改），后写的会把先写的字段吞掉。
    受影响：advisor 设置、btw 设置、next-step 设置、session-delete 界面偏好。
  - 单纯整份替换不需要排队（原子写本身是原子的），只有读-改-写需要。

- [#413](https://github.com/kangyishuai/dsh-plugins/pull/413) [`acb609a`](https://github.com/kangyishuai/dsh-plugins/commit/acb609ad9fb4c2eb6408e1952f927900aa890bb3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 内部整理（无行为变化）：`isSubagentSession` 升级为**跨包规范副本**（第 7 个概念 `subagent-session`）——
  两个包判断「是不是子代理会话」用的是同一组宿主事实（`header.origin === "subagent"` 或
  `header.delegationDepth > 0`），以前是两份自由副本，现在由 ARCH008 逐字节锁住，漂移立刻红灯。

## 0.5.4

### Patch Changes

- [#409](https://github.com/kangyishuai/dsh-plugins/pull/409) [`54c81b9`](https://github.com/kangyishuai/dsh-plugins/commit/54c81b97c6795d33f0b19ed37b35d85cb91c618d) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 生成超时默认从 20s 提到 45s、客户端等待上限 60s→130s；v4 设置迁移把旧的默认 500/20000 升到 2000/45000（只迁移恰好等于旧默认的值），避免推理模型「空输出→升级预算」叠加后频繁触发 20s 超时。

## 0.5.3

### Patch Changes

- [#402](https://github.com/kangyishuai/dsh-plugins/pull/402) [`7357dff`](https://github.com/kangyishuai/dsh-plugins/commit/7357dff472d6473668077925f7fd05756331b5f8) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 空输出恢复链的可观测性与可测性加固（不改对外契约）：设置页「诊断」新增一行「预算升级：N 次」（`nextStep/diagnostics` 的 `stats.budgetEscalations`，每次生成最多 +1），`turn` 事件的 `cand` 在真的升级过预算时带 `esc: true`（`parse` 口径不变，旧报表不受影响）。内部把 `generate()` 里的「首次 → 空输出升级预算重试 → 带对话 JSON-only 修复」抽成 host-free、可注入 `callModel` 的 `lib/generation-recovery.js`，并用脚本化 fake model 补 14 项契约测试（预算序列、重发请求等价、修复请求带对话与真实畸形输出、失败诊断的最后实际 finish/usage/预算、预算上限），单包单测 253 → 274。`service.js` 的失败 detail 仍是 `json:empty`，报告分桶不变。

## 0.5.2

### Patch Changes

- [#399](https://github.com/kangyishuai/dsh-plugins/pull/399) [`31201db`](https://github.com/kangyishuai/dsh-plugins/commit/31201db8fc9a90793f506a9e8e457dd274ba659a) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 空输出（推理模型把预算全用在推理块上）不再被当成格式错误直接放弃：重试同一个请求并把输出预算升到至少 3000（封顶 4000），仍空才要求只输出 JSON；默认 `maxTokens` 从 500 提到 2000。修复真机 `json:empty` 且点重试仍失败的问题。

## 0.5.1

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

## 0.5.0

### Minor Changes

- [#354](https://github.com/kangyishuai/dsh-plugins/pull/354) [`7d07c33`](https://github.com/kangyishuai/dsh-plugins/commit/7d07c3369982d2df26d8bda4a3fcc9cf90f7bf07) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 本批审计（AUD-NS-01…08）的行为修复：下一轮开始时不再取消在途生成，而是让它跑完并把候选以 `shown:false` 落库（**这不是省钱改动**：跑完会比中止多付输出 token；换来的是接近完成的调用不再被丢弃、诊断与报表里记为 `superseded`；该候选不进对话流、不占 `maxCardsPerSession`、不进曝光、不可揭示）；更早轮次、未决策的卡默认折叠成一行「更早的一轮 · 摘要首句」，`maxCardsPerSession` 默认从 120 降到 60（旧设置文件里恰好等于 120 的值随 v3 迁移更新，你自己设的其它数字不动）。复盘报表的「第几条」分母改成该位置被展示的次数（`second-option-useless` 判读第一次真正可达），`closeFollowup` 接线（下一轮结束 / TTL 15 分钟 / 会话级上限 32 都结算 `typed:false`），非 completed 的回合也会落 `gate:"turn-error"` 事件（不再在进入闸之前被丢掉）。`error.aborted` 补进两份 locale 文件并新增内联字典 ↔ locale 文件的键集 parity 测试，README 隐私段补充「胶囊文案会原样记录」。

### Patch Changes

- [#369](https://github.com/kangyishuai/dsh-plugins/pull/369) [`ce891fa`](https://github.com/kangyishuai/dsh-plugins/commit/ce891faab4df498ba3eb37f2e127f832c8c05ae9) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 生成失败现在会在补生成入口给出可见、可操作的反馈（USIM-U2-04）：按钮变成「重试」+ 一行原因摘要，「查看详情」展开服务端技术原因（`json:empty`、模型错误、超时秒数等）；自动生成失败（含整页刷新后）也会显示，不再静默恢复原状；`inflight` 回执不再是一句永久的「正在生成」，而是等待态轮询后台状态。新增客户端兜底超时（默认 30 秒、最多 60 秒）：超时先取消服务端在途生成，再显示「生成超时，可重试」。宿主新增只读的 `nextStep/generateState` 与 `nextStep/cancelGenerate` 两个 Remote（不写会话日志、不写决策），默认仍只读。
  
  限制：`generateState` 的「最近一次失败」记在**进程内**；宿主进程重启后该记录丢失，刷新页面（同进程）仍可见，重启 DSH 后不再显示历史失败（按钮回到首生成态）。

- [#359](https://github.com/kangyishuai/dsh-plugins/pull/359) [`2513267`](https://github.com/kangyishuai/dsh-plugins/commit/2513267ae60b20c608f685d421678e8e5a8de788) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 复盘报表把 `schema` 失败拆成「模型返回空文本」（`json:empty`）与「非空格式失败」：`schemaShare` 只算后者，新增 `emptyShare`，判读新增 `empty-generations`（空输出属 provider / 输出长度问题，不是「解析要放宽」；同一请求重发实测只救回 2/81）。补生成不再被已 superseded 的在途生成挡住（异回合 / 已被取代时先取消再生成），旧卡折叠首句补上英文句号切句。

## 0.4.3

### Patch Changes

- [#253](https://github.com/kangyishuai/dsh-plugins/pull/253) [`82141d5`](https://github.com/kangyishuai/dsh-plugins/commit/82141d5d1a1452b01dcffbc047149f48ae02f19d) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 修掉「这一轮没有拿到任何对话内容……把对话贴进来」这类空卡（根因在**修复调用丢了对话**）：
  
  - **修复请求现在带着同一段对话。** 首次补全返回**空字符串**时，原逻辑把「空 + 缺少 summary/question」当成格式问题再问一次模型，而那次请求里只有这两样材料——模型只能把这条元信息写成卡片。本机 135 个会话日志里的 95 条这类卡片全部来自这条路径（被引用回合的上一条回复实际有 1393 字）。
  - **空输出不再「修格式」，而是重发原请求**（`recoveryPlan`：空 → 重采样，有内容才修复）；恢复仍然只允许一次。
  - **落地校验**（`isGroundedIn`）：卡片要么引用了对话里原样出现的具体对象（文件、命令、版本号、PR 号、标识符），要么与对话共享至少 2 条中文 4 字片段（短回答里的改写式卡片也算数），否则丢弃并计 `ungrounded`。离线用 1038 条历史卡片验证：正常卡通过 919/919，自我指涉卡拦下 98/119；只留具体对象一条通道时正常卡是 918/919，故 4 字片段通道只赚不亏。
  - **没有对话就不调模型**：新增便宜闸 `no-context`（transcript < 40 字），补生成路径同样检查——`deriveMessages()` 被宿主改名或为空时，诊断里会写「最近跳过 · no-context」，而不是产出一张空卡。
  - 提示词 v4：删掉「信息不足时先补信息」这条方向，新增「这段对话就是你手上的全部材料」与「不要描述你自己这次生成的过程」。
  - 修复请求补「可执行的收紧信息」：label 超长时把上一次的实际字数与压缩目标写进去（模型数不准自己的字数，只提示「2–20 字」修不回来；2026-11-21 web 冒烟实测两次都是 21–22 字 → 整张卡作废）。
  - 诊断与复盘：新增 error kind `ungrounded`、`parse` 取值 `retried`、报表指标 `ungroundedShare` 与对应判读句；补生成按钮对 `no-context` / `ungrounded` 各给一句文案。单测 176 → 194。

## 0.4.2

### Patch Changes

- [#133](https://github.com/kangyishuai/dsh-plugins/pull/133) [`a0c34e2`](https://github.com/kangyishuai/dsh-plugins/commit/a0c34e2c78203ab7b9db39deef2dd6b555d34fe3) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 卡片快捷键 `⌘↵` / `Ctrl+↵` 现在也认**小键盘回车**。此前只判断 `event.code === "Enter"`，而外接键盘小键盘上的回车是 `NumpadEnter`——同一组手势在那种键盘上静默失效（卡片可点、点胶囊正常，只有快捷键不响应）。现在两者同等对待，并补了一条单测（去掉修复即红）。

## 0.4.1

### Patch Changes

- [#123](https://github.com/kangyishuai/dsh-plugins/pull/123) [`45bc54a`](https://github.com/kangyishuai/dsh-plugins/commit/45bc54aa94e257a56c25c3eb6faf83acc726dc4e) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 卡片快捷键 `⌘↵` / `Ctrl+↵` 在真实会话里会静默失效：登记到宿主 fixed-input 通道的 effect 只依赖 `[sessionId, status]`，而卡片数据是投影**晚到**的（回合尾部先挂载、status 先变 interactive，卡片随后才进来），effect 不会为晚到的卡片重跑，于是卡片看着可点、点胶囊也正常，`⌘↵` 却没有登记上。把「卡片可见 / 有候选」纳入 effect 依赖修掉这个时序竞态，并补 `test/client-card-shortcut.test.js`（迷你 hooks 运行时驱动真实 client 源码，覆盖晚到卡、草稿非空、未揭示、已决策四种情形）。

## 0.4.0

### Minor Changes

- [#118](https://github.com/kangyishuai/dsh-plugins/pull/118) [`dc9cdf8`](https://github.com/kangyishuai/dsh-plugins/commit/dc9cdf8f4a61b60f93833fb51679ca0aa657ce9d) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 三档判定 + 出卡档位、抑制候选可瞬时揭示、本地事件采集与复盘报告。
  
  - **出卡频率变成用户可选的档位**：严格（只出 must）/ 平衡（默认，must + could）/ 积极（含 no）。
    判定语言从 `needed: boolean` 改成三档 `value`，提示词明写「拿不准一律判 could」。
  - **被档位拦下的卡一键揭示**：候选照样落库（`shown: false`），点「生成下一步建议」直接显示它，
    **不再额外调一次模型**；只有压根没生成过候选时才真的重新生成。
  - **宽容解析 + 一次修复调用**：超长展示文本截断、单条不合格 option 只丢这一条，
    格式失败时带着原文与问题再要一次，不再让整张卡凭空消失。
  - **本地复盘日志**：`<dataRoot>/next-step/events.jsonl`（2 MB 滚动）记录每个合格回合的闸门、
    三档判定、耗时/token、用户后续动作与曝光；不写消息原文、不联网、默认开、设置里可关。
  - **复盘报告**：设置页「回顾」块 + `report-YYYYMMDD-HHmmss.md`（保留 20 份），
    比例给 Wilson 95% 区间，样本不足（<80 回合 / <25 张卡）时只列计数不下结论。
  - **修掉三处确定性丢失**：预算默认 30 → 120 且只统计出过的卡；短答闸改为「字数 <80 且无工具调用」；
    格式超长不再废卡。
  - **设置页按约定收敛**：首屏 3 行（启用 / 出卡频率 / 决策卡）+「更多设置」折叠；设置文件升级到 v2
    （v1 里等于旧默认的 30 会被抬到 120，显式 v2 文件不动）。

## 0.3.1

### Patch Changes

- [#113](https://github.com/kangyishuai/dsh-plugins/pull/113) [`653bdb5`](https://github.com/kangyishuai/dsh-plugins/commit/653bdb5d21ac2c7ced31db1094f97069975f9333) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 生成被中止时留下可诊断的痕迹。此前「20 秒超时 / 被取消」的中止路径**既不计数也不写 `lastSkip`**，
  诊断面板里完全看不到，2026-11-14 一次「卡片没出来」因此无法定位。
  
  - 新增 `counters.aborted`（诊断行显示「已中止 N」）；
  - 中止时写 `lastSkip`：超时记 `kind: "timeout"` + 「generation timeout after Ns」，取消记 `cancelled`；
  - 超时与取消不再混进 `failed` / `lastError`；
  - 用户可见的失败文案从笼统的「操作失败，请重试」改为「生成超时或被取消，请重试」（`error.aborted`）。
  
  新增纯函数模块 `lib/abort-reason.js`（`abortReasonOf` / `abortSkipKind` / `abortReasonText`）供单测覆盖。

## 0.3.0

### Minor Changes

- [#100](https://github.com/kangyishuai/dsh-plugins/pull/100) [`c3e06fd`](https://github.com/kangyishuai/dsh-plugins/commit/c3e06fd13b0fff4d68f8e8aeddfb632cd51c8a74) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 提升建议卡的内容质量（不改形态）：
  
  - **按钮收紧**：`label` 从 4–60 字收到 **2–20 字**，必须是「动词 + 具体对象」；
    找不到对话里具体对象的泛化按钮（「检查定义是否准确」）会被直接丢弃，一条都不剩就整卡不出。
  - **选项 1–2 条**：下一步很明确时只给一条，不再强行凑两个方向；两件事都做可以合并成一条。
  - **摘要写事实**：提示词明确禁止「用户要求……助手已经……」这种旁白，要求写文件名/命令/数值/测试结果。
  - **多两道便宜闸**：上一轮报错/中断不出卡；回答短于 80 字不出卡（没有上下文，生成出来必然是套话）。
  - **幽灵提示**：上限放宽到 150 字（关键信息前 60 字），并要求与推荐按钮共享具体对象，
    不一致时退化成该按钮文案——同一个建议的两种入口，不会互相打脸。

- [#101](https://github.com/kangyishuai/dsh-plugins/pull/101) [`d2fd5e3`](https://github.com/kangyishuai/dsh-plugins/commit/d2fd5e3205964cd70ab5c332f0dd3b3f9edd6216) Thanks [@kangyishuai](https://github.com/kangyishuai)! - 把设置从「通用设置里的一行」搬到**独立设置分节 设置 → 下一步建议**：
  
  - 卡片 / 幽灵提示两个面、全局开关、暂停、每会话预算和诊断都在这一页；
  - 和「会话回收站」「顾问」「会话回溯」的形式保持一致，通用设置不再被插件设置撑长。

## 0.2.0

### Minor Changes

- [#49](https://github.com/kangyishuai/dsh-plugins/pull/49) [`86e2cea`](https://github.com/kangyishuai/dsh-plugins/commit/86e2cea940e9c5cb2e6d8c15bba3bdf56bb50bcd) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Send exactly what the pill says, show which one you picked, gate cards on a model judgement, and make the primary keycap real.
  
  - Clicking a pill now sends that pill's text verbatim (`label`, 4–60 chars) instead of a hidden longer `text`; a "sent" card keeps the picked option in a selected state (✓ + its text) instead of a generic grey line.
  - The extra model call now returns `needed` + `reason`: when the model judges the turn is not worth continuing, no card is written and the reason appears in the settings diagnostics ("Last skipped").
  - When no card appears, the latest answer shows a small "Generate a next-step card" button that forces one through the new `nextStep/generateNow` RPC (respects the global switch and the per-session budget, bypasses the pause / queue / `needed` gates).
  - `⌘↵` / `Ctrl+↵` now sends the primary pill, but only while the composer is clean (no draft, attachments, references or open menus), the session is idle and the card is interactive; otherwise the host's Queue/Steer meaning is untouched.
  - Settings hide the card / ghost / pause / budget / diagnostics rows while the plugin is off, and diagnostics gained the last skip reason.

## 0.1.2

### Patch Changes

- [#44](https://github.com/kangyishuai/dsh-plugins/pull/44) [`dc99025`](https://github.com/kangyishuai/dsh-plugins/commit/dc99025564f43ef6a0d160652e01db1eca768e22) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Skip card generation while the user already has queued messages (2 or more, same rule as the official action cards), so a card never competes with input the user has already sent.

[Release notes](https://github.com/kangyishuai/dsh-plugins/releases/tag/%40kangyishuai%2Fdsh-next-step%400.1.2)

## 0.1.1

### Patch Changes

- [#41](https://github.com/kangyishuai/dsh-plugins/pull/41) [`1c84d29`](https://github.com/kangyishuai/dsh-plugins/commit/1c84d29f46237bc031b18422fd9fa363e326de3e) Thanks [@kangyishuai](https://github.com/kangyishuai)! - `nextStep/diagnostics` now reports `version` and `buildHash` (the package.json version plus a sha256 over the behavior-carrying files), and the settings row shows them, so the running build can identify itself without a startup log.

## 0.1.0

### Minor Changes

- [#39](https://github.com/kangyishuai/dsh-plugins/pull/39) [`c3d085b`](https://github.com/kangyishuai/dsh-plugins/commit/c3d085b00143d9b2baa137e20f9d6abbd08e00ed) Thanks [@kangyishuai](https://github.com/kangyishuai)! - Add next-step: a decision card under every completed answer (state summary, one question, two mutually exclusive suggestions that are sent as your user message with one click) plus an optional composer ghost hint accepted with Tab/→ — both produced by a single extra model call, persisted as plugin records in the session log, and fully stoppable by the global switch.
