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

| #    | 事项                                                                                | 阻塞原因                                                                                                              | 相关             |
| ---- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------- |
| B-1  | 是否引入共享运行时包（`@kangyishuai/dsh-plugin-kit`）                               | 影响发布面与兼容矩阵，见 [ADR 0025](../adr/0025-shared-code-boundary.md)。触发条件已写明                              | ADR 0025         |
| B-2  | 统一 `config.dataRoot` 的语义（现在是「数据根」和「插件目录」两种）                 | 是**对外配置契约**，改语义要迁就存量用户配置；安全的做法是加新字段 + 弃用旧字段，需产品拍板                           | cross-cutting.md |
| B-1b | projects：UI 点击「合并」按钮是否等同「这一次」的授权（现按文件夹授权闸门判断）     | 安全语义，两条路径现状不一致（见 P1），需产品确认                                                                     | P1               |
| B-3  | 每个 `client.js` 单文件 2k–19k 行，拆分需要先定 UI 组件边界                         | client 半无构建、无模块系统（classic script），拆成多文件要宿主支持或用 `__ModuleLoader__` 多次注册；需先验证宿主行为 | ARCH006 基线     |
| B-4  | 治理重构的分支 / 合并节奏：现在全部提交在一条长期分支上                             | 未推送、未开 PR；长期分支会积累合并风险，每轮开 PR 又有评审成本                                                       | progress.md      |
| B-5  | 审计要落盘还是只进 `ctx.logger`（ADR 0002 只要求 logger，取证需求已做成持久 JSONL） | 涉及取证能力与磁盘占用，三个包现状不一致；先定规格才能统一审计记录形状                                                | C-4 / D2         |

## 1. 跨包横切概念（顺序即优先级）

一份规格 = [cross-cutting.md](cross-cutting.md) 里的一个 `canonical:` 块 + 所有副本逐字节一致。

| #    | 概念                                                                                                                                                                                                                                 | 现状                                                                                                                                                              | 下一步                                                                         | 状态   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ |
| C-1  | 数据根解析 `data-root`                                                                                                                                                                                                               | 曾有 8 份实现 4 种语义；现已统一为规范副本                                                                                                                        | 完成                                                                           | 已完成 |
| C-2  | 原子写文件（8 份实现 / 4 种策略，已在三次独立审计里各修一遍同名 bug）                                                                                                                                                                | **已收敛**：`atomic-write` 规范副本（含 async/sync 两种、可注入 fs 端口）+ ARCH010 防回流；顺带修 5 处固定临时名并发互踩、回收站 meta 裸写、只写不读的 `.history` | 完成                                                                           | 已完成 |
| C-2b | 进程内写串行化                                                                                                                                                                                                                       | 4 套机制；**读-改-写的 4 处已全部串行化**（advisor/btw/next-step 设置、session-delete 偏好），`serializeByPath` 进规范块                                          | 完成（artifacts per-id 锁 / casefile withLock 是键级锁定，语义不同，暂不合并） | 已完成 |
| C-3  | 回收站（trash）                                                                                                                                                                                                                      | 3 套语义确实不同，**不统一状态机**，只对齐不变量（命名 / entry meta schema / 拒绝覆盖 / 未知条目保留 / purge 给影响面 + dryRun）                                  | 待开始（部分阻塞：保留策略是产品决策）                                         |
| C-4  | 审计日志（audit）                                                                                                                                                                                                                    | session-delete / projects / casefile / artifacts 四种记录形状                                                                                                     | 与 C-3 一起做（审计与回收站是一对）                                            | 待开始 |
| C-5  | 插件设置持久化                                                                                                                                                                                                                       | advisor / btw / next-step / projects 四份，schemaVersion 策略不同                                                                                                 | 定规格：文件名、schemaVersion、迁移规则、保存回执                              | 待开始 |
| C-6  | 本地日期键：**已完成并机器锁定** —— `cross-cutting.md` 的 `local-date-key` 规格 + advisor `day.js` / projects `store.js` 的逐字节副本，统一命名 `localDateKey`；ARCH008 新增「发现式」检查（带同名标记的副本自动受锁，不必改检查器） | 已完成                                                                                                                                                            |

## 2. 复杂度棘轮（ARCH006 基线里的文件）

超限文件只能变小。**先看能不能删，再看能不能搬**，最后才考虑拆。

**硬约束：`client.js` 不能拆成多个文件。** 宿主只加载 `package.json` 的 `exports["./client"]` 一个
classic script（无打包器，见 [ADR 0001](../adr/0001-plain-js-with-jsdoc.md)），文件之间没有模块系统。
所以 client 半的「变小」只有两条路：**删掉重复**（例如客户端自留的默认值/校验/状态机副本，改由 host 回传）
和**文件内分层**（让读的人能按段跳读，行数不降）。

| #    | 文件                                          | 行数  | 方向                                                                                                                                | 状态   |
| ---- | --------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------- | ------ |
| R-1  | `packages/projects/lib/client.js`             | 18818 | 文件内分层 + 删除与 host 重复的默认值/映射（拆文件不可行）                                                                          | 待开始 |
| R-2  | `packages/projects/lib/service.js`            | 4623  | 已完成（由 §3-P3 落地：7404 → 4623，抽出 13 个领域模块）                                                                            | 已完成 |
| R-3  | `packages/session-rewind/lib/client.js`       | 6420  | 文件内分层：viewModel 单一命名空间 + 按 tab 分块                                                                                    | 待开始 |
| R-4  | `packages/session-rewind/lib/files.js`        | 355   | 已完成（由 §3-W1 落地：2731 → 355，拆成 9 个层模块）                                                                                | 已完成 |
| R-5  | `packages/advisor/lib/client.js`              | 5278  | 进行中：`t` 兜底已收敛（第 38 轮）；剩余 = 删客户端副本（`SETTINGS_DEFAULTS`/`LIMITS`/clamp*，与 host 已漂移，见 A6）+ 设置卡分组件 | 进行中 |
| R-6  | `packages/session-delete/lib/client.js`       | 3443  | 文件内分层（面板 / 确认框 / 列表行）                                                                                                | 待开始 |
| R-7  | `packages/next-step/lib/client.js`            | 2698  | 文件内分层 + `phaseOf` 收敛到 host 状态机                                                                                           | 待开始 |
| R-8  | `packages/btw/lib/client.js`                  | 2623  | 文件内分层                                                                                                                          | 待开始 |
| R-9  | `packages/casefile/lib/client.js`             | 2191  | 文件内分层：locale 表 / rpc / 面板子组件 / 设置                                                                                     | 待开始 |
| R-10 | `scripts/smoke-projects.mjs`                  | 6505  | 抽公共冒烟 harness（§4-T2）                                                                                                         | 待开始 |
| R-11 | `scripts/smoke-next-step.mjs`                 | 2004  | 同 R-10                                                                                                                             | 待开始 |
| R-12 | `packages/session-rewind/test/client.test.js` | 3031  | 按行为分组拆测试文件（测试可以随便拆）                                                                                              | 待开始 |

## 3. 包内模块边界

2026-11-29 逐包审计产出（行号按 `eeb5c9d6`）。排序 = 风险调整后可消除的复杂度。
每轮取 1–2 条落地，落地后把状态改掉。公共判断：**熵集中在 `service.js` 与 `client.js`**，
高杠杆项几乎都是「把 `service.js` 里的决策逻辑搬进 host-free 模块」——不改产品语义，只让逻辑可单测。

### P · projects（51 个 lib 文件 / ~51k 行，全仓最大）

| #   | 事项                                                                                                                                                                                                                                                                                                                                                                                                           | 状态                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| P1  | **Merge 单实现**：UI 按钮路径（`service.js:2066-2243`）与审批路径（`execute.js:696-820`）各写一遍 assess/plan/retry，且硬前提不一致（审批过 folderGate/checkExecutable，UI 按钮不过）→ 抽 `merge-flow.js`                                                                                                                                                                                                      | 待开始（UI 点击是否等同授权 = 产品决策，见 §0） |
| P2  | **Automation supervisor**：已完成 —— `lib/automation.js`（182 行）拥有 auto-resolve / auto-retry / PR 轮询开关的启停与扫描；提醒定时器在 `lib/reminder-timers.js`、唤醒对账在 `lib/coordinator-wake.js`。定时器纪律（进程内资源、`unref()`、dispose 全停、单例防重入）集中一处，句柄由 `this.timers` 容器持有                                                                                                  | 已完成                                          |
| P3  | **已完成拆分目标**：projects `service.js` 7404 → 4624 行（−38%），抽出 13 个模块 —— Routine 引擎（767）、PR 生命周期（450）、线程/协调者创建（325）、项目回收站（310）、删除项目（287）、Preset 应用（227）、协调者唤醒（222）、库视图（219）、后台自动化（182）、PR 轮询（172）、分支清理（155）、提醒定时器（124）、会话作用域（32）。service 只剩 Remote 转发与跨领域编排；后续只做增量（新领域出现时再抽） | 已完成（主体）                                  |
| P4  | **service.js 拆壳**：主体已由 P3 完成（4623 行 = RPC 声明 + ctx wiring + 跨领域编排）。**剩余范围**：4 个测试文件仍在读 service 源码做文本断言（`service-wiring-guards` / `autoresolve` / `coordinator-wiring` / `pin`），逐步改成行为断言（见 §4-T16）                                                                                                                                                        | 进行中（范围已收窄）                            |
| P5  | **Action registry**（安全面）：动作词表 5 份（`tools:18`、`executor:12/404`、`execute:44` + client 3 份手抄）+ `switchForAction` 映射 → 一张表，并补「每个动作必须有 planner + executor」机械测试                                                                                                                                                                                                              | 待开始                                          |
| P6  | projects 审批队列抽出（AUD-PROJ-08/09）：`lib/approvals.js`（243 行）拥有队列上限、淘汰已了结、占位 claim/TTL 接管、过期回收、已执行不可再动、分页；store 保留同名门面方法。store.js 1919 → 1788 行；新增 6 条脱库单测（含「淘汰后必须真的写回 state」这条易错点）                                                                                                                                             | 已完成                                          |
| P7  | client 内部组件化 + parity 测试：**3 张手抄常量表补上对照测试**（危险开关键 / PR 档位 / 可预授权动作），并把危险开关键收敛为 `executor.js` 的 `DANGER_KEYS`（此前 executor 的 switch、service 的审计面、client 各一份）。剩余：`ProjectDetail`（单个函数 7239 行）的文件内组件化                                                                                                                               | 进行中                                          |
| P8  | 小件清理包：worktree V1（已删）、`artifact-render` 移出 lib（已做）、6 个零调用 RPC（已删）、**memory 布局单源（本轮完成：`lib/memory-layout.js`）**；剩「53 个只在本文件用却 export 的多余面」逐包清理                                                                                                                                                                                                        | 已完成（多余导出待续）                          |

层级问题（P4 的动因）：`store.js:12-18` 让**持久化层**依赖呈现词表 / 路由规则 / routine timing；
`service.js:5-16` 直接 import `node:fs` 自写文件操作（与 store 的注入式 I/O 形成两套风格）；
唯一的 `@deepseek-ai` 依赖在 service，导致 7467 行无法被 `node --test` import。


### W · session-rewind

| #   | 事项                                                                                                                                                                                                                                                                                                                                                                    | 状态   |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| W1  | 已完成：rewind `files.js` 2731 → 368 行，拆成 9 个层 —— 存储层 `store-io.js`(614)、计划层 `restore-plan.js`(428)、捕获层 `capture.js`(409)、救援点 `rescue.js`(334)、应用层 `apply.js`(353)、回收站 `trash.js`(237)、审计 `audit.js`(72)、容量治理 `gc.js`(408)、路径原语 `workspace-path.js`(49) + 词表 `reasons.js`(26)。files.js 只剩常量与装配；319 条测试全绿      | 已完成 |
| W2  | preview 与 execute 合流：`service.preview`(`service.js:614-702`) 与 `rewind-flow` 各自算 cwd/tracking/失败语义（files-unavailable 一处 warning 一处抛错）→ 抽 `rewind-flow.preview()`                                                                                                                                                                                   | 待开始 |
| W3  | 路径知识收口：**orphans.js 不再自己拼 `<dataRoot>/session-rewind/{sessions,trash,rescues}`**，改为消费调用方注入的 `paths`（就是 `store.paths`），无注入时用 `paths.js` 的 `pluginDataDir` 兜底；service 的两处调用都把 store 布局绑进去。同一棵树现在只有一个布局所有者（files.js）。剩余：`dirBytes` vs files.js 的 `dirStats`、`SAFE_ID` vs `safeSegment` 的判定差异 | 进行中 |
| W4  | 审计记录 schema 收敛：5 处构造（`rewind-flow:216`、`files:2033`、`service:868/949/1010`），字段已漂移（flow 版缺 `action`，client 按 `action` 分 kind）→ 一个 `buildAuditRecord()`                                                                                                                                                                                      | 待开始 |
| W5  | `service.js`(1085) 拆壳 + 删死面：`deps.summarizeFiles` 无调用方且在同步 getter 里返回 async（未处理拒绝）；`discardRescue`/`paths`/`init`/`safeRelativePath`/`sessionCwd` 无消费者；头注释指向不存在的 `./audit.js`                                                                                                                                                    | 待开始 |
| W6  | `plan.js` 升为唯一投影入口：会话投影 3 份（plan / service ghost describe / client isUserSource）、影响面 3 份（service.preview / tool.describeToolImpact / command.formatRewindReceipt）                                                                                                                                                                                | 待开始 |

### A · advisor

| #   | 事项                                                                                                                                                                                                                                 | 状态   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| A1  | 抽 `run-advisor.js`：`service.js:397-959`（562 行决策编排）搬到 host-free 模块（注入 settings/route/call/budget/ledger），service 只留装配 + RPC 壳                                                                                  | 待开始 |
| A2  | 预算闸合一：`guard.checkBudget` 与 `budget.checkPool` 各自 `toUsd`+`{used,limit}`，service 两段拒绝分支各写一遍 → 一个 `limits.js`                                                                                                   | 待开始 |
| A3  | 设置写单通道 + 全走 `fs-atomic`：`settings.js:311-319` 自写**非唯一** `${path}.tmp` 且不走 `serializeByPath`（并发写互相踩）；`setModel` 与 `updateSettings` 重复同一套 effort 校验                                                  | 待开始 |
| A4  | 目录布局收口：`budget.js:75` 字面量 `"advisor"`、`ledger.js:83`、`decisions.js:256`、`settings.js:96`（设置文件在目录之外）→ 一处 paths；`decisions.js` 不再为常量 import `ledger.js`；删 `budget.js:16` 的 `export { dayKey }` 门面 | 待开始 |
| A5  | 删 4 个零调用 RPC：`state`/`settings`/`routes`/`report`（`service.js:1539-1788`，全仓 grep 0 命中），数据已在 `options()` 与 `reportText`                                                                                            | 待开始 |
| A6  | client 去重：`SETTINGS_DEFAULTS`(704-733)/`SETTINGS_LIMITS`(735-761)/clamp*(850-893) 是 host 副本，**已漂移**（client 27 键 vs host 32 键，缺 `immuneTurns/tiers/confirmedHosts/pairingEnforcement/timeoutMs`）→ 只用 host 回传值    | 待开始 |
| A7  | i18n 三存储合一：`locale/*.json` + inline dict(104 键) + `LOCALE_EXTRA`(307 键)，靠文本扫描测试守一致                                                                                                                                | 待开始 |

### C · casefile

| #   | 事项                                                                                                                                                                                                                                                                                    | 状态                                                                                                                                                                                                                                   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | 闭包不变量                                                                                                                                                                                                                                                                              | `core/closure.js` 收口**时效规则**（`CHECK_TTL_MS` + `ageOfTimestamp`），三个闸门（逐义务关闭 / 项目级关闭 / stale 扫描）不再各写 24h 与时间戳算术；三处的**判定口径**保持不同（逐义务 fail-closed、stale 扫描只看超时），没有强行合并 | 已完成（口径合并留给产品） |
| C2  | casefile 分层：工具动作表（`tool-handlers.js`）+ 规格包/报告/打包/摄入（`spec-actions.js`）+ 回收站（`trash-actions.js`）+ 自主与构建循环（`autonomy-actions.js`）+ 审计口径（`core/audit-origin.js`）；actions.js 1981 → 970 行（−51%）。剩余：模型对象 CRUD 再拆、Remote 声明对照测试 | 进行中                                                                                                                                                                                                                                 |
| C7  | 堆叠 JSDoc 清理：**已完成并机器化** —— 全仓 29 处已清零，ARCH015（多行块后紧跟 `/**` 即报错，`@typedef` 例外）已接入 `pnpm check`；规则刻意不覆盖「单行注释 + @type 注解」这种既有写法                                                                                                  | 已完成                                                                                                                                                                                                                                 |
| C3  | 拆 `actions.js`：**已并入 C2** —— 实际落地为 5 个模块（spec / trash / autonomy / tool-handlers / core 原语）而非原计划的 8 个角色模块；`actions.js` 970 行（−51%）保留为组合根。剩余模型对象 CRUD 属于同质薄方法，继续拆的收益低于维护成本                                              | 已完成（口径调整）                                                                                                                                                                                                                     |
| C4  | 拆 `core/store.js`(863) → 原语 / 审计 / 项目库 / trash / 产物+会话 5 模块                                                                                                                                                                                                               | 待开始                                                                                                                                                                                                                                 |
| C5  | 结构化错误信封：blockers 现在被 `join("、")` 编进中文消息、客户端再正则解析回 token（靠 `blocker-labels.test.js` 粘合）→ `RemoteError(code,msg,{blockers})`                                                                                                                             | 待开始                                                                                                                                                                                                                                 |
| C6  | 哈希 6 处自建 `createHash("sha256")`                                                                                                                                                                                                                                                    | 用户报告路径 / CLI 检查 / 产物去重 / 工具面哈希 / 导出包摘要 全部走 `core/digest.js`（新增 `hashBytes`）；checks.js 自制 `sha256OfFile` 删除                                                                                           | 已完成                     |

### N · next-step

| #   | 事项                                                                                                                                                                                                                                                                 | 状态     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| N1  | next-step 的 6 个 eligibility 模块合并：**否决** —— 闸门顺序已经只在 `gates.js` 的 `cheapSkipReason()` 一处（9 条有序判定，阈值委派给各自权威）；其余模块是档位/在途登记簿/预算/构建身份/会话投影，合并会得到互不相干的浅模块。理由见进度第 45 轮                    | 已否决   |
| N2  | 失败原因词表合一：6 套词表 + 24 处 `reason:"…"` 字面量 + client 16 条手抄映射（无守卫测试）→ host enum + classifier + 「每个 reason 都有 client 映射」测试                                                                                                           | 待开始   |
| N3  | 拆 `service.js`(1552) → `session-view.js`(session/deriveMessages 适配，现在同一轮最多算 3 次) + `card-pipeline.js`(生成编排)，service 只剩生命周期 + RPC                                                                                                             | 待开始   |
| N4  | 事件日志单一所有者：`events.js` 管路径与滚动，但 `service.js:1440` 又手拼 `events.jsonl.1`；`report.parseEvents` 自己重解析                                                                                                                                          | 待开始   |
| N5  | 生成策略合并：**兜底预算 500 两份 → 1 份**（`DEFAULT_BASE_TOKENS` 由 generation-budget 拥有，generation-recovery 与其测试都改为 import；测试的基线也从 `DEFAULT_SETTINGS.maxTokens` 派生，不再手抄）。剩余：兜底 500 与设置默认 2000 不一致，是否需要对齐 = 产品决策 | 部分完成 |

### D · session-delete / btw / artifacts

| #   | 事项                                                                                                                                                                                                                                                                                                                              | 状态                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| D1  | session-delete `operations.js` 拆模块（1531 → 1205 行）：体检段→`lib/health.js`、错误原语→`lib/errors.js`、恢复收尾→`lib/restore-finish.js`、批量骨架→`lib/batch.js`。**`makePlan` 不抽**：Deletion Test 不通过（一次性内聚流程，抽了只是转发层）                                                                                 | 已完成                        |
| D2  | **三套操作记录 + 3 种审计形状**并入 C-3/C-4：session-delete 持久 JSONL（4KB 行上限、0600）、artifacts 只写 `ctx.logger`（不落盘）、rewind JSONL 无上限无队列——字段集合三者不同。「审计是否必须落盘」是产品决策（ADR 0002 只要求 logger），取证需求已做成持久 JSONL                                                                | 待开始（部分阻塞：见 §0 B-5） |
| D3  | **artifacts `store.js` 拆 + 单一访问路径**（1076 行）：meta/filter、写与版本、trash 三模块；`tool.js` 现在直连 store 且自带第二套 `{ok:false,code}` 信封（应复用 `library.js` 的校验/写入原语）；删 `index.js` 的 ~30 个零 importer 聚合导出                                                                                      | 待开始                        |
| D4  | **btw `service.js` 拆 + run-state 合一**（629 行）：命令处理搬 `handle.js`；`notice` 与 `live` 是两个内存 run 状态、各自轮询与清理 → 合一；allowedTools 双权威（config vs settings）；提示词两 owner（`prompts.js` vs `bounded.js`）；成本/耗时 client 有副本（`client.js:350/368`，`format.js` 自称「等价副本」）→ host 预格式化 | 待开始                        |
| D5  | **contract 守卫补齐**：session-delete / btw 缺 `remote-declarations` 静态对账（artifacts 已有）；btw / artifacts 的 client 词典与 `locale/*.json` 缺键集对账（session-delete 已有 `client.test.js:220-231`）；artifacts 的 `client.js` 注入 `locale` 却 0 次使用、UI 中文硬编码                                                   | 待开始                        |
| D6  | **session-delete / artifacts 的 service 样板表驱动**：session-delete 303-486 行是 18 个「try/catch + rethrow」复制；artifacts 4 个破坏性方法各写一遍 try/finally 审计（只有 `declareRemote` 表驱动）                                                                                                                              | 待开始                        |
| D7  | 纯删除：`refs.describeTrashRoot`（从未调用）、`btw markdown.parseInline`、`btw notice.NOTICE_STATES`；ADR 0004 的文件图已过时（写着 `lib/reconcile.js`、8 个 host 文件，实际是 `receipts.js`、18 个）                                                                                                                             | 待开始                        |


## 4. 工具链与防回归

`scripts/` 31k 行 = 仓库的 20%。审计结论：**16 个冒烟脚本里约 3.5k 行（16%）是同构基础设施**，
而 `scripts/lib/` 今天只吸收了 0 行——这是「同一段宿主引导抄 8 份」的根因。

| #   | 事项                                                                                                                                                                                                                                                                                                                                           | 状态                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| T14 | 架构地图新鲜度：ARCH016 要求 README §2.1 覆盖每个领域模块（名字出现即可）                                                                                                                                                                                                                                                                      | 已完成                                 |
| T17 | 治理规则自身的完整性：ARCH011 补正反用例；新增元约束「检查器里的每条规则都必须在单测里出现」（负向验证过）。现状 16 条规则 / 21 条用例                                                                                                                                                                                                         | 已完成                                 |
| T15 | Remote 声明与实现的一致性：ARCH017 要求每个 `declareRemote(类,"名")` 有同名方法                                                                                                                                                                                                                                                                | 已完成                                 |
| T1  | 架构检查脚本 + 基线棘轮（ARCH001–011）+ 14 个单测                                                                                                                                                                                                                                                                                              | 已完成                                 |
| T2  | `scripts/lib/` 共享逻辑：**冒烟失败报告**抽成 `lib/smoke-report.mjs`（8 份 → 1），并由 `test-conventions.test.js` 禁止再定义本地 `fail`。其余同名函数（`browserScript` 7 份、`run` 3 份、`check`/`decodeZstdFrames`/`commandLogDiagnostics` 各 2 份）判定**不抽**（理由见进度第 40 轮）                                                        | 已完成                                 |
| T3  | `lib/web-smoke.mjs`：临时宿主 boot（mkdtemp→profile→workspace→pack/install→spawn→waitForBoot→ego→解析）8 份 1,156 行 + 收尾 8 份 200 行 → 一份。预计 −1,100 行                                                                                                                                                                                 | 待开始                                 |
| T4  | 7 份 settings-save-status 的对照表：已完成 —— `docs/testing/settings-save-status.md`（状态机 + 断言清单 + 各包差异），并由 `scripts/test/test-conventions.test.js` 保证「7 份都在」且「无 ≥100ms 固定 sleep」                                                                                                                                  | 已完成                                 |
| T5  | 扩 `lib/browser-helpers.mjs`：`purgeLoopbackCookies` 3 份、composer 输入、clickByText、dialog 文本、截图 → 一份（§6.3 三条硬约定集中）                                                                                                                                                                                                         | 待开始                                 |
| T6  | `workspace-register.mjs` 增 `seedTestWorkspace()`，替掉 6 处手写 `workspace.json`（现存 realpath/symlink/原子写保护只有 CLI 用到）                                                                                                                                                                                                             | 待开始                                 |
| T7  | gate / gate-all 的 plan、runner、汇总收敛到 `lib/gate-plan.mjs`（两套 stage 循环 + 两套 runner + 两套报告，−500~600 行）                                                                                                                                                                                                                       | 待开始（输出格式是否统一 = 产品决策）  |
| T8  | 门禁 SSOT：「哪些插件 / 哪些阶段」现在 4 处手工同步且**已经不一致**（CI dry-run 只列 5/8 个插件）；收敛成一份数据，CI verify 直接调 `pnpm verify`；nightly 的 `probe-runtime` 无 `--surface` 会 SKIP 假绿                                                                                                                                      | 待开始（`.github/**` 属人工合并档）    |
| T9  | `checkRepo` 单函数 478 行、`smoke-projects` 单块 4,914 行、`build-index` icon 流水线 → 按规则/阶段拆函数，为「函数级体积棘轮」铺路                                                                                                                                                                                                             | 待开始（需产品决策：是否接受基线登记） |
| T10 | 补机器检查：① 禁止冒烟脚本重新定义 `fail`（已做，见 T2）；② **每个 `scripts/*.mjs` 必须有入口**（package.json / workflow / import / 文档），做过负向验证；③ **顶层脚本不许互相 import**（共享逻辑走 `scripts/lib/`）。②③ 已接入 `pnpm test`，扫描跳过 `.` 开头的临时探针文件（并发测试会创建）                                                 | 已完成                                 |
| T11 | `automerge-guard.mjs` 头注释与行为一致（已核对：文件头 4–9 行明确写「武装权只在 guard 手里」，代码里有 `armAutoMerge`）                                                                                                                                                                                                                        | 已完成                                 |
| T12 | 测试里的固定 sleep：**已收口** —— 6 份 settings-save-status 统一用 `waitUntil` 轮询、btw 面板降级定时器、projects b4-store 两处改轮询。口径：只有「等异步效果发生」的才改，真实超时语义（`deadline.test.js`）与微任务让出（`sleep(5)`）保留                                                                                                    | 已完成                                 |
| T16 | 源码文本断言整理：**换了个更好的做法** —— 接线契约没有运行期出口时，把字面量收成「词表 + 快照」（projects 审计动作 118 条 / 21 领域已经建好，`test/audit-actions.test.js`），守卫从逐处正则变成一处清单；`pin.test.js` 里与 Remote 快照重复的断言已删。剩余：`service-wiring-guards`（41 处）/ `autoresolve` / `coordinator-wiring` 的逐处正则 | 进行中                                 |
| T13 | 死 Remote 端点清理：**30 → 3**。casefile 删 13 个（actions 都能经 12 个工具触达）、projects 删 3 个真死方法 + 11 条无人调的声明（方法保留，内部仍在用）。剩 3 个是 casefile 的 L3 入口（setAutonomy / autonomyStatus / loopStatus），等 L3 接线后基线条目自动清空                                                                              | 已完成（L3 三个待接线）                |


## 5. 已确认不做的

- 不为了「目录整齐」搬文件：移动文件本身不降低复杂度，除非同时消除重复或缩短依赖。
- 不为了减少行数牺牲可读性（不合并语义不同的概念、不压缩成一行）。
- 不在没验证宿主行为的前提下改 client 半的模块形态（见 B-3）。
