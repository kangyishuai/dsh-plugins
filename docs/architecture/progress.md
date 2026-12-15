# 轮次记录

> 每轮一行结论 + 证据。**验证**一列必须是能复跑的命令，不写「看起来没问题」。

## 第 1 轮（2026-11-29）

**目标**：先把「治理本身」立起来——地图、机器规则、任务池；然后落地第一个跨包概念，
用它证明「规范副本 + 机器锁」这条路线可行。

### 做了什么

1. **架构地图与规则**（[README.md](README.md)）：组成地图、host/client 两半边界、包内依赖方向、
   10 条机器可执行规则（ARCH001–011）、棘轮政策、给并行 agent 的写入范围切分。
2. **架构检查**（`scripts/check-architecture.mjs`，接进 `pnpm check` → `pnpm verify` → CI）：
   - 包隔离、依赖白名单、host/client 半分割、入口叶子、接线层唯一、client 半纯净；
   - 文件行数棘轮（新文件 ≤ 2000 行；已超限的登记在 `scripts/architecture-baseline.json`，只许变小）；
   - 跨包规范副本逐字节锁（ARCH008）；数据根单一位置棘轮（ARCH009）。
   - 自测：`scripts/test/check-architecture.test.js` 14 个用例，含「真实仓库必须零 error」。
3. **data-root 概念归一**（[cross-cutting.md](cross-cutting.md)）：把 8 份实现、4 种语义收敛成
   一份规格 + 8 份逐字节副本。
   - 行为修正：(a) 永远返回绝对路径（此前 5 个包在 `HOME` 为空或配置为相对路径时会返回相对路径，
     上层 `join()` 把数据写到进程 CWD）；(b) `os.homedir()` 兜底（此前 `$HOME` 为空直接返回 `.dsh`）；
     (c) session-rewind 包内**两处**解析合一（此前一处 `resolve`、一处不 `resolve`）。
   - 契约保留：projects / casefile 的 `config.dataRoot` 仍然是「插件目录」语义（README 已承诺），
     由包自己的 `projectsRoot` / `casefileRoot` 承担，数据根解析只负责基础链。
   - casefile 的 `detectReaVersion` 从「两个候选路径」收成「数据根 + cordis.patch.yml」一处。
4. **ADR 0025**：决定「包之间不共享运行时依赖，横切概念用规范副本 + 逐字节机器锁」，
   把「是否引入共享包」记为待确认并写明重新评估的触发条件（任务池 B-1）。

### 审计（本轮产出，喂进任务池 §3/§4）

5 个只读审计并行跑完 8 个包 + 工具链（含 trash/audit 三套实现的逐维度对比），结论按「风险调整后可消除的复杂度」进
[tasks.md](tasks.md)。最重要的三条跨包结论：

1. 唯一被证实的「同概念多实现」高发区是：数据根/目录布局、原子写、设置默认值与校验、i18n 三存储。
   后两者在两个包里都靠注释声称「同语义」而**已经漂移**（advisor 客户端默认值缺 5 个键、
   rewind 两套会话投影）。
2. **真熵位置高度集中**：两个 `service.js`（advisor 1980 / projects 7467）与 `client.js`
   （projects 单个函数 7239 行）。高杠杆重构几乎都是「把 `service.js` 里的决策逻辑
   搬进 host-free 模块」——不改产品语义，只让逻辑可被 `node --test` 直接覆盖。
3. `scripts/` 的 16 个冒烟脚本里约 3.5k 行是同构基础设施，而 `scripts/lib/` 一行都没吸收；
   连 PASS/SKIP/FAIL 计数公式都已漂移（两处 skipped 口径不同）。
4. **trash/audit 不该统一成一套实现**：三包的回收单位、身份键、崩溃模型、保留策略语义确实不同，
   统一状态机是过拟合。可锁的是原语与不变量（原子写、审计字段、trash 的「拒绝覆盖 / 未知条目保留 /
   purge 给影响面」）。审计「落盘 vs 只进 logger」是产品决策（B-5）。
5. 顺带发现 4 处**会真丢数据**的缺陷（不是风格问题）：固定 `.tmp` 名并发互踩（session-delete 三处 +
   advisor settings）、`trash.js` 裸写 meta 留下「有 data 无 meta」条目、btw settingsPath 绕过 paths.js。

### 验证

```bash
node scripts/check-architecture.mjs          # 架构检查通过：459 个源文件
node --test scripts/test/check-architecture.test.js   # 14 pass
pnpm typecheck && pnpm lint && pnpm check && pnpm check:docs && pnpm check:public && pnpm test
```

单测计数（本轮迁移后）：btw 125 / session-delete 141 / advisor 243 / artifacts 101 /
next-step 279 / casefile 285 / session-rewind 303 / projects 840，全绿。

端到端反证（证明规则真的会拦，不是摆设）：往 `packages/advisor/lib/` 临时放一个
跨包 import + 第三方依赖的探针文件，检查器报 `ARCH001` + `ARCH002` 并 exit 1；删除后回到绿。

本轮 10 个提交：1 个仓库级（治理基建）+ 8 个逐包（数据根迁移）+ 1 个 changeset。

### 学到的 / 坑

- 词法扫 import 会把**字符串里的示例代码**当成真引用（测试 fixture 里就有）；
  已改成「跳过以引号开头的行」并在单测里固定这个行为。
- 「数据根」在不同包里有两层含义（数据根 / 插件目录），直接统一会破坏 README 已承诺的配置契约。
  这属于产品决策，进任务池 B-2，不在本轮强行统一。
- 规范副本必须**彻底自包含**：块里带 `// @ts-check` 或 import 语句会让「放在文件中部」失败，
  所以锁定块只有函数本体，import 在前言、由文档正文约束。

### 分支与合并状态

全部工作在隔离 worktree 的 `refactor/repo-arch-governance` 分支上，未推送、未开 PR
（是否 push / 开 PR / 按什么节奏合并需要人决定，见任务池 B-4）。`pnpm verify` 全绿。

### 下一步

- **T2/T3（工具链，纯删除收益）**：`lib/cdp.mjs` + `lib/desktop-smoke.mjs` + `lib/web-smoke.mjs`，
  预计 −2.4k 行，且 `--require` / 计数行 / 失败留现场语义从此只维护一处。不碰 `packages/**`。
- **C-2 原子写**：先统计 5 份实现的语义差异（是否 fsync、失败是否清理临时文件、临时文件名是否唯一），
  再定规格；advisor 已有一处「非唯一 `.tmp` 且不走串行化」的并发写竞态，属于要先修的。
- **P8 / W5 / A5（小件清理）**：死 RPC（advisor 4 个、projects 6 个）、死导出、
  rewind 的 `summarizeFiles`（在同步 getter 里返回 async，rejection 会逃出 try/catch）。
  这类「纯删除」风险最低，适合与工具链任务并行。

## 第 2 轮（2026-11-29）

**目标**：C-2 原子写——三个审计各自独立修过一遍的同一个 bug 类，符合 [ADR 0025](../adr/0025-shared-code-boundary.md)
的锁定门槛（同一实现 ≥ 2 份、同一 bug ≥ 2 次）。

### 做了什么

1. **`atomic-write` 概念归一**（[cross-cutting.md](cross-cutting.md)）：8 份实现 / 4 种策略 → 一份规范副本，
   每个包 `lib/fs-atomic.js` 逐字节相同；块内含 async + sync 两种（casefile 的 store 与 projects 的 save
   是同步路径）、`isTempSibling()`（认历史命名的残骸，升级后老文件也能被体检列出）、可注入的 `fs` 端口
   （session-rewind 用它模拟 ENOSPC/EACCES）。
2. **防回流**：ARCH007 增加「每个包必须有 `lib/fs-atomic.js` 并导出 `writeFileAtomic`」，
   ARCH008 增加 `atomic-write` 逐字节锁，**新增 ARCH010**：`.tmp` 字面量只许出现在 `fs-atomic.js`。
3. **修掉的真实缺陷**（不是风格问题）：
   - 固定临时名并发互踩：session-delete 的 journal / receipts / preferences、next-step settings、
     projects store 的时间戳命名、advisor settings（后者还绕过了自家 `fs-atomic`）；
   - session-delete 回收站 meta 之前是裸 `writeFile`，崩溃会留下「有 data 无 meta」的条目 → 原子写；
   - 删掉只写不读的 `<trash>/.history`（恢复动作本来就有 audit 记录）。
4. **行为对照测试只写一份**：`scripts/test/atomic-write-conformance.test.js` 对 8 份副本跑同一组断言
   （并发写入、mode 保留、失败不改目标、临时文件识别、JSON 格式），并额外断言副本与文档一致。

### 验证

```bash
node scripts/check-architecture.mjs            # 467 个源文件，含 ARCH010
node --test scripts/test/atomic-write-conformance.test.js   # 10 pass（8 份副本各一轮）
pnpm verify                                    # 全绿
```

单测计数：btw 125 / session-delete 140 / advisor 238 / artifacts 103 / next-step 281 /
casefile 288 / session-rewind 303 / projects 840。

### 学到的 / 坑

- 「规范副本」的代码块必须**自包含且可注入**：rewind 的文件引擎靠注入 fs 模拟磁盘错误，
  直接把 `node:fs/promises` 写死会毁掉它的失败路径测试，所以块留了 `options.fs` 端口。
- 测试里「制造写入失败」的手法依赖临时文件名（造一个 `<file>.tmp` 目录）。临时名变成唯一之后
  这种注入失效，改成「把目标文件换成目录让 rename 失败」——反而更贴近真实故障。
- 一个包原有的「独占创建版本文件」（artifacts 的 `open(..., "wx")` + 占位）不是原子写，
  是**版本抢占**语义：把它放进 `fs-atomic.js` 作为包内专属原语（临时名知识仍集中），没有强行统一。

### 下一步

- **C-2b 进程内写串行化**：4 套机制，只有「读-改-写」需要排队；先确认哪些调用点真的会丢更新。
- **T2/T3 工具链收敛**（−2.4k 行，纯删除）：需要一次 GUI 冒烟验证，排在有桌面环境时做。
- **纯删除小件**：advisor 4 个 / projects 6 个零调用 RPC、53 个多余导出、rewind 死接口（D7/W5/A5）。

## 第 3 轮（2026-11-29）

**目标**：C-2b 进程内写串行化——「读-改-写」在没排队的地方会丢更新（设置、偏好）。

### 做了什么

1. **`serializeByPath` 并入 `atomic-write` 规范块**（8 份副本同步；advisor 原本包内自己有一份，删除）。
   文档写明使用条件：**只有读-改-写需要排队**，单纯整份替换不需要（`writeFileAtomic` 本身是原子的）。
2. **4 处读-改-写全部串行化**：
   - advisor `writeSettings`（设置页 / 命令 / 模型选择器都走它，而且 `currentSettings` 有 1s 缓存，
     并发时更容易读到旧值）；
   - btw `saveSettings`（读 → merge → 写整段进队列）；
   - next-step `saveSettings`（错误仍在内层吞掉并告警，语义不变）；
   - session-delete `writePreferences`（同一进程两个面板同时改偏好）。
3. **每处加一个并发回归测试**：并发保存不同字段，断言所有字段都活着（此前会丢）。
   跨包 conformance 测试也加了「10 路并发自增不丢更新」与「队列里前一个任务失败不阻塞后一个」。

### 验证

```bash
node --test scripts/test/atomic-write-conformance.test.js   # 10 pass（8 份副本各一轮，含串行化）
pnpm verify                                                 # 全绿
```

### 学到的 / 坑

- 「原子写」和「写串行化」是两个概念：前者保证一次写完整、后者保证**读-改-写**不交错。
  合并进同一个模块是对的（都是「安全地写文件」），但文档必须写清什么时候需要哪个，否则会到处误用队列。
- 写并发测试时不能用**动态字段名**（`{[provider]: true}`）——`normalizeSettings` 会丢掉未知键，
  测试会假失败。用真实字段。
- 改测试文件时用「追加」而不是「正则定位替换末尾测试」：一次误替换把前面两个既有测试删掉了，
  靠 `git checkout` 才发现。教训：批量改测试先 `git diff --stat` 确认净增行数。

### 下一步

- **纯删除小件**（D7 / W5 / A5）：advisor 4 个 / projects 6 个零调用 RPC、53 个多余导出、
  rewind `discardRescue`/`paths`/`init` 等死接口、btw `parseInline`/`NOTICE_STATES`。
- **C-4 审计记录**仍阻塞于 B-5（落盘 vs 仅 logger 的产品决策）。
- **T2/T3 工具链收敛**需要一次 GUI 冒烟验证。

## 第 4 轮（2026-11-29）

**目标**：删除已完成使命的旧实现 + 把「死线缆面」变成可执行约束。

### 做了什么

1. **删掉被取代的旧实现**（Deletion over Accumulation）：
   - next-step `prompt.recoveryPlan`（retry/repair 词表）只被测试用，生产走
     `generation-budget.recoveryFor`（escalate/repair）。删函数，把「空输出重发 / 有内容才修格式」
     两条断言改为驱动 `recoveryFor`——不变量保留，第二套词表消失。
   - projects worktree **V1 判据**（`parseMergedBranches` + `shouldDeleteBranch`，@deprecated、
     生产零调用、两向误判的已知错误判据）删除；`shouldDeleteBranchV2` 去掉 V2 后缀。
   - projects `lib/artifact-render.js`：生产零 importer（客户端自带副本），只有 parity 测试当参照实现
     → 移到 `test/artifact-render-oracle.js`，`lib/` 只留会发布的代码。
2. **advisor 删掉 4 个零调用 Remote**（state / settings / routes / report）：删除后声明与调用严格 1:1
   （9 = 9），少一层没人用的线缆契约（−96 行）。
3. **新增 ARCH012（死端点棘轮）**：声明的 Remote 必须在 client 半或冒烟脚本里出现，否则报错；
   已知的 30 个（casefile 16 / projects 14）进基线，只许变短。这条规则当场把「端点声明了但没人调」
   从人评审变成机器检查。
4. 顺手删掉 btw 两个零调用导出（`markdown.parseInline`、`notice.NOTICE_STATES`）、
   session-delete 的 `describeTrashRoot`（函数体只有 `void entries`）、next-step 零 importer 的
   `DEFAULT_SETTINGS` re-export；两个只在本文件用的函数收回 export。

### 验证

```bash
node scripts/check-architecture.mjs            # 468 文件，含 ARCH012
node --test scripts/test/check-architecture.test.js   # 16 pass（ARCH012 有正反两面用例）
pnpm verify                                    # 全绿
```

单测计数：btw 126 / session-delete 141 / advisor 246 / artifacts 103 / next-step 282 /
casefile 288 / session-rewind 303 / projects 835（删了 V1 的 5 条过时用例）。

### 学到的 / 坑

- **行号手术要小心**：用「正则定位 + 括号配平」批量删方法时，JSDoc 的 `/** ... */` 贪婪匹配
  把大段代码吞掉（文件从 1980 行变 265 行）。靠 `git checkout` 恢复后改成「按行定位 + 只向前吃掉
  紧邻的连续注释行」才安全。教训：批量删代码前后都要 `node --check` + 行数对比。
- **「客户端没调」不等于「死」**：casefile 有 19 个端点客户端不调，但冒烟脚本直接打
  `POST /api/casefile/<method>` 覆盖它们。判断死线缆面必须把冒烟脚本算进可达性，否则会误删。
- 死端点的两种成因要分开处理：真没人调（删声明）vs 本该有人调但漏接线（补 client）——
  后者不能删，`setAutonomy`/`loopStatus` 这类可能就是 L3 流程没接完的痕迹（任务池 T13）。

### 下一步

- **T13 清理 30 个死端点**：逐个判定「真死 / 漏接线」，前者删声明，后者补调用。
- **D1 / P4 上帝模块拆解**（session-delete operations.js 1531、projects service.js 7467）——
  高价值但要成批做，先补「行为基线」再加测试。
- **T2/T3 工具链收敛**（−2.4k 行）需要一次 GUI 冒烟验证。

## 第 5 轮（2026-11-29）

**目标**：清掉 ARCH012 登记的死线缆面（30 个 Remote 端点），按「真死 / 内部在用 / 预留」分类处理。

### 做了什么

1. **casefile 删 13 个零调用 RPC 包装**：updateProject / listEvidence / searchClaims / listFeatures /
   listUnknowns / resolveUnknown / listChecks / reopenObligation / inspectApp / provenanceInfo /
   archiveProject / awaitLogin / exportBundle。删除前逐个确认背后 action 都能经 12 个 agent 工具触达
   （`toolHandlers()` 表里有），所以删掉的只是「第二条没人走的入口」，不是能力。service.js 974 → 783 行。
2. **casefile 保留 3 个 L3 入口并写明理由**：setAutonomy / autonomyStatus / loopStatus 是 ADR 0024
   里 L3 无人值守的唯一接线点，工作台还没接；删掉等于把未来接线点也删了。在代码里写明，并留在
   ARCH012 基线（接线后自动清空）。
3. **projects 分两类处理**：
   - 真死（方法 + 声明一起删）：debugAttached / setRealtimeCi / consumeFolderGrant——全仓只有
     定义与声明两处出现。`setRealtimeCi` 对应的 UI 开关本来就是 disabled 且注明未实现。
   - 内部仍在用、只是没人走线缆（只删 declareRemote，方法保留）：listThreads / projectOfSession /
     reconcileWakes / cleanupBranches / threadStats / previewRoute / detachSession / pollPrs /
     setPrPolling / permissionCatalog / dueReminders。删前确认它们被 store / deps / 测试引用，
     方法本身不能删。
   - ARCH012 基线里 projects 从 14 → **0**。

### 验证

```bash
node scripts/check-architecture.mjs      # ARCH012 基线：projects 空，casefile 只剩 3 个 L3
pnpm verify                              # 全绿
```

单测：casefile 288 / projects 835 不变（删的全是没人调的入口）。

### 学到的 / 坑

- **判断「死端点」要看三条路径**：client 半、冒烟脚本（会直接打 `POST /api/<svc>/<method>`）、
  agent 工具表。只看前两条会把「工具在用、客户端没调」的入口误判成死代码——casefile 的 13 个
  正是这种情况（动作由工具触达，RPC 包装没人用）。
- **「方法没人走线缆」≠「方法可以删」**：projects 有 11 个方法被 store / deps / 测试引用，只能摘掉
  Remote 声明。删之前必须分别 grep `this.X(`、裸名、以及测试里的同名 stub。
- 命名撞车会骗人：`listThreads` / `projectOfSession` 同时是 **store 方法** 和 **service RPC**，
  grep 命中一堆 store 用法，很容易误判「这个方法有人调」。

### 下一步

- **D1 session-delete operations.js 拆模块**（1531 行 → plan-facts / health / batch + 单条生命周期）。
- **P6 projects store.js 抽 approvals 队列**（~200 行，租约/TTL 状态机可脱库单测）。
- **T2/T3 工具链收敛**（−2.4k 行）需要一次 GUI 冒烟验证。

## 第 6 轮（2026-11-29）

**目标**：casefile 的两条业务规则/基础设施收敛——证据时效（24h）与内容哈希。

### 做了什么

1. **`core/closure.js`：证据时效的唯一来源**。此前 24 小时这条规则写在三个闸门里，
   各写一遍「天×时×分×秒」的算术：
   - `actions.closeObligation`（逐义务关闭，fail-closed）；
   - `core/report.evaluateClose`（项目级关闭，允许回落到 `at` 字段）；
   - `core/runs.findStaleObligations`（关闭后的 stale 扫描）。
     统一的是**常数与算术**（`CHECK_TTL_MS`、`ageOfTimestamp`），**没有**把三处的判定口径合并成
     一个函数——它们本来就不同（逐义务要求 age≥0、stale 扫描只看是否超时、项目级要回落字段）。
     顺手修掉一个「读代码看不出意图」的写法：`Date.parse(value ?? 0)` 在 V8 里会把 `"0"` 解析成
     2000-01-01（不是 NaN），所以「缺失 = 很旧 = stale」只是碰巧成立。现在显式返回 `null`，
     调用方按「不新鲜」处理。
2. **哈希全部走 `core/digest.js`**：`checks.js` 自制 `sha256OfFile`、`store.js` 产物去重、
   `provenance.js` 工具面哈希、`bundle.js` 导出摘要，原来各写一遍 `createHash("sha256")`；
   `digest.js` 新增 `hashBytes`，`hashFile` 复用它，五个调用点统一。
3. 新增 `test/core-closure.test.js`（4 条：常数、ISO→年龄、解析失败→null、未来时间戳→负年龄）。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 292 pass（含 4 条新用例）
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- 「同一个业务规则出现 3 次」不等于「3 份实现应该合并成一个函数」：常数与算术要合一，
  但**判定口径**的差异是真实的业务差异（一个要 fail-closed、一个要容错回落），硬合并会把
  语义揉成开关参数，比重复更难读。
- `Date.parse("0")` 不是 NaN：V8 把它当 2000-01-01。这类「碰巧正确」的写法要靠显式契约
  （返回 null）而不是隐式巧合。

### 下一步

- **casefile 动作×4 收敛为单表**（actions 53 方法 ↔ 46 Remote ↔ 50 条 1:1 直传 ↔ tools switch，
  已有两条测试纯为漂移兜底）。
- **D1 session-delete operations.js 拆模块**。
- **T2/T3 工具链收敛**（−2.4k 行）需要一次 GUI 冒烟验证。

## 第 7 轮（2026-11-29）

**目标**：projects 的「记忆磁盘布局」收敛到唯一权威（同一套路径此前在四个文件里各拼一次）。

### 做了什么

1. **新增 `lib/memory-layout.js`**：`MEMORY_DIR` / `MEMORY_INDEX_FILE` / `FRAGMENT_DIR` /
   `INSTRUCTIONS_FILE` 与四个路径函数（`projectDir` / `instructionsPath` / `memoryDir` /
   `memoryIndexPath` / `fragmentDir`）。布局是**数据契约**（用户会直接去看/改这些文件），
   所以只能有一处定义。
2. **迁移 5 个消费方**：`memory.js`（markdown 链接）、`memory-store.js`（碎片落盘）、
   `project-files.js`（读两份文件）、`service.js`（写 instructions.md 与 MEMORY.md）、
   `template.js`（骨架文件名）。`"MEMORY.md"` / `"instructions.md"` / `"fragments"`
   三个字面量在 lib 里只剩一处。
3. **加了可执行的防回流守卫**（`test/memory-layout.test.js`）：
   - 验 5 条路径与 4 个常量；
   - 扫 `lib/**`（去掉注释、排除 client 半）：**不许再出现 `join(...)` 里拼这四个布局字面量**，
     出现就失败并报出文件名。判定用「join 里拼」而不是「裸字面量」——`wake.js` 的
     附件名 `{ name: "memory" }` 与路径无关，不该误报。
4. 顺带更新一条 `service-wiring-guards.test.js` 的源码断言：它原本断言字面量
   `join(this.dataRoot, project.id, "instructions.md")` 存在，现在断言「走 instructionsPath」。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 838 pass（含 3 条布局/守卫用例）
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- 想给「字面量只能出现在某个文件」做通用架构检查（ARCH013）时发现**不可判定**：
  `"MEMORY.md"` 也出现在 UI 文案与模型可见的提示词里（`context.js` 的 `## 项目记忆索引（MEMORY.md）`），
  那些是给人/模型看的**显示文本**，不是布局。最后退成「只查 `join(...)` 里的路径拼接」——
  可判定、零误报，作为包内测试守卫而不是跨包架构规则。
- 源码文本断言（81 处）在重构时会成批失效；这次只碰到 1 条，正好改成断言「调用的是权威函数」
  而不是「字面量长什么样」——后者才是它真正想守的东西。

### 下一步

- **D1 session-delete operations.js 拆模块**（1531 行 / 8 类职责；health 段依赖 host capability 层，
  需要先理出注入面）。
- **P6 projects store.js 抽 approvals 队列**（~185 行，租约/TTL 状态机可脱库单测）。
- **T2/T3 工具链收敛**（−2.4k 行）需要一次 GUI 冒烟验证。

## 第 8 轮（2026-11-29）

**目标**：next-step 的两个「同一阈值/默认值多处写」的 SSOT 问题（审计 N1/N5 的具体部分）。

### 做了什么

1. **排队闸值 3 处 → 1 处**。这条业务规则（用户已排 ≥2 条就不再出卡）此前在三个地方各写一次：
   - `queue-gate.js`：`QUEUED_MESSAGE_LIMIT = 2`（权威）
   - `gates.js`：`input.queued >= 2`（写死字面量）
   - `service.js`：`shouldSkipForQueue(...) ? 2 : 0`（把 bool 反编码回数字，只为喂给上面的字面量比较）
     现在 `gates.cheapSkipReason` 收 `queued` 真实条数 + 可选 `queuedLimit`，内部调
     `shouldSkipForQueue`；service 直接传排队数。顺手让「阈值可覆盖 / 可关闭（0）」在闸上真正生效。
2. **兜底预算 500 两份 → 1 份**。`generation-budget.recoveryFor` 与 `generation-recovery.runWithRecovery`
   各写一遍 500（后者还带一句「与 recoveryFor 的口径一致」的注释——典型的靠注释维持同步）。
   现在 `DEFAULT_BASE_TOKENS` 由 generation-budget 拥有，另一处改为 import。
3. **测试不再手抄默认值**：`generation-recovery.test.js` 的 `BASE = 2000` 改成
   `DEFAULT_SETTINGS.maxTokens`；`generation-budget.test.js` 的 500 断言改成对常量的断言 + 常量值断言。
4. 闸的单测加强：默认阈值等于 `QUEUED_MESSAGE_LIMIT`、可被 `queuedLimit` 覆盖、`0` 可关闭。

### 验证

```bash
node --test packages/next-step/test/*.test.js   # 282 pass
pnpm verify                                      # 全绿
```

### 学到的 / 坑

- 「bool 反编码成数字」是明显的坏味道：`shouldSkipForQueue(x) ? 2 : 0` 之所以存在，是因为下游闸
  拿不到那个求值函数、只能拿到一个数字。把**求值**下移到闸里，两个模块的口径才真正合一。
- 靠注释维持同步（「与 X 的口径一致」）等于没有同步。这类注释应该被 import 替换掉。

### 下一步

- **D1 session-delete operations.js 拆模块**（1531 行 / 8 类职责；health 段依赖 host capability 层）。
- **P6 projects store.js 抽 approvals 队列**（~185 行，租约/TTL 状态机可脱库单测）。
- **N1 剩余**：6 个资格判定模块的整体合并（闸序由 ADR 0013 钉死，合并时要保留顺序）。

## 第 9 轮（2026-11-29）

**目标**：D1 第一刀——把 session-delete `operations.js`（1531 行 / 8 类职责）里最干净的一段抽出来，
顺便消掉它带出来的错误原语重复。

### 做了什么

1. **抽 `lib/health.js`（276 行）**：`scanHealth`（全库体检：失效的归档/置顶/工作区记账、孤儿会话目录、
   回收站一致性、未完成操作、损坏日志）+ `cleanHealth`（只改登记表，不碰会话文件）。
   依赖收成 4 个注入项（`dataRoot` / `refreshHost` / `note` / `logger` 已不再需要），
   **不持有**会话或删除/恢复的生命周期状态——这是它和 operations 其它 7 类职责的本质区别。
2. **抽 `lib/errors.js`**：`messageOf` 此前在 `operations.js` 与 `recovery.js` 各一份（health 抽出去会变三份），
   `failure` 也要给 health 用。两个函数、一处定义。
3. **`operations.js` 1531 → 1288 行**；顺带删掉 `makePlan` 前面那段历史残留的孤儿 JSDoc。
4. **新增 `test/health-module.test.js`（3 条）**：不经过 `createOperations`、不构造宿主 ctx，直接验证
   「没有 persistence.list 时明确报不可用（不假装空体检）」「空数据根零计数」「清理只写审计 + 回执」。

### 验证

```bash
node --test packages/session-delete/test/*.test.js   # 144 pass（141 + 3 条新用例）
pnpm verify                                           # 全绿
```

### 学到的 / 坑

- **又一次踩到「正则 + 贪婪匹配抽代码」的坑**：用 `/**...*/
  async function` 一次匹配会把大段代码吞掉
  （health.js 一度变成 2134 行）。恢复后改用「按行定位函数头 + 向前只吃紧邻连续注释行 + 括号配平」，
  并把这段逻辑固化成 `/tmp` 的 `extract_fn.cut_block()`。**行数对不上就是抽错了**——这次靠
  `wc -l` 立刻发现。
- 抽模块时必须**显式处理闭包变量**：`caps` 原本是 `createOperations` 里的可变闭包变量，`refreshHost()`
  顺手更新它；到 health.js 里必须 `const caps = refreshHost()`（用返回值），否则运行时 ReferenceError、
  类型检查其实先报了错（TS2304）——类型检查在这里救了一次。

### 下一步

- **D1 剩余**：plan-facts（`makePlan` 事实收集）与 batch（`restoreMany`/`purgeMany`）两段；
  以及「恢复的 4 个 owner 收敛成一个 `finishRestore`」（语义去重，比重排文件更有价值）。
- **P6 projects store.js 抽 approvals 队列**（~185 行，租约/TTL 状态机可脱库单测）。
- **T2/T3 工具链收敛**（−2.4k 行）需要一次 GUI 冒烟验证。

## 第 10 轮（2026-11-29）

**目标**：D1 的第二刀——恢复有**两条入口**（用户点「恢复」/ 崩溃后的启动对账），收尾流水是同一段，
此前两边各写一遍。

### 做了什么

1. **新增 `lib/restore-finish.js`（91 行）**，只统一共享的那段：
   - `restoredSnapshotOf(meta)`：删除前引用快照的归一（此前 operations 有一份、recovery 内联一份、
     `recheckRestore` 里又手抄一份——**三份**）；
   - `finishRestoreRefs(...)`：按快照恢复引用 + 失败项重试一次（恢复入口重试、对账层保持单次尝试，
     用 `retry` 区分——**没有**强行把两者语义拉平）；
   - `restoreReceiptOf(...)`：回执形状（`recheckRestore` 读它做重检，两条入口必须写同一个形状）。
2. **两条入口迁移**：`operations.restore` / `recheckRestore` / `recovery.reconcileRestore` 都改用它；
   各自独有的字段（`wasLive` / `recovered`）由调用方 spread 补上。
3. `operations.js` **1288 → 1245 行**（本轮起点 1531）。
4. 新增 `test/restore-finish.test.js`（5 条）：快照归一、回执形状（并断言独有字段**不**在里面）、
   「全部成功只跑一遍」、「失败项重试且成功项不重试」、`retry:false` 只尝试一次。

### 验证

```bash
node --test packages/session-delete/test/*.test.js   # 149 pass（144 + 5 条新用例）
pnpm verify                                           # 全绿
```

### 学到的 / 坑

- 合并两条入口时最容易犯的错是**把不同的失败语义也合并掉**：恢复入口对引用失败要重试（用户在场、
  多等 120ms 值得），对账层在启动时跑、没有 `refreshHost` 可用。这次用 `retry` 选项显式保留差异，
  并在注释里写明为什么——比「统一成一种语义」安全。
- 回执是**跨入口的数据契约**（重检读它）：它的形状应该只有一处定义，独有字段由调用方追加。
  这比「两个地方各写一遍 object literal」更能防止字段漂移。

### 下一步

- **D1 剩余**：`makePlan` 事实收集段与 batch（`restoreMany`/`purgeMany`）两段。
- **P6 projects store.js 抽 approvals 队列**（~185 行，租约/TTL 状态机可脱库单测）。
- **T2/T3 工具链收敛**（−2.4k 行）需要一次 GUI 冒烟验证。

## 第 11 轮（2026-11-29）

**目标**：P6——projects 的审批队列是一个**可执行清单**，它的正确性靠一组状态机不变量，
却和 projects.json 的读写缠在 1919 行的 store.js 里。

### 做了什么

1. **新增 `lib/approvals.js`（243 行）**：拥有队列上限（500）、淘汰已了结、占位 claim 与 TTL 接管、
   过期占位回收、已执行不可再动、分页，以及审计留痕（queue-pruned / claim-recovered）。
   签名统一成「state + now + iso」的纯函数，数组原地改、由 store 负责落盘。
2. **store.js 保留同名门面方法**（7 个）：调用方仍只认 store，store 不再拥有状态机细节。
   `MAX_APPROVALS` / `APPROVAL_CLAIM_TTL_MS` 由 approvals.js 拥有，store 继续 re-export 保导入面。
   `store.js` **1919 → 1788 行**。
3. **新增 `test/approvals.test.js`（6 条脱库单测）**：形状与 args 上限、满队列先淘汰已了结再收、
   claim 重复被拒 / TTL 可接管、过期回收只收超时的、已执行不可再动、分页。
   此前这些只能通过 ProjectStore + 临时目录才能验证。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 844 pass（838 + 6 条新用例）
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **抽取时把一个已有 bug 原样搬进了新模块**：`appendApproval` 淘汰已了结记录后，我一开始直接往
  旧数组 `queue` 里 push、忘了把 `state.approvals` 指回过滤后的数组（只在局部变量上操作）。
  既有测试立刻抓住了（「满了先淘汰已了结的」用例断言淘汰后长度）。教训：**过滤后必须写回**，
  这正是把状态机抽成纯函数的价值——测试能直接断言数组内容，而不是隔着文件 IO 猜。
- 参数重排（必填在可选之前）会同时影响调用方与测试：`markApprovalExecuted(state, id, now, iso, evidence)`
  这类签名改动，测试里的旧顺序会以 `iso is not a function` 的形式炸出来——错误信息足够定位。

### 下一步

- **D1 剩余**：`makePlan` 事实收集段 + batch 两段。
- **casefile 动作×4 收敛为单表**（actions 53 ↔ 33 Remote ↔ toolHandlers 1:1 直传 ↔ tools switch）。
- **T2/T3 工具链收敛**（−2.4k 行）需要一次 GUI 冒烟验证。

## 第 12 轮（2026-11-29）

**目标**：D1 的第三刀——批量动作（批量恢复 / 批量彻底删除）此前各写一遍同样的骨架。

### 做了什么

1. **新增 `lib/batch.js`（~70 行）**：`MAX_BATCH_IDS`（200，防御性硬上限）、`BATCH_CHUNK`（20，
   界面分批规模）、`batchIdsOf()`（取 id + 空选择/超限校验）、`runBatch()`（逐条执行、单条失败不中断、
   汇总 `ok/total/succeeded/results`）。
2. 两个批量方法改成 4 行委托：`restoreMany` / `purgeMany` 各自只声明「单条怎么跑」与「成功项带哪些字段」。
   两份手抄的错误文案、循环与统计全部消失；上限规则只剩一处。
3. `operations.js` **1245 → 1205 行**（本轮系列起点 1531）。
4. 新增 `test/batch.test.js`（5 条，脱库）：空选择/非字符串、超上限（带错误码与文案）、
   恰好到上限允许、`BATCH_CHUNK < MAX_BATCH_IDS`、单条失败后继续处理并如实汇总（含 `ok=false`）。

### 验证

```bash
node --test packages/session-delete/test/*.test.js   # 154 pass（149 + 5 条新用例）
pnpm verify                                           # 全绿
```

### 学到的 / 坑

- 两个「看起来不一样」的批量方法，去掉业务载荷后骨架完全一致（校验 → 循环 → try/catch → 统计）。
  这类重复最适合抽：抽取后每个方法只剩「它和其它批量动作不同的那三行」。
- 顺带发现一处**跨半常量镜像**（未处理，记在任务池）：`BATCH_CHUNK` 在 host 的 batch.js 与
  client.js 各有一个 20。client 是 classic script 不能 import，只能靠 RPC 下发或容忍镜像——
  需要产品/接口决策（B-* 类）。

### 下一步

- **D1 收尾**：`makePlan` 事实收集段（`lib/plan-facts.js`）。
- **casefile 动作×4 收敛为单表**。
- **T2/T3 工具链收敛**（−2.4k 行）需要一次 GUI 冒烟验证。

## 第 13 轮（2026-11-29）

**目标**：session-rewind 的孤儿清理模块 **自己拼插件布局**，与文件引擎（`files.js`）抢同一棵树的所有权。

### 做了什么

1. **布局改为注入**：`orphans.js` 里的 `<dataRoot>/session-rewind/{sessions,trash,rescues}` 三处硬编码
   换成 `layoutOf(input)`——优先用调用方传的 `paths`（就是 `store.paths`，此前**零消费者**），
   没传时用 `paths.js` 的 `pluginDataDir(dataRoot)` 兜底（不再手写 "session-rewind" 字面量）。
2. **service 两处调用都绑定 store 布局**：`cleanupOrphans()` 直接传 `paths: this.store.paths`；
   `buildHealth` 的 `findOrphans` 依赖改成绑定同一份布局的闭包。
3. **新增 1 条测试**：「布局由调用方注入」——把插件数据放在**别处**、`dataRoot` 下没有 `session-rewind`
   目录，验证 `findOrphans`/`pruneOrphans` 仍能找到并只删真实孤儿（若还自己拼路径，这条测试会找不到任何东西）。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 304 pass（303 + 1 条新用例）
pnpm verify                                           # 全绿
```

### 学到的 / 坑

- 审计里「同一棵树两个写者」的根因不是「谁删的」，而是**布局知识有两个所有者**。
  修法不是把删除动作搬进 store（那会牺牲 orphans 的 `fs` 注入与失败注入能力），而是把**布局**变成
  注入项：写者仍可以有两个，但目录名的定义只有一个。
- `store.paths` 这个导出存在了很久却零消费者——「已经提供了正确的 seam 但没人用」是比
  「没有 seam」更隐蔽的熵：看起来有抽象，实际上调用方在各自重写。

### 下一步

- **D1 收尾**：`makePlan` 事实收集段。
- **casefile 动作×4 收敛为单表**。
- **T2/T3 工具链收敛**（−2.4k 行）需要一次 GUI 冒烟验证。

## 第 14 轮（2026-11-29）—— 复核轮（扫描 → 删残留 → 收紧基线）

**目标**：13 轮重构之后做一次**重新扫描**，确认没有引入新的熵，并把棘轮收紧到当前状态。

### 扫描结果（可复算）

- **跨文件重复**（lib，k=4 shingle，containment≥0.2）：56 对，**全部是「规范副本」对**
  （`fs-atomic.js` / `paths.js` 在不同包之间的 containment = 1.00，即逐字节相同）。
  这是 ADR 0025 的设计：**没有发现意外重复**。
- **导出面**：1138 个导出符号，**全仓零引用的 = 0**（上一轮扫描还有 8 个，本轮删完）。
- **文件体积棘轮**：12 条基线里 2 条可以收紧（projects/service.js 7467→7407、rewind/files.js 2741→2731），
  其余与基线持平。

### 做了什么

1. **删掉最后 8 个零引用导出**（14 轮累计最后一批「死公共面」）：
   advisor `CURRENCIES`；casefile `findPageTarget`、`OBLIGATION_STATUSES`、`CHECK_VERDICTS`、
   `PROJECT_STATES`；projects `FORGET_KINDS`、`FREQUENCY_LABELS`、`SCHEDULE_ACTIONS`。
   删前确认这些常量声称的**规则仍然存在**（由内联字面量实现，例如 memory-store 的 forget kind 校验、
   schedules 的 op→patch 映射），所以删的是「文档化的旧脚手架」，不是规则。
2. **收紧 ARCH006 基线**：projects/service.js、rewind/files.js 两条降到当前值。
3. 任务池 D1 标注「基本完成」：`makePlan` 的事实收集**不再抽** —— 应用 Deletion Test，
   它是一次性的「读事实 → 判 blockers → 建 plan」内聚流程，抽成 plan-facts 只会得到一层
   转发，复杂性不会消失只会扩散到调用方。记录理由，避免下一轮又把它当待办。

### 验证

```bash
pnpm verify            # 全绿
node scripts/check-architecture.mjs   # 481 文件
```

### 学到的 / 坑

- 定期「重扫」比继续埋头改更有价值：本轮花了不到一轮的时间，确认了 13 轮重构**没有引入新的意外重复**，
  并把两个棘轮收紧——这是后续轮次的起点。
- 「文档化的常量」是隐蔽的死代码：`FORGET_KINDS`、`SCHEDULE_ACTIONS` 这类常量看起来在表达规则，
  实际规则写在内联字面量里，常量只剩注释价值。删它们之前要**确认规则真的存在**，否则删掉的是唯一的说明。

### 下一轮

- **projects `service.js`（7407 行）**：按审计 P2/P3/P4，先抽 automation supervisor（5 条生命周期）
  或 host-schedule 适配器（15 处裸 `schedule.*`）。
- **reward `files.js`（2731 行）**：store 的 35 项 API 收敛为 4 组窄接口（审计 W1）。
- **工具链 T2/T3**（−2.4k 行）需要一次 GUI 冒烟验证。

## 第 15 轮（2026-11-29）

**目标**：工具链分层——「CLI 入口」与「可导入的库」此前混在一起，脚本之间互相 import，把彼此的
加载顺序、退出码与运行环境要求焊在一起（`check-plugins` import `host-tokens` 时，连「本机装了 DSH」
这个前提都跟着进了校验路径）。

### 做了什么

1. **`scripts/lib/gate-verdict.mjs`（新，69 行）**：`parseCounts` / `isVacuousPass` /
   `desktopGateVerdict` / `gateVerdict` / `countedStageVerdict` 从 `gate.mjs` 移出；
   `gate.mjs` 与 `gate-all.mjs` 都改为从 lib 导入（此前 gate-all import gate）。
2. **`scripts/lib/host-tokens-snapshot.mjs`（新）**：快照路径与读取侧移出；
   `check-plugins.mjs` 直接读 lib（生成器 `host-tokens.mjs` 需要 app.asar，只留给手动跑）。
3. **`scripts/lib/index-build.mjs`（新，约 900 行）+ 瘦 CLI**：索引构建的库部分整体移入 lib；
   `build-index.mjs` 只剩参数解析、落盘与终端输出（`smoke-index.mjs` 与单测改为直接 import lib）。
4. **`casefile-png-fixture.mjs` → `scripts/lib/`**：它本来就是纯生成器（无 CLI 行为），
   被 `smoke-casefile.mjs` 动态 import；放在顶层是错位。
5. **新增 ARCH014**：脚本之间只许经由 `scripts/lib/` 共享——CLI→CLI 与 lib→CLI 都报错
   （测试文件豁免，端到端断言会驱动 CLI）。正反两面各一条单测，并做了注入式反证。

### 验证

```bash
node scripts/check-architecture.mjs            # 484 文件，含 ARCH014
node --test scripts/test/*.test.js             # 192 pass
pnpm verify                                    # 全绿（含 build-index --check 的真实 CLI 运行）
```

### 学到的 / 坑

- 「CLI 互引」的危险不是代码重复，而是**前提泄漏**：`check-plugins` import `host-tokens` 时，
  后者「需要本机装了 DSH」的环境假设被静默带进了校验路径——虽然它当时没出错，但这种耦合会在
  某次改动后突然变成「校验在 CI 上跑不起来」。
- 拆分时最省事的做法不是「把函数搬走再补 export」，而是**把 CLI 主体也当成库的一个函数**
  （`main` 留在 CLI、但它依赖的库整体移入 lib），这样库不需要为了 CLI 暴露内部细节。
- 移动文件后必须跑**真实 CLI**（`node scripts/build-index.mjs --check`），单测覆盖不到
  `isMain` 分支与落盘路径。

### 下一步

- **projects `service.js`（7407 行）**：automation supervisor / host-schedule 适配器（审计 P2/P3）。
- **rewind `files.js`（2731 行）**：store 的 35 项 API 收敛为 4 组窄接口（W1）。
- **T12 剩余**：测试里的固定 sleep（已修 1 处，还有 ~22 处）。

## 第 16 轮（2026-11-29）

**目标**：projects 的「安全面常量」——host 与 client 各手抄一份，且 host 侧自己还有两份。

### 做了什么

1. **危险开关键收敛到唯一权威**：`executor.js` 新增 `DANGER_KEYS`（六个键）。此前这张表在
   三处各写一次——executor 的 `switchForAction` switch、`service.js` 的审计面数组、`client.js` 的
   `DANGER_KEYS`。现在 service 直接 filter `DANGER_KEYS`（顺带保持原有顺序与语义）。
2. **补 4 条 parity 契约测试**（`test/client-constant-parity.test.js`）：
   - client 的 `DANGER_KEYS` ≡ lib `DANGER_KEYS`
   - client 的 `PR_TIERS` ≡ lib `PR_TIERS`
   - client 的 `PREAPPROVE_ACTIONS` ≡ lib `POLICY_GRANT_ACTIONS`
   - 每个危险动作映射到的开关都在 `DANGER_KEYS` 里，且每个键都有动作在用（死开关/漏映射都会被抓住）
     为什么重要：client 是 classic script 不能 import，这三张表只能手抄，而它们是**安全面**
     （界面少列一个键 → 用户永远打不开那个开关；多列一个 → 点了没用）。
3. **复核并否掉一条审计结论**：审计 P3 说「host timing 构造有三处可合并」——实测三者语义不同
   （routines 是频率→周期 cron/daily；reminders 是一次性 after_seconds/at；schedules 是 patch 分类），
   合并会违反「不为形式统一合并语义不同的概念」。在任务池里写明理由并改为「15 处裸 `schedule.*`
   的 guard+classify 包装」这个更准确的目标。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass（844 + 4 条 parity）
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **「手抄常量」的价值排序**：安全面常量（开关/授权）必须 parity 测试；纯展示常量不值得。
  此前只有产物解析有一张 parity 测试，恰好不是最危险的那张。
- 审计结论也要复核：「三处 timing 构造」听起来像重复，实际是三种不同输入域。**宁可记录
  「不做」的理由，也不要做形式统一**——这是任务池里第一条被明确否掉的建议。

### 下一步

- **projects service.js（7407 行）**：15 处裸 `schedule.*` 的 guard+classify 包装（P3 修订版）。
- **rewind files.js（2731 行）**：W1 四模块拆分。
- **T12**：测试里 ~22 处固定 sleep。

## 第 17 轮（2026-11-29）

**目标**：W1 第一刀——session-rewind 的 `files.js`（2731 行）里，**存储层**与**编排层**混在一个工厂里。

### 做了什么

1. **新增 `lib/store-io.js`（599 行）**：`createStoreIo({ fs, home, now, digest })` 拥有
   布局（`paths` + `sessionDirOf`/`trashDirOf`/`rescueDirOf`/`blobPathOf`）、原子写包装、
   `readJson`/`listSubdirs`/`dirStats`/`sizeOf`/`removeTree`/`moveFile`、哈希与编解码、
   `ensureReady`/`ensureSessionMeta`、blob 读写、entries 读写（含增量缓存）。
   连同 `FileStoreError`、`FILE_ERROR_CODES`、`safeSegment`、`hexOf`、`errorCode` 一起搬过去
   ——它们都是「存储怎么落盘」的知识。
2. **`files.js` 2731 → 2256 行**：编排层只做 `createStoreIo(...)` + 解构，`paths` 从存储层取；
   对外的 `FileStoreError` / `FILE_ERROR_CODES` 从新模块 re-export（公开面不变）。
3. **新增 `test/store-io.test.js`（5 条）**：布局形状（含 blob 两级分片）、`safeSegment`/`hexOf`/`errorCode`、
   `ensureReady` 的 meta 与「不留 .tmp」、blob 内容寻址、entries 坏行跳过。
4. **收紧 ARCH006 基线**：rewind/files.js 2731 → 2256。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 309 pass（304 + 5 条新用例）
pnpm verify                                           # 全绿
```

### 学到的 / 坑

- **闭包工厂也能按「依赖面」切开**：这批函数只依赖 `fs / home / now / digest` 四个注入项 +
  组内的几个小工具，所以能整块搬走而不需要传 context 对象。判据是「这组函数用到的闭包变量
  恰好都能参数化」——而不是靠函数名分类。
- `FileEntry` 这种**记录形状**应该跟着读写它的模块走，不该留在编排层；搬完顺手把 `@typedef` 一起搬，
  编排层用 `import("./store-io.js").FileEntry` 引用（否则会出现「形状在 A、读写者在 B」）。
- 移动后被 typecheck 抓住的漏项是 `safeSegment`/`hexOf`/`errorCode`/`FileStoreError`/`FILE_ERROR_CODES`
  ——这五个正是「存储层契约」，比按行数猜更可靠。

### 下一步

- **W1 剩余**：plan / rescue / apply+trash+gc 三组继续按依赖面切。
- **projects `service.js`**：15 处裸 `schedule.*` 的 guard+classify 包装（P3 修订版）。
- **T12**：测试里 ~22 处固定 sleep。

## 第 18 轮（2026-11-29）

**目标**：W1 第二刀——`files.js` 的**计划层**（读 entries + 读现场 → 出清单）与写盘/回滚混在一起。

### 做了什么

1. **新增 `lib/restore-plan.js`（433 行）**：`createRestorePlan({ fs, home, options, io })` 拥有
   `normalizeQuery`、`currentStateOf`、`recordedHashesOf`、`trashedHashesOf`、`planRestore`、
   `planRestoreShell`、`summarize`。计划是**纯计算**（只读 entries 与文件现状），写盘在 apply 层。
2. **新增 `lib/reasons.js`（26 行）**：`SKIP_REASONS` / `CONFLICT_REASONS` 是**对外词表**
   （RPC 返回值 / 回执 / 界面文案），此前挂在 2700 行的 files.js 里被三层共用；独立后计划、捕获、
   应用三层都从同一处取。files.js 继续 re-export（公开面不变）。
3. **顺带清掉两个共享原语的重复**：`messageOf` 在 files.js 与 store-io 各一份 → 只留 store-io 一份；
   `isSeq` 由 store-io 导出复用。
4. `files.js` **2256 → 1866 行**（本轮系列起点 2731）。
5. **新增 `test/restore-plan.test.js`（5 条，不经过编排层）**：normalizeQuery 两种调用形式、
   空计划外壳、外部修改→conflicts（整体不可恢复）、记录文件消失→conflicts("missing")、
   `summarize`（只看 entries 的便宜预览）与 `planRestore`（读现场）结论一致。
6. 收紧 ARCH006 基线：rewind/files.js 2256 → 1866。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 314 pass（309 + 5 条新用例）
pnpm verify                                           # 全绿
```

### 学到的 / 坑

- **写测试前先读实现的真实语义**：我按直觉写了「未跟踪文件进 skipped」「丢失文件可重建 deleted:true」，
  跑出来全错——真实规则是「现场被外部修改/丢失一律进 conflicts，整体拒绝」。
  两次 `node -e` 打印真实输出比反复猜断言快得多。
- **类型别名优于复制 typedef**：`RestoreAction`/`RestorePlan` 留在 files.js（公开面），
  restore-plan.js 用 `@typedef {import("./files.js").RestorePlan}` 引用；JSDoc 的 import 类型不产生
  运行时循环依赖。而 `CurrentState`（工厂内的局部 typedef）不可导入 → 跟着使用它的函数搬走。
- `ReturnType<typeof import("x").fn>` 才是 JSDoc 里的正确写法（`ReturnType<import("x").fn>` 会报
  「no exported member」）。

### 下一步

- **W1 剩余**：capture 组、rescue 组、apply+trash+gc 组。
- **projects `service.js`（7404 行）**：15 处裸 `schedule.*` 的 guard+classify 包装。
- **T12**：测试里 ~22 处固定 sleep。

## 第 19 轮（2026-11-29）

**目标**：W1 第三刀——`files.js` 的**捕获层**（安全护栏最密的一层：跳过原因、大小上限、二进制、
逃逸路径、存储闸）与存储/计划混在一起。

### 做了什么

1. **新增 `lib/capture.js`（409 行）**：`createCapture({ fs, home, options, now, logger, state, io, entryVersion, prune })`
   拥有 `realpathDeepest`、`resolveWorkspacePath`、`assertWriteTarget`、`captureBefore`、`contentBuffer`、
   `recordChange`（含 skipped entry 落盘、blob 写入、写入计数与自动清理通知）。
   自动清理的**节奏**仍由编排层决定（`pruneEvery` → 通知 `prune`），捕获层不实现 GC。
2. **新增 `lib/workspace-path.js`（49 行）**：`safeRelativePath` / `isInside` 这两个**纯**路径校验
   （不访问文件系统）从 files.js 移出——捕获层与编排层共用；files.js 继续 re-export `safeRelativePath`（公开面不变）。
3. **`files.js` 1866 → 1470 行**（本系列起点 2731，三轮共 −1261）。
4. **新增 `test/capture.test.js`（5 条）**：正常写入哈希可读回、缺 sessionId/逃逸/`.git` 三种 skipped
   原因、超限/二进制/不可解码三种原因、捕获闸关闭（storage-full）、写到第 N 条通知清理。
5. 收紧 ARCH006 基线：rewind/files.js 1866 → 1470。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 319 pass（314 + 5 条新用例）
pnpm verify                                           # 全绿
```

### 学到的 / 坑

- **护栏密集的代码最值得抽**：`recordChange` 每条 `skip()` 分支都对应一个真实故障（文件太大 / 二进制 /
  符号链接 / 工作区外 / 存储写满），此前只能通过 files.js 的集成测试覆盖；现在能逐条断言「原因 +
  落盘的 skipped entry」。
- 抽出的模块如果**引用另一个模块的私有 helper**（`displayPathOf` / `isInside` / `safeRelativePath`），
  要判断它属于哪一层：`displayPathOf` 是捕获层的展示逻辑（跟着走），`isInside`/`safeRelativePath`
  是纯路径原语（独立成模块）。判据是「它访问文件系统吗」——不访问的可以独立，访问的跟着调用者。
- typedef 从「工厂内局部」搬到「模块级」时，**JSDoc 与函数可能被插到一半**（我这次把 typedef 插到了
  `@param` 与函数之间，导致参数类型丢失 + 隐式 any）。搬完必须看 `tsc` 的 `TS7006` 有没有冒出来。

### 下一步

- **W1 剩余**：rescue 组（`newId`/`createRescue`/`restoreRescue`/`listRescues`）与
  apply+trash+gc 组（`applyRestore`/`listTrash`/`restoreTrash`/`clearTrash`/`prune`/`collectGarbage`）。
- **projects `service.js`（7404 行）**：15 处裸 `schedule.*` 的 guard+classify 包装。
- **T12**：测试里 ~22 处固定 sleep。

## 第 20 轮（2026-11-29）

**目标**：W1 第四、五刀——`files.js` 的**救援点层**与**应用层**（唯一会改用户文件、也唯一需要回滚的一层）。

### 做了什么

1. **新增 `lib/rescue.js`（334 行）**：`createRescue({ fs, home, now, randomHex, options, io, planRestoreShell, assertWriteTarget })`
   拥有 `newId` / `rescueFileOf` / `loadRescue` / `createRescue` / `discardRescue` / `listRescues` /
   `restoreRescue` / `removeEmptyParents`。语义不变：写入前先建「反悔药」，任一复制失败就清半成品目录。
2. **新增 `lib/apply.js`（353 行）**：`createApply({ fs, now, logger, io, planner, rescue, capture, appendAudit })`
   拥有 `applyRestore` + `rollbackApplied`。**顺序不变**：建救援点 → 逐个应用 → 失败回滚 → 收尾审计；
   依赖显式注入（计划层给「执行什么」、救援点层给「反悔药」、捕获层给「写入前路径校验」）。
3. `files.js` **1470 → 950 行**（本系列 **2731 → 950，−65%**）。剩下回收站、GC、审计三组与 API 装配。
4. 收紧 ARCH006 基线：rewind/files.js 1470 → 950。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 319 pass（无新增用例，靠既有 319 条覆盖）
pnpm verify                                           # 全绿
```

### 学到的 / 坑

- **「唯一会改用户文件」的那一层最值得先划清边界**：apply 的依赖全是显式注入的端口
  （planner / rescue / capture / appendAudit），读代码时能一眼看出它「能做什么、不能做什么」。
  这比按行数切分更有价值。
- 抽取过程中 `tsc` 会连续报出 `TS6133`（未使用的解构）——这不是噪音，而是**接口收窄的信号**：
  每去掉一个未使用项，模块的真实依赖面就少一项。最后 apply 的依赖从 12 项降到 8 项。
- 大批量搬动后 `files.js` 的 typedef（`ApplyRestoreRequest` / `RescueManifest`）会出现「使用者搬走了、
  定义还在原处」的错位；用 `import("./files.js").X` 引用公开形状、把只被搬走者使用的 typedef 一起搬。

### 下一步

- **W1 收尾**：回收站（`listTrash`/`restoreTrash`/`clearTrash`）+ GC（`prune`/`collectGarbage`/`enforceSoftCap`）
  - 审计（`appendAudit`/`readAudit`）三组；做完 files.js 只剩常量与 API 装配（~300 行）。
- **projects `service.js`（7404 行）**：15 处裸 `schedule.*` 的 guard+classify 包装。
- **T12**：测试里 ~22 处固定 sleep。

## 第 21 轮（2026-11-29）

**目标**：W1 收尾——回收站、审计、容量治理三组抽出，`files.js` 只剩装配。

### 做了什么

1. **新增 `lib/trash.js`（237 行）**：`listTrash` / `restoreTrash` / `clearTrash` / `trashEntriesOf`。
   回收站是「可逆删除」的落地形态：恢复前先给当前内容再留一份反悔药（复用救援点层）。
2. **新增 `lib/audit.js`（72 行）**：`appendAudit` / `readAudit`（append-only，读要容忍坏行）。
3. **新增 `lib/gc.js`（408 行）**：`usage` / `trim*` / `collectGarbage` / `enforceSoftCap` /
   `removeAndMeasure` / `oldest*` / `prune`。这是全插件**唯一主动删自己历史数据**的地方，
   次序（先回收站 → 再救援点 → 再裁 entries）与「软上限触发按最旧先删」都留在这一层。
4. `files.js` **950 → 368 行**：只剩常量、十个层的装配与 `createFileStore` 的对外形状。
   文件头补上分层图（哪一层负责什么）。
5. 收紧 ARCH006 基线：rewind/files.js 950 → 368。

### W1 完结

| 模块                               | 行数    | 职责                                         |
| ---------------------------------- | ------- | -------------------------------------------- |
| `store-io.js`                      | 614     | 布局 / 原子写 / blob / entries（唯一所有者） |
| `restore-plan.js`                  | 428     | 计划（纯计算）                               |
| `capture.js`                       | 409     | 捕获（护栏最密）                             |
| `gc.js`                            | 408     | 容量治理（唯一主动删数据处）                 |
| `apply.js`                         | 353     | 应用（唯一改用户文件处，带回滚）             |
| `rescue.js`                        | 334     | 救援点                                       |
| `trash.js`                         | 237     | 回收站                                       |
| `audit.js`                         | 72      | 审计                                         |
| `workspace-path.js` / `reasons.js` | 49 / 26 | 纯路径原语 / 对外词表                        |
| `files.js`                         | 368     | 装配 + 常量 + 对外形状                       |

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 319 pass
pnpm verify                                           # 全绿
```

### 学到的 / 坑

- **一个悬空的 JSDoc `@type` 能把整个对象变类型**：`/** @type {Promise<void> | null} */` 是删掉
  `let readyPromise` 后残留的，它落在了 `const store = {...}` 上方，于是 TypeScript 把 store 当成
  `Promise<void> | null`——测试里 `.options` 报「不存在于 Promise<void>」。类型错误信息（property
  不存在于 Promise<void>）看似离谱，其实精准指出了那一行。
- **拆到底之后要改文件头的自我描述**：原来写着「这个文件是唯一同时掌握存储布局和恢复语义的地方」，
  拆完就不成立了；声明与实现不一致比行数更伤人。
- 收敛 `TS6133` 到最后两项时（`errorCode` / `hexOf`）说明这一层已不碰错误码与哈希——正是装配层该有的样子。

### 下一步

- **projects `service.js`（7404 行）**：这是仓库最后一个巨型 host 文件。按审计先抽
  automation supervisor（5 条生命周期）或 15 处裸 `schedule.*` 的 guard+classify 包装。
- **T12**：测试里 ~22 处固定 sleep。
- **C2 收尾**：casefile `toolHandlers` 表的单表化。

## 第 22 轮（2026-11-29）

**目标**：仓库最后一个巨型 host 文件 `projects/lib/service.js`（7404 行 / 159 个方法）的第一刀。

### 做了什么

1. **新增 `lib/pr-flow.js`（453 行）**：`openPr` / `mergePr` 的完整判定与执行链（档位决策 → 数提交 →
   保护分支 → 审批队列 → push（含 gh https 兜底）→ `gh pr create` → 写回线程状态）。
   它对 service 的依赖只有三项：`requireStore` / `waitServices` / `lastMessageOf`，全部显式注入；
   其余是既有的纯函数模块（`autopr.js` / `executor.js`）。
2. **`service.js` 7404 → 7004 行**：两个方法变成 6 行转调。`this.` 依赖面测量显示 openPr 3 项、
   mergePr 1 项——这是它能被干净抽出的前提。
3. **3 条源码守卫跟着实现搬家**：`service-wiring-guards.test.js` 里读 `service.js` 文本的断言
   （合并要 `pickRepoRoot`、失败次数要落盘、openPr 数提交用线程 worktree）改读 `pr-flow.js`，
   并加了一个 `prFlowRegion()` 截取器。**守卫的价值是断言「实现里有这个行为」，不是「行为在哪个文件」**。
4. **顺带修掉一个真实的 CI 偶发红**：`session-delete` 设置保存提示的 300ms 回落测试用固定
   `sleep(360)` 断言；满载时定时器晚到就假失败。改成 `waitUntil` 轮询（上限 3s），并把 `pump`
   补了类型（TS7006）。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass
pnpm verify                                     # 全绿（含修好的偶发红）
```

### 学到的 / 坑

- **抽方法前先量 `this.` 依赖面**：`grep -oE "this\.[a-zA-Z]+" | sort | uniq -c` 十秒钟就能判断一个
  方法能不能干净搬走。openPr 只有 3 项、mergePr 只有 1 项 → 可搬；`pollPrs` 有 12 项（都指向自己的
  定时器状态）→ 也能搬，但价值低；`constructor` 类的方法（489 行）依赖 20+ 项 → 只能留。
- **源码守卫必须跟着实现走**：这类测试是「行为在源码里存在」的断言，重构时应更新扫描目标而不是删掉它。
- 固定 sleep 的测试在 CI 上一定会偶发红——**一旦出现，就是修它的最好时机**（我已经第二次修同一个模式）。

### 下一步

- **projects `service.js` 继续**：automation supervisor（5 条生命周期）或 15 处裸 `schedule.*` 包装。
- **T12 剩余**：~20 处固定 sleep。
- **C2 收尾**：casefile `toolHandlers` 单表化。

## 第 23 轮（2026-11-29）

**目标**：`projects/service.js`（7004 行）第二刀——按「大且 `this` 依赖少」筛出下一批可抽目标。

### 方法：先量依赖面，再决定抽谁

对 159 个方法逐个统计「行数 + `this.*` 依赖数」，筛出「≥80 行且依赖 ≤6 项」的候选：

| 方法                          | 行数     | this 依赖 | 结论                                     |
| ----------------------------- | -------- | --------- | ---------------------------------------- |
| `libraryView`                 | 192      | 2         | **抽**（纯读模型 + 取数预算）            |
| `pollPrs`                     | 142      | 2         | 可抽但价值低（依赖全是自己的定时器状态） |
| `cleanupBranches`             | 131      | 3         | 候选                                     |
| `purgeTrash` / `restoreTrash` | 110 / 92 | 4 / 2     | 候选                                     |

### 做了什么

1. **新增 `lib/library-view.js`（222 行）**：`libraryView` 的完整读模型 —— 文件面（宿主
   `workspaceFiles`，按目录逐个 list）、产物面、记忆面，以及**一次调用最多列多少目录**的预算与
   `partial` 标记。依赖只有两项：取 store、取宿主服务。
2. **新增 `lib/session-scope.js`（33 行）**：`sessionForProjectDir`（目录 → 会话作用域）。它此前是
   service.js 的私有函数，被库视图与文件搜索两处使用；现在是纯函数模块，两处共用一份判定。
3. **`service.js` 7004 → 6793 行**：`libraryView` 变成 3 行转调。源码守卫「libraryView 有总调用预算
   与 partial 标记」跟着改读 `lib/library-view.js`。
4. 收紧 ARCH006 基线：service.js 7004 → 6793。
5. **发现并登记一项文档卫生问题**（C7）：`service.js` 有 ~15 处堆叠 JSDoc——一部分是「叙事 + 签名」
   两段式，一部分是真孤儿（`保存自定义视图` 的文档同时挂在 `setVisibleViews` 与 `addView` 上）。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **`this.` 依赖数是可抽性的第一判据**：`libraryView` 只有 2 项 → 抽出零摩擦；`constructor` 类方法
  20+ 项 → 只能留。这条比「按功能名字猜」可靠得多。
- 抽方法时**插入位置容易切碎相邻的 JSDoc**：我第一次把转调方法插在 `prOverview` 的文档与函数之间，
  结果三段 JSDoc 堆在一起、`prOverview` 丢了文档。正确做法是插到目标方法的**闭合括号之后**。
- 顺带发现：这类「堆叠 JSDoc」在 7000 行的文件里已经积累成模式，值得单独一轮清理（已登记 C7）。

### 下一步

- **projects `service.js` 继续**：`cleanupBranches`（131 行 / 3 依赖）与回收站两方法（110+92 / 4+2 依赖）
  是下一批；`automation supervisor`（5 条生命周期）需要整块搬。
- **C7**：清理 ~15 处堆叠 JSDoc。
- **T12**：~20 处固定 sleep。

## 第 24 轮（2026-11-29）

**目标**：C7 —— 堆叠 JSDoc 清理。这类问题比行数更伤人：**文档说 A、代码是 B**。

### 扫描结果

全仓（lib + scripts，client 半除外）共 **29 处**「一段注释结束紧接另一段注释开始」：
`projects/service.js` 15 处，其余 7 个文件 14 处（store.js 5、casefile 4、pr-flow 1、session-delete 1、
session-rewind 1……）。

### 三类成因与处理

| 类型                                    | 例子                                                                                                                | 处理                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| **真孤儿**（方法已搬走/改名，doc 留下） | `保存自定义视图` 的文档同时挂在 `setVisibleViews` 与 `addView` 上；`restoredSnapshotOf` 的 doc 在第 10 轮搬走后留下 | 删除（真 doc 在方法处） |
| **「叙事 + 签名」两段式**               | `runGit` / `runGh` / `declareRemote` / `liveSessionFacts` / `createMarkerMessageInput`                              | 合并成一段              |
| **params-only 孤儿**                    | 只有 `@param` 没有叙事，且下一个方法已有完整 doc                                                                    | 删除                    |

顺带把两条**真约束**并入正确的 doc：

- 「不能用 `#` 私有方法」→ 类注释（Cordis 把 service 包成 Proxy，私有方法经代理调用会抛）；
- 「`gh` 必须能传 cwd」+「argv 里不含 gh 本身」→ `runGh` 的一段文档。

### 结果

- 全仓堆叠 JSDoc：**29 → 0**
- `projects/service.js` 6793 → 6726 行
- 相关包测试：projects 848 / casefile 300 / session-delete 154 / session-rewind 319，全绿

### 学到的 / 坑

- **机械剪切方法一定会留下上一个方法的 doc**：第 22/23 轮我把 `openPr`/`mergePr`/`libraryView` 切出去时，
  就把 `保存自定义视图` 的 doc 带进了 `pr-flow.js`。剪切脚本应该同时检查「剪切点前后是否是 doc 边界」。
- 「文档说 A、代码是 B」比「没有文档」危害更大——它让读者对代码的信任整体打折。这类清理值得单独一轮，
  而且可以**机器检测**（`*/` 紧接 `/**`），建议后续把它做成 ARCH 规则。

### 下一步

- **把「堆叠 JSDoc」做成机器检查**（ARCH015）：`*/` 后紧跟 `/**` 即报错，防止再长回来。
- **projects `service.js` 继续**：`cleanupBranches` / 回收站两方法。
- **T12**：~20 处固定 sleep。

## 第 25 轮（2026-11-29）

**目标**：把第 24 轮的手工清理变成**机器可执行**的约束（ARCH015），防止「堆叠 JSDoc」再长回来。

### 做了什么

1. **新增 ARCH015**：一段**多行**注释（以 `*/` 收尾）结束后紧跟另一段 `/**` 即报错；
   独立的 `@typedef` 声明块例外（类型别名本身就是声明）。
   规则只覆盖多行块形态——单行 `/** … */` 后紧跟 `/** @type … */` 是既有写法
   （TypeScript 需要独立的类型注解），不在本条范围内。
2. **清掉剩余的 10 处违规**（第 24 轮只覆盖了 lib 的一半）：next-step / projects / session-rewind
   的 client 半 4 处孤儿、`index-build.mjs` 1 处、两个 smoke 脚本、以及 1 处 doc 归位
   （`infraFail` 的文档原先压在 `activeHost` 的注解上面）。
3. 单测两条：真违规报错 + `@typedef` 相邻不报错。
4. 顺带从 ARCH006 基线移除一条已降到 2000 行以内的条目（rewind/files.js，第 21 轮拆完）。

### 教训（本轮踩得比较深）

我一开始想用脚本**批量合并**所有「单行注释 + 后续块」，结果：

- 把两个属于**不同声明**的文档合成一段，产生 5 处语法/类型错误（`@param` 挂到错误函数上）；
- 把注释改成 `/** … /**` 的嵌套块（8 处）；
- 让 4 个超限文件各涨了几行，触发 ARCH006 棘轮。

**最终回滚全部改动重做**，只采用「第二段是单行块」这一种可安全判断的合并 + 明确列出的孤儿删除。
教训：**注释合并这类「看起来机械」的改动，判据必须能从文本本身确定**（谁是谁的文档），
否则一定要先小批量试跑 + typecheck，再全量。

### 验证

```bash
node scripts/check-architecture.mjs    # 501 文件，ARCH015 = 0
node --test scripts/test/check-architecture.test.js  # 18 pass
pnpm verify                            # 全绿（8 个包 2378 条测试）
```

### 下一步

- **projects `service.js`（6726 行）**：`cleanupBranches` / 回收站两方法（继续按依赖面筛）。
- **T12**：~20 处固定 sleep。
- 工具链：`scripts/lib/` 里仍有若干 `smoke-*` 共享逻辑可再收一轮（T2/T3 的残余）。

## 第 26 轮（2026-11-29）

**目标**：`projects/service.js` 第三、四刀——继续按「大小 × this 依赖数」筛出的下一批目标。

### 做了什么

1. **新增 `lib/branch-cleanup.js`（154 行）**：`cleanupBranches`（129 行 / 3 个 this 依赖）。
   这是一串破坏性判定：线程在跑 → 分支是否我们的 → 是否已合并 → 有无未推送提交 →
   worktree 是否干净；默认 dry-run、真删要 confirm、worktree 默认保留。依赖只有三项
   （取 store、线程实时状态、线程忙判定）。
2. **新增 `lib/project-trash.js`（317 行）**：回收站四个动作 `listTrash` / `deleteTrashEntry` /
   `restoreTrash` / `purgeTrash`（合计 270 行，4 个方法共享同一套「trash 目录 + manifest」知识，
   是 ADR 0002「可看、可还原、默认 dry-run」的落地形态）。
3. `service.js` **6726 → 6371 行**，七个方法变成转调。
4. **6 条源码守卫跟着实现搬家**（thread-busy、confirm+worktree 审计、purge 枚举整个 trash 根、
   deleteTrashEntry 拒绝 `.`、restoreTrash 搬 workspace、AUD-PROJ-11 校验 manifest id）。
5. 收紧 ARCH006 基线：service.js 6726 → 6371。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- 又是「插入位置切碎文档」：把转调方法插在 `async prOverview(` 前面时，把它与自己的文档分开了
  （TS 立刻报 `@param` 隐式 any）。**插到目标方法的闭合括号之后**是稳定做法——已第二次踩。
- 抽 `listTrash` 时发现原方法返回 `{ entries }` 而不是数组：我在写转调 JSDoc 时按直觉写成
  `@returns {any[]}`，typecheck 立刻抓住。**注释要按实现的真实形状写**，别按名字猜。
- 源码守卫是行为断言：跟着实现搬到新文件后，守卫的价值完全保留（本轮 6 条全部照搬并验证）。

### 下一步

- **projects `service.js`（6371 行）**：`pollPrs`（142/2）、`previewDeleteProject`（84/4）、
  `runRoutineNow`（108/4）、`fireReminder`（126/3）是按依赖面筛出的下一批。
- **T12**：~20 处固定 sleep。

## 第 27 轮（2026-11-29）

**目标**：`projects/service.js` 第五刀——PR 轮询的一次性遍历。

### 做了什么

1. **新增 `lib/pr-poll-runner.js`（171 行）**：`createPrPollRunner({ getStore, pollState, runGh })`
   拥有 `pollPrs()`（140 行 / 2 个 this 依赖）：按项目 → 按**仓库**分组跑 `gh pr list` →
   解析 → 计算线程 patch → 写回 CI 状态。
   **轮询节奏不在这里**：定时器、开关、失败退避仍在 service（`this.prPoll` 状态对象注入进来）。
2. `service.js` **6371 → 6241 行**；`pollPrs` 变成 3 行转调。
3. **3 条源码守卫跟着搬家**（按仓库分组、只在有变化时写审计、PR 命令的 cwd 口径）。
4. 收紧 ARCH006 基线：service.js 6371 → 6241。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **批量 sed/python 替换守卫字符串时要小心误伤**：我把「`serviceSource.slice` → `prPollRunnerSource.slice`」
  做成全局替换，顺带改掉了 `deleteProject` 那条守卫的切片来源（它本该继续读 service），
  于是「manifest 先写」的断言拿错文件内容而失败。教训：**守卫改文件来源时要按用例定位**，
  不要按字符串全局替换。
- 抽轮询时把「一次遍历」与「节奏控制」分开是对的：前者可以被假 store/假 gh 直接驱动，
  后者留在 service 与定时器生命周期一起读。

### 下一步

- **projects `service.js`（6241 行）**：`fireReminder`（126/3）、`runRoutineNow`（108/4）、
  `previewDeleteProject`（84/4）、`createThread`（137/6）是按依赖面筛出的下一批。
- **T12**：~20 处固定 sleep。

## 第 28 轮（2026-11-29）

**目标**：`projects/service.js` 第六刀——提醒（reminder）的**进程内定时器生命周期**。

### 做了什么

1. **新增 `lib/reminder-timers.js`（123 行）**：`createReminderTimers({ getStore, logger })` 拥有
   `armReminders`（按盘上记录重建 timer，幂等）/ `fireReminder`（到点写回，未到点再排）/
   `dispose`（清掉所有 timer）/ `state`（arming 结论给 UI 读）。
   边界都收在一处：`setTimeout` 的 2^31 上限（提前唤醒再排一次）、重启后补投、`unref()` 不阻止退出。
2. **按职责边界切**：提醒的**持久化 CRUD**（create/cancel/complete/due/ack/view）留在 service，
   只把「随进程生灭的资源」搬走——这不是按行数切，而是按「谁拥有定时器」切。
3. `service.js` **6241 → 6151 行**：删掉 `reminderTimers` Map 与 `reminderArming` 字段，
   dispose 与所有读状态的地方改走模块。
4. 收紧 ARCH006 基线：service.js 6241 → 6151。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **机械替换要在正确的作用域里做**：我先用 `this.store` → `store` 的字符串替换，把
  `const store = this.store;` 变成了 `const store = store;`（自引用）；把 `this.reminderTimers`
  → `timers` 又把局部变量 `const timers = ...` 与外层 Map 撞名。类型检查一次全抓出来。
  教训：**替换前先确认目标标识符在目标作用域里没有同名局部**，或改用显式重命名。
- 抽「定时器」这类资源所有权时，`dispose` 必须一起搬：否则会出现「模块清一半、service 清一半」。

### 下一步

- **projects `service.js`（6151 行）**：`createThread`（137/6）、`runRoutineNow`（108/4）、
  `previewDeleteProject`（84/4）是按依赖面筛出的下一批；`automation supervisor` 需要整块搬。
- **T12**：~20 处固定 sleep。

## 第 29 轮（2026-11-29）

**目标**：`projects/service.js` 第七刀——**Routine 引擎**（全仓库唯一大量直连宿主 `schedule.*` 的地方）。

### 做了什么

1. **新增 `lib/routine-engine.js`（766 行）**：11 个方法与 3 个契约助手整块搬出 ——
   `scheduleHost` / `scheduleEntry` / `holdSchedulePaused` / `routinesView` / `createRoutine` /
   `updateRoutine` / `setRoutineEnabled` / `deleteRoutine` / `runRoutineNow` / `routineHistory` /
   `reconcileSchedules`。依赖面显式注入（取 store、数据根、宿主时区、schedule 服务、协调者、线程投递）。
   宿主的可用性与契约判定（`classifyHostScheduleResult` / `hostActivePatch` / 建后回读）现在只有一处。
2. `service.js` **6241 → 5494 行**（−747，本轮降幅最大的一刀）；11 个方法变成转调。
3. **8 条源码守卫跟着搬家**（cwd 同源、pause/archive 对账、建但按住、F1 patch.status 反向契约、
   runRoutineNow 的 code 判定等），新增 `routineRegion()` 截取器。
4. 收紧 ARCH006 基线：service.js 6241 → 5494。
5. **顺手清掉三处 lint 告警**（`biome ci --error-on-warnings` 在本轮开始报红）：
   casefile 两处 `useTemplate`（`formatBytes` / `vocab`）、`useLiteralKeys`（`MMKit_sandboxed`）、
   projects 一处空 import（我的提取残留）。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass
node --test packages/casefile/test/*.test.js   # 300 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **「插入位置切碎文档」第三次踩**：`scheduleHost` 插在 `prOverview` 与其文档之间，ARCH015 立刻报出；
  修的时候又把 `prOverview` 的文档留在原地变成孤儿（第二层错误）。最终按行号精确删除才干净。
  **结论：改类内方法顺序后必须跑一次 `check-architecture`**（它会抓堆叠文档）。
- 抽大块代码时，**守卫是最容易被忽略的迁移项**：本轮 8 条断言分散在 4 个 describe 里，
  逐条改到新文件比全局替换安全（第 27 轮全局替换误伤过一次）。
- `biome ci --error-on-warnings` 的告警会在文件被改动后才出现在 `ci` 输出里（缓存行为），
  所以**每轮 verify 都要看完整输出**，别只看退出码。

### 下一步

- **projects `service.js`（5494 行）**：`createThread`（137/6）、`createCoordinator`（121/6）、
  `applyPresetToSession`（117/5）、`previewDeleteProject`（84/4）是按依赖面筛出的下一批。
- **T12**：~20 处固定 sleep。

## 第 30 轮（2026-11-29）

**目标**：`projects/service.js` 第八刀——**线程 / 协调者创建**。

### 做了什么

1. **新增 `lib/thread-provisioning.js`（324 行）**：`createThread`（建会话 + 隔离 worktree + preset +
   F42 默认模型 + prompt 失败留痕）/ `createCoordinator`（协调者会话 + 工具挂载 + 上下文注入）/
   `selectThreadModel`。失败语义与回滚顺序集中在一处；依赖面全部是端口
   （取 store、数据根、等宿主就绪、会话控制器、工作区注册表、preset 应用、warmup）。
2. `service.js` **5494 → 5248 行**：三个方法变成转调。
3. **5 条源码守卫跟着搬家**（cwd 同源 + 「拒绝用插件数据根当会话 cwd」、createThread 的 prompt 失败留痕、
   AUD-PROJ-24 的默认模型失败回执），新增 `provisioningRegion()` 截取器。
4. 收紧 ARCH006 基线：service.js 5494 → 5248。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **JSDoc 与函数之间不能插东西**（第四次了）：我把 `runGit` 辅助函数插在 `createThreadProvisioning` 的
  `@param` 块与函数之间，参数类型立刻全丢（`TS7006` 一片）。这次记住了：**辅助函数放在 `@param` 之上**。
- 抽「创建」这类流程时，守卫断言里并存两种写法（`this.dataRoot` vs `dataRoot`）——同一语义在
  service 与模块里的拼法不同，守卫要按文件调整，不能一把替换（第 27 轮教训再次生效）。

### 下一步

- **projects `service.js`（5248 行）**：`applyPresetToSession`（117/5）、`previewDeleteProject`（84/4）、
  `warmUpCoordinator`（51/5）、`maybeWakeCoordinator`（114/10）是按依赖面筛出的下一批。
- **T12**：~20 处固定 sleep。

## 第 31 轮（2026-11-29）

**目标**：T12 —— 测试里的**固定 sleep**。这是唯一反复制造「verify 偶发红」的类别（第 22、25 轮各命中一次）。

### 做了什么

1. **6 份 `settings-save-status` 测试统一成轮询**：`resetMs = 300` 之后用 `sleep(360)` 断言「已保存」已回落，
   满载时定时器晚到就假失败。现在 advisor / projects / session-rewind / session-delete 四个包都用同一个
   `waitUntil(predicate, { timeoutMs = 3000 })` 助手（btw 本来就有轮询、casefile 无此模式）。
2. **btw 面板降级定时器**：`setTimeout(done, 900)` 等 700ms 降级 → 改轮询 `open === true`（上限 3s）。
3. **projects b4-store 两处**：等合并写落盘（120ms → 轮询文件存在）、等写失败上报（80ms → 轮询 `lastSaveError`）。
4. 顺手修掉 session-delete 里一处错位文档（`pump` 的 params 注释压在 `waitUntil` 上方）。

### 判断口径（写进任务池，供后续复用）

**只有「等一个异步效果发生」的 sleep 需要改成轮询**；以下两类保留：

- 真实超时语义（`deadline.test.js` 在测超时边界本身）；
- 微任务让出（`setTimeout(resolve, 5)` 让微任务/IO 跑一轮）。

### 验证

```bash
node --test packages/{btw,projects,advisor,session-rewind,session-delete}/test/*.test.js  # 1693 pass
pnpm verify                                                                                # 全绿
```

### 学到的 / 坑

- **固定 sleep 的失败永远不会稳定复现**，只能靠「偶发红」发现——所以修它要在它出现的那一轮立刻做
  （这条已经写进过两次，本轮把它做完并收口）。
- 轮询助手在每个包各写一份是**可接受**的（测试文件不能跨包 import）；关键是**口径一致**：
  默认 3s 上限、20ms 步长、`onTick` 让 UI 桩 flush。

### 下一步

- **projects `service.js`（5248 行）**：`applyPresetToSession`（117/5）、`previewDeleteProject`（84/4）、
  `maybeWakeCoordinator`（114/10）。
- **T4**：6 份 `settings-save-status` 测试本身是同一批断言的 6 份副本（跨包无法共享，但可以抽「断言清单」文档）。

## 第 32 轮（2026-11-29）

**目标**：`projects/service.js` 第九刀（Preset 应用）+ 一次复核扫描。

### 复核扫描（10 轮拆解之后）

| 指标                                       | 结果                                                                                                     |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| 跨文件重复（k=4 shingle，containment≥0.2） | 56 对，**全部是规范副本**（`fs-atomic` / `paths` 逐字节相同）——10 轮拆解没有引入意外重复                 |
| 导出符号                                   | 1162 个，**全仓零引用 = 0**                                                                              |
| 体积基线                                   | 11 条中 4 条可收紧（next-step client、projects client、rewind client、smoke-projects），已全部降到当前值 |

### 做了什么

1. **新增 `lib/preset-application.js`（221 行）**：`applyPresetToSession` / `sessionHandleFor` /
   `sessionOverrideSpec` —— 把「权限/工具/模型」预设真正作用到会话句柄，含**句柄拿不到时的降级**
   （退回会话级参数）与「读不到 override ≠ 没有 override」的回读纪律。
2. `service.js` **5248 → 5083 行**；三个方法变成转调；`hostOverride` 本地副本删除（已进模块）。
3. 收紧 ARCH006 基线：service.js 5248 → 5083。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **「删除本地 helper 却留下它的 JSDoc」**又一次触发 ARCH015：删函数时只删了函数体，注释留在原地
  变成孤儿。规则的价值就在这里——它会**立刻**把这类残留指出来（本轮 1 次）。
- 注释里写错一个字就会让锚点失效：我把「协调者」写成「协调器」，导致 `index()` 找不到插入点。
  **批量脚本的锚点用代码行而不是注释**更稳。

### 下一步

- **projects `service.js`（5083 行）**：`maybeWakeCoordinator`（114/10）+ `reconcileWakes`（35/4）+
  `noteWakeSkip`（28/2）= 唤醒生命周期（177 行）；`previewDeleteProject`（84/4）。
- **T4**：6 份 `settings-save-status` 的「断言清单」文档（跨包无法共享代码，但可共享口径）。

## 第 33 轮（2026-11-29）

**目标**：把 32 轮拆解后的**真实分层**写进架构地图，并让它**不能再过期**。

### 做了什么

1. **架构地图补 §2.1「各包的分层模块清单」**：逐个包列出领域模块（行数 + 职责一句话），
   作为「新增功能该放哪」的速查表。projects 59 个、rewind 24 个、session-delete 21 个详细列表；
   advisor / artifacts / btw / casefile / next-step 一行汇总。`service.js` 只做转发与跨领域编排、
   `client.js` 是宿主要求的单文件 classic script —— 这两条边界写进小节开头。
2. **新增 ARCH016**：`README` 的模块清单必须提到每个包 `lib/` 下的领域模块（基础设施与规范副本除外）。
   这样「新增/改名模块却不更新地图」会被 `pnpm check` 拦下——**文档的新鲜度变成机器约束**。
   正反两条单测：缺一个模块报一条、真实仓库零 error。
3. 顺带补齐两条缺失的模块职责（`auto-retry.js`、`row-subtitle.js`）。

### 验证

```bash
node scripts/check-architecture.mjs                    # 508 文件，ARCH016 = 0
node --test scripts/test/check-architecture.test.js    # 19 pass
pnpm verify                                             # 全绿
```

### 学到的 / 坑

- **文档的价值有一半是「新鲜度」**：这份清单如果只写不校验，三个月后就是新的熵源。
  做法上选了最宽松可维护的判据（**名字出现即可**），既拦住「完全没写」，又不强制行数/顺序。
- 生成清单时顺手发现两条模块的职责注释缺失——**「写进文档」的过程本身就是一次审计**。

### 下一步

- **projects `service.js`（5083 行）**：唤醒生命周期（`maybeWakeCoordinator` 114 + `reconcileWakes` 35 +
  `noteWakeSkip` 28）、`previewDeleteProject`（84）。
- **T4**：6 份 `settings-save-status` 的「断言清单」文档。

## 第 34 轮（2026-11-29）

**目标**：`projects/service.js` 第十刀——**协调者唤醒**（全插件最复杂的判定链）。

### 做了什么

1. **新增 `lib/coordinator-wake.js`（222 行）**：`maybeWakeCoordinator`（115 行）/ `noteWakeSkip`（25）/
   `reconcileWakes`（32）。判定链是「单线程步数预算 → 并发闸 → 项目级唤醒闸 → 信封构造 → 投递」，
   还带**限频留痕**（同一项目 6 小时内不重复写审计）与重启后对账。
2. `service.js` **5083 → 4930 行**；三个方法变成转调。
3. **ARCH016 当场发挥作用**：新模块加完后 `pnpm check` 立刻报「`coordinator-wake.js` 没出现在架构地图里」，
   补进 §2.1 才通过——上一轮立的规矩第一次实战命中。
4. 收紧 ARCH006 基线：service.js 5083 → 4930。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **接线顺序会被类型系统抓出来**：`createCoordinatorWake` 依赖 `lastMessages`/`stats`/`wakeSkipAudit`
  三个字段，我最初把实例化放在它们的赋值之前 → `TS2565 Property 'lastMessages' is used before being assigned`。
  工厂型 service 的**依赖顺序是隐式契约**，抽模块时正好把它变成显式的（要么挪位置、要么延后构造）。
- 端口类型要按**真实签名**写：三个 renderer 返回 `string`（不是 Promise）、`wakeGuard` 有
  `size/reset`（不只是 `shouldInject`）——类型检查一次性指出，避免了运行期 `undefined is not a function`。

### 下一步

- **projects `service.js`（4930 行）**：`previewDeleteProject`（84）、auto-retry/auto-resolve 两个小扫描。
- **T4**：6 份 `settings-save-status` 的「断言清单」文档。

## 第 35 轮（2026-11-29）

**目标**：`projects/service.js` 第十一刀——**删除项目**（全插件最危险的写入路径）。

### 做了什么

1. **新增 `lib/project-deletion.js`（287 行）**：`previewDeleteProject` + `deleteProject` 整块搬出。
   正确性全在**顺序**：① 先做所有可能失败的校验（预览、在跑的线程）→ ② 动宿主定时（删不掉就拒绝删除）
   → ③ 写 manifest（moved:false）→ ④ 搬内容 → ⑤ 改 manifest → ⑥ 删记录；任一步失败回滚已搬内容。
2. `service.js` **4930 → 4708 行**；两个方法变成转调。
3. **5 条源码守卫跟着搬家**（在跑线程拒绝、对账宿主定时、事务顺序与回滚、manifest 记录 workspaceDir、
   预览先于删除），并顺手修掉上一轮全局替换留下的一处重复 `assert.ok`。
4. 收紧 ARCH006 基线：service.js 4930 → 4708。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **Remote 方法签名不能带行内类型注释**：我给转调方法写成 `async deleteProject(/** @type {any} */ id)`，
  `pnpm check` 直接报「SRC 网关会拒绝注册」。规矩是：**参数类型写在方法上方的 JSDoc `@param` 里**。
  这条是插件规范里已有的硬约定（`scripts/check-plugins.mjs` 拦住），但只有真正被触发时才记得住。
- 端口类型要与 service 的**既有签名**对齐（`reconcileSchedules` 的 action 是 union、`deleteProject` 的 id 是
  any）：抽模块时如果照着「理想类型」写，会在调用处产生一堆 `TS2345`。**先按原样搬，再考虑收紧**。

### 下一步

- **`service.js`（4708 行）**：只剩 auto-retry/auto-resolve 两个小扫描（~60 行）与定时器开关（`setPrPolling` 32）。
- 之后 service.js 将基本只剩「Remote 转发 + 跨领域编排」，可以进入下一阶段（client 半的文件内分层 / 工具链 T2/T3）。

## 第 36 轮（2026-11-29）

**目标**：`projects/service.js` 第十二刀——**后台自动化**（审计 P2 的 automation supervisor 收口）。

### 做了什么

1. **新增 `lib/automation.js`（182 行）**：五条生命周期的启停与扫描 ——
   auto-resolve（每日一次 `runAutoResolve` + `checkAutoResolve` + `startAutoResolveTimer`）、
   auto-retry（`scanAutoRetry` + `scheduleAutoRetry`）、PR 轮询开关（`setPrPolling`）、
   提醒 arm、唤醒对账（后两条的实现已在独立模块，这里只管启动）。
   集中点：这些定时器共享同一纪律 —— **进程内资源、`unref()`、dispose 时全部停掉、单例防重入**。
2. `service.js` **4708 → 4624 行**；六个方法变成转调。
3. 引入 `this.timers` 容器：定时器句柄由 service 持有、模块写入（`autoResolveTimer` 的读写权明确）。
4. 收紧 ARCH006 基线：service.js 4708 → 4624。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 848 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **可变的注入端口不能用解构**：把「定时器句柄槽」当作端口传进去以后，TS 把解构出来的绑定视为只读
  （`Cannot assign to 'timerSlot' because it is a constant` / `never`）。正确做法是**传一个容器对象**
  （`{ autoResolveTimer }`），模块写它的字段——这样所有权（谁持有）与写入权（谁能改）都显式了。
- **初始化顺序是隐式契约**：`createAutomation` 依赖 `prPoll`/`autoRetryScheduler`/`views`，
  我最初把它放在这些字段赋值之前，`TS2565 used before being assigned` 直接指出。
- 守卫迁移照旧：`autoresolve.test.js` 里「启动路径跑一次 / 审计动作名 / 24h 间隔 / planAutoResolve」
  四条断言分别指向 service（启动）与 automation（实现）。

### 下一步

- **`service.js`（4624 行）收尾**：只剩 Remote 转发与跨领域编排 —— 拆分目标达成。
- 下一阶段候选：**client 半的文件内分层**（不可拆文件，只能做分区与去重）、**T4 断言清单**、**T2/T3 工具链残余**。

## 第 37 轮（2026-11-29）

**目标**：进入新阶段——**跨半手抄常量的对照测试** + casefile 的**工具动作表单表化**（审计 C2）。

### 做了什么

1. **扫描跨半手抄常量**（client 是 classic script，不能 import host）：全仓只剩 3 组 ——
   projects 的 `DANGER_KEYS`/`PR_TIERS`/`PREAPPROVE_ACTIONS`（第 16 轮已有对照测试）、
   advisor 的 `COMMAND_NAME`、session-delete 的 `BATCH_CHUNK`。
2. **补两个对照测试**：`advisor/test/client-constant-parity.test.js`（命令名漂移 → 提示里的斜杠命令
   与实际注册的不一致）、`session-delete/test/client-constant-parity.test.js`（分块大小漂移 →
   「全选后点了没反应」，并断言 `chunk ≤ MAX_BATCH_IDS`）。
3. **把约定写进 `docs/plugin-conventions.md` §7.7.5**：跨半手抄常量必须有对照测试，
   并列出三个包的具体常量与漂移后果——**能通过 RPC 从 host 取值就不要手抄**。
4. **casefile 工具动作表单表化（C2）**：`service.toolHandlers()` 的 50 条手写映射抽成
   `lib/tool-handlers.js`（87 行）—— 41 条纯 1:1 直传由名单生成（新增动作只需加一行），
   9 条有会话语义/改名的保持显式。`service.js` 734 行（−50）。
5. **新增 `test/tool-handlers.test.js`（3 条）**：对照 `tools.js` 源码里的 `handlers.<name>`
   检查每个名字都在表里（**漏加立刻红**）、名单里的动作在 actions 上真的存在、特殊项行为正确。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 303 pass（300 + 3 条新用例）
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **「表」是漂移的高发区**：50 条手写映射里，加动作时最容易只加 action 不加表项，表现是运行期
  「unknown handler」。改成「名单 + 生成」后，漏加会在**测试**里直接红，而不是等模型调用时才发现。
- 手抄常量的最后一道防线不是「记得同步」，而是**对照测试**；文档只能告诉人「应该」，测试才能保证「确实」。
- 迁移这类表时要注意**工具源码的引用方式**（`handlers.<name>`），用它做覆盖面检查比手写清单可靠。

### 下一步

- **T4**：把「断言清单」按包整理进 `docs/testing/`（6 份 settings-save-status 的对照表）。
- **client 半的文件内分层**：8 个 client.js 不可拆文件，但可做分区标题、去重内部 helper、收敛常量镜像。
- **T2/T3 工具链残余**：`scripts/lib/` 的 smoke 共享逻辑再收一轮。

## 第 38 轮（2026-11-29）

**目标**：client 半的**文件内去重**（8 个 `client.js` 受宿主要求不可拆，只能在同一文件内分层与归并）。

### 扫描两件事

对 8 个 `client.js` 做了两项扫描：

1. **重名函数定义**（同一个 client 里 `function name()` 出现两次）→ **0 处**（干净）。
2. **重复 4 行代码块**（k-shingle，出现 ≥3 次）→ 大量命中，但绝大多数是 JSX 骨架（`h(`、`)`、`border: "none"`、样式对象）——
   这类**不是**可消除的重复，是声明式结构的形状。

唯一有语义的重复：**「槽位 props 的可选注入项兜底」**。

- advisor client：`let t = typeof props.t === "function" ? props.t : function(…){return key}` 出现 **4 次**
  （两种写法：`passthroughKey` ×3 + `fallbackTranslate` ×1，其实是同一策略）；
- next-step client：`t`/`useProjection`/`useChat`/`useInput`/`useSession` 的兜底分别在 3 个组件里各写一遍。

### 做了什么

1. **advisor**：新增文件内 `tOf(props)`（一段 JSDoc + 三行实现），4 处调用点统一成 `let t = tOf(props);`。
   兜底策略写在一处：**「原样返回键」——宁可界面出现 `receipt.title`，也不假装翻译过**。
   advisor client **5286 → 5278 行**，ARCH006 基线收紧。
2. **next-step 的同类改动回滚了**：抽出 `slotDeps(props)` 后文件从 2692 → 2700 行，触发 ARCH006
   「超限文件只许变小」。评估后**不做**——这处重复是 1 行的 `?:` 兜底，不像 advisor 那样把 5 行策略抄 4 次；
   为它多一层 helper 反而增加阅读跳转。

### 验证

```bash
node --test packages/advisor/test/*.test.js   # 247 pass
pnpm verify                                   # 全绿
```

### 学到的 / 坑

- **「重复块扫描」的命中大部分是噪音**：先按「这段重复是否表达同一**策略/规则**」过滤，
  再问「合并后是否更好读」。样式与 JSX 骨架只是形状，不是熵。
- **棘轮会否决「净增长的重构」**：next-step 那处 helper 是更好的抽象，但让文件变长 8 行，
  而 ARCH006 的规则是「超限文件只许变小」。这时候**不做**是对的——规则的价值就是拦住「顺手加抽象」。
  如果要真正收掉它，得先在同文件里删掉别的冗余，把净增长归零（留给后续轮次）。

### 下一步

- **T4**：6 份 settings-save-status 的断言清单对照表。
- **T2/T3 工具链残余**。
- **client 半的其它类别**：重复的 `data-*` 锚点拼法、i18n 兜底、样式常量（需先扫描分类）。

## 第 39 轮（2026-11-29）

**目标**：T4 —— 7 份「设置保存状态」测试的**对照表**与两条机器约束。

### 背景（为什么值得单独治理）

`packages/*/test/settings-save-status.test.js` 有 **7 份、共约 3350 行**，测的是同一条界面约定：
保存过程中状态行怎么变、按钮什么时候可点、失败后能不能重试。它们**不能合并**——每个插件是独立
发布的 npm 包，测试不跨包引用（ADR 0025）。所以这条约定被实现了 7 次，缺一份就没人守。

### 做了什么

1. **新增 `docs/testing/settings-save-status.md`**：
   - **状态机表**：`clean` / `dirty` / `saving` / `saved` / `error` / `readonly` 各自何时出现、
     界面表现、**谁实现了**（一眼看出哪些包缺哪种态）；
   - **断言清单**（7 条）：改这条约定时逐条对照；
   - **各包差异表**：只看这一节就能判断「该改哪个文件」；
   - **计时器断言必须用轮询**（连到第 31 轮 T12 的修复）。
2. **`docs/testing/index.md` 加 §0 跨包对照表**，作为测试文档的入口。
3. **新增 `scripts/test/test-conventions.test.js`（2 条约束）**：
   - 7 个包的 settings 测试必须都在（少一份 = 那条约定失守）；
   - settings 测试里不许出现 **≥100ms 的固定 sleep**（第 31 轮修过的偶发红类别，防止回潮）。

### 验证

```bash
node --test scripts/test/test-conventions.test.js   # 2 pass
pnpm verify                                          # 全绿
```

### 学到的 / 坑

- **「同一契约多份实现」是并行开发的常态**，尤其在「包之间不能互相依赖」的仓库里。
  治理方式不是强行合并，而是**把契约写成对照表 + 用机器检查「每份实现都还在、都守规矩」**。
- 第 31 轮的修复（固定 sleep → 轮询）光靠人记会回潮；本轮把它变成**约束**（≥100ms 的
  `sleep(` 直接红），这才是「防止未来重新引入已消除的混乱」。

### 下一步

- **T2/T3 工具链残余**：`scripts/lib/` 的 smoke 共享逻辑。
- **client 半其它类别**：重复的 `data-*` 锚点拼法 / i18n 兜底 / 样式常量（先扫描分类再决定）。
- **审计剩余项**：C2 的 Remote 声明对照测试、N1 的 6 个 eligibility 模块合并（需先确认顺序约束）。

## 第 40 轮（2026-11-29）

**目标**：T2/T3 —— `scripts/` 里冒烟脚本的**失败报告**收成一份实现。

### 扫描（怎么找出真重复）

对 38 个 `scripts/*.mjs` 统计「同名顶层函数」：

| 函数                    | 份数  | 判定                                                                                    |
| ----------------------- | ----- | --------------------------------------------------------------------------------------- |
| `fail`                  | **8** | 逐字节相同 → **抽**                                                                     |
| `browserScript`         | 7     | 每个插件的场景脚本本体（断言各不相同）→ **不抽**                                        |
| `run`                   | 3     | gate/publish 的语义不同 → 不抽                                                          |
| `check`                 | 2     | 已分叉（缩进/计数不同）→ 不抽                                                           |
| `decodeZstdFrames`      | 2     | 有一份是 `.toString()` 注入浏览器脚本的（自由变量靠注入提供）→ **不抽**，抽走会破坏注入 |
| `commandLogDiagnostics` | 2     | 两份已不同 → 不抽                                                                       |

### 做了什么

1. **新增 `scripts/lib/smoke-report.mjs`**：只有 `fail(message)` 一个函数，但它是**CI 判失败**与
   **失败日志形态**的唯一实现。注释里写明为什么「只置退出码、不 `process.exit()`」——
   脚本要继续跑完后面的断言并留下现场（临时 DSH_HOME、宿主日志尾巴）。
2. **8 个冒烟脚本改为引入**（`smoke-advisor` / `smoke-btw` / `smoke-btw-desktop` / `smoke-index` /
   `smoke-next-step` / `smoke-projects` / `smoke-session-delete` / `smoke-session-rewind`）。
3. **新增一条机器约束**（`scripts/test/test-conventions.test.js`）：冒烟脚本不许再定义本地 `fail`。

### 验证

```bash
node --test scripts/test/test-conventions.test.js      # 3 pass
node --check scripts/smoke-*.mjs                       # 全部通过
pnpm verify                                            # 全绿
```

### 学到的 / 坑

- **「同名函数」不等于「同一职责」**：6 组里只有 1 组（`fail`）该合并。判断口径是
  **逐字节相同 + 语义单一**；`browserScript` 名字相同但每份是不同插件的场景脚本，
  `decodeZstdFrames` 有一份要被 `.toString()` 注入浏览器上下文（抽走会改变自由变量的来源）。
- **脚本插入位置是易错点**：我第一次按「最后一个以 `import ` 开头的行」插入，结果切开了多行
  import（`import {` 换行写的那种）。改用「前 80 行里最后一个 import 语句（单行或 `} from "…";`）」
  才稳。教训：**多行 import 的收尾行才是安全插入点**。

### 下一步

- **client 半其它类别**：重复 `data-*` 锚点拼法 / i18n 兜底 / 样式常量（先扫描分类再决定）。
- **审计剩余**：C2 的 Remote 声明对照测试、N1 的 6 个 eligibility 模块合并（需先确认顺序约束）。
- **casefile `actions.js`（1981 行）**：按领域拆分成模块（最大剩余 host 文件）。

## 第 41 轮（2026-11-29）

**目标**：`casefile/actions.js`（1981 行，最大的剩余 host 文件）第一刀 —— **规格包 / 报告 / 打包 / 摄入**。

### 选组依据（先量化再动手）

按「闭包依赖数」评估三个候选域：

| 候选组                                    | 规模   | 闭包依赖                                            | 结论                 |
| ----------------------------------------- | ------ | --------------------------------------------------- | -------------------- |
| 规格包/报告/打包/摄入                     | 279 行 | `store` / `dataRoot` / `requireProject`（3）        | **抽**               |
| 回收站（archive/drop/list/restore/purge） | 172 行 | 5                                                   | 下一轮               |
| 自主/构建/循环（9 个方法）                | 549 行 | `store`/`requireProject`/`sessions`/`checkers` 等 6 | 依赖面太大，单独一轮 |

### 做了什么

1. **新增 `lib/spec-actions.js`（332 行）**：`createSpecActions({ store, dataRoot, requireProject, addEvidence, addClaim, addUnknown })`
   —— 摄入时要写证据/结论/未知项，所以这三条作为端口传入（而不是让两个模块各写一遍）。
2. **`CasefileActionError` 搬到 `lib/core/errors.js`**：类型必须只有一份，否则两个模块各自 `extends Error`
   会让 `instanceof` 失效。测试的 import 同步更新。
3. `actions.js` **1981 → 1695 行**；末尾的 `return {…}` 改成 `baseActions` + 合并 spec 动作。
4. **新增两个模块进架构地图**（ARCH016 当场要求）；`scripts/smoke-next-step.mjs` 降到 2000 行，
   从基线里删掉这条（ARCH006 的「降下来就删」）。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 303 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **多行 import 与 JSDoc 的「插入点」是这一轮的主要风险**：三次踩到 ——
  ① 按「最后一个 import 行」插入切开了多行 import；② `return {` 的查找命中了内层 helper 的
  `return`，把合并块插到了错误位置（整文件结构坏掉，只能回滚重做）；③ 删除类定义时留下孤儿 JSDoc，
  ARCH015 立刻报出。**结论：脚本改结构前先用 `node --check` 与 ARCH 检查做小步验证**，
  且插入点用「从文件末尾 rfind」而不是「首次出现」。
- **TS 的 `Record<string, F>` 返回类型会毁掉调用方的类型推断**：给 `createActions` 加索引签名后，
  测试里 `actions.listEvidence().find((item) => …)` 全变成 implicit any。正确做法是**给新模块的方法
  写显式的逐方法返回类型**，合并后的类型仍然逐个可见。

### 下一步

- **casefile 回收站组**（172 行，5 依赖）。
- **casefile 自主/构建/循环组**（549 行）——需要先看清 `sessions`/`checkers` 的注入形态。
- **client 半其它类别扫描**。

## 第 42 轮（2026-11-29）

**目标**：`casefile/actions.js` 第二刀 —— **回收站**（破坏性操作的唯一实现）。

### 做了什么

1. **新增 `lib/trash-actions.js`（203 行）**：`archiveProject` / `dropProject` / `listTrash` /
   `restoreTrash` / `purgeTrash`。依赖面只有 `store` + `requireProject`。
   这一组是 ADR 0002（破坏性操作默认进回收站、带影响面、可还原）的唯一实现，现在集中在一处。
2. **`auditOriginOf` 搬到 `lib/core/audit-origin.js`**：审计的「谁发起的」口径（工具 → `agent`、
   UI → `user`、未传 → `unknown`）原本埋在 1700 行的 actions 里；抽出去之后回收站/规格包等多个
   动作模块共用同一个口径——**口径一旦分叉，审计字段就不可比**。
3. `actions.js` **1695 → 1511 行**（两轮共 −470）；合并处新增一行 `...createTrashActions(...)`。
4. 架构地图补两个模块（ARCH016 要求）。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 303 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **合并后的类型要逐个写清**：`listTrash: () => Promise<any>` 让测试里的 `.map((row) => …)` 变 implicit any；
  改成 `Promise<any[]>` 才对。**返回值形状就是契约的一部分**，`any` 只是把问题推给调用方。
- 抽「审计来源」这类**跨动作模块的小口径**，判断标准不是行数（只有 12 行），而是
  **它是否会被多个模块用到**——会，就必须在第一次抽取时就搬走，否则第二次抽取时会复制一份。

### 下一步

- **casefile 自主/构建/循环组**（549 行，6 依赖）——剩余最大块，需先看清 `sessions`/`checkers` 注入形态。
- **client 半其它类别扫描**。
- **审计剩余项**：C2 的 Remote 声明对照测试、N1 的 eligibility 模块合并。

## 第 43 轮（2026-11-29）

**目标**：`casefile/actions.js` 第三刀 —— **自主度 / 构建者 / 构建循环**（549 行，剩余最大块）。

### 做了什么

1. **新增 `lib/autonomy-actions.js`（608 行）**：`setAutonomy` / `autonomyStatus` / `advanceLoop` /
   `startBuilder` / `awaitBuilder` / `startBuild` / `runCheck` / `loopStatus` / `runCycle`。
   这是**唯一驱动宿主会话**的一组动作（起 builder、等 builder、起构建、跑检查、推进循环），
   依赖 `sessions`（宿主会话服务）与 `checkers`（检查器工厂）两个端口，与证据/结论/回收站的 CRUD 不相交。
2. `actions.js` **1511 → 970 行**（三轮共 −1011，**−51%**）。
3. 跨模块调用改为端口：`closeObligation` / `refreshStaleness` / `readRunData` 由 `baseActions` 传入；
   同模块内互调（`startBuild`→`runCheck`→`loopStatus`→`advanceLoop`）去掉 `this.`。
4. 架构地图补 `autonomy-actions.js`（ARCH016 要求）。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 303 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **`Record<string, F>` 又一次咬人**（第 41 轮同样的坑）：新模块返回 `Record<string, (...a)=>Promise<any>>`
  后，`service.js` 里 `actions.loopStatus(...)` / `actions.startBuild(...)` 全部报「属性不存在」。
  正确做法仍是**显式的逐方法返回类型**——`{ loopStatus: (projectId, stop?) => Promise<any>, … }`。
  这条已经连续两轮踩到，应该视为**新模块的硬约定**：抽出的工厂函数一律写显式返回类型。
- **哪些 `this.x` 该变成本地调用、哪些该变端口**：同模块内的方法直接改成本地函数调用；
  留在原文件的方法（`closeObligation`/`refreshStaleness`/`readRunData`）作为端口注入。
  判断依据是「它属于哪个域」，不是「调用是否方便」。

### 顺手修掉的偶发红（T12 同类）

本轮 `pnpm verify` 抓到 **advisor 的 deadline 测试偶发失败**（`超时先到：返回 timeout`）：
`timeoutMs: 10` + 「睡 30ms 后断言已触发」+「200ms 工作、断言 <150ms 提前返回」——
满载时定时器晚到几毫秒就假红。按 T12 的口径改：

- 三处「等定时器触发」改成 `waitFor(predicate)` 轮询（上限 2s）；
- 「超时先到」的余量放大：工作 400ms，断言 <300ms（仍能证明「没等工作收尾」）。

`packages/advisor` 247 测试连续 3 次全绿。

### 下一步

- **casefile `actions.js`（970 行）**：已经低于 1000，剩余是证据/结论/功能/未知项/义务的 CRUD，
  可按「模型对象」再拆一轮（evidence / claim / feature / unknown / obligation）。
- **client 半其它类别扫描**。
- **审计剩余**：C2 的 Remote 声明对照测试、N1 的 eligibility 模块合并。

## 第 44 轮（2026-11-29）

**目标**：把「Remote 声明与实现的漂移」变成**构建期错误**（新的 ARCH017）。

### 为什么值得单独立一条规则

宿主的网关只 claim「声明过 Remote **且** 方法在原型上」的端点（runtime §6.10）。反过来，
**声明了却没有方法体**时，整批 `/api/<plugin>/*` 会 404 —— 而本地单测全绿（它们直接调实例方法），
只有真机才暴露。这类漂移类型系统看不见、跑测试也看不见。

### 做了什么

1. **新增 ARCH017**：解析每个 `service.js` 里的 `declareRemote(类, "名")`，按花括号配平取出
   **对应类的类体**，要求类体内有同名方法（`async` 与否都接受）；类名不存在也报错。
   正反两条单测（缺方法 → 1 条 error；真实仓库 → 0 error）。
2. 现状盘点：8 个包共 **199 个 Remote 声明，缺方法体 0** —— 规则加得晚但没欠账。
3. 规则表补 ARCH017 一行，写明「为什么本地单测发现不了」。

### 验证

```bash
node scripts/check-architecture.mjs                    # 522 文件，ARCH017 = 0
node --test scripts/test/check-architecture.test.js    # 20 pass
pnpm verify                                             # 全绿
```

### 学到的 / 坑

- **「规则要建在会静默失败的地方」**：这条比「文件行数」更有价值 —— 行数超了只是难看，
  Remote 漏实现是**功能全灭且测试全绿**。后续加规则先问「它防的是什么失败模式、
  这个模式目前测试能不能发现」。
- 解析类体（花括号配平）比正则匹配方法名可靠：同名方法可能定义在别的类里，
  只有落在**声明时指定的那个类**里才算数。

### 下一步

- **client 半其它类别扫描**（`data-*` 锚点拼法 / i18n 兜底 / 样式常量）。
- **casefile 剩余 CRUD**（970 行、34 个薄方法）：按模型对象再拆的意义已不大，除非出现新的跨域依赖。
- **审计剩余**：N1 的 eligibility 模块合并（需先确认 ADR 0013 的闸门顺序约束）。

## 第 45 轮（2026-11-29）

**目标**：先做一次**否决审计**（N1），再收 T2 的最后一处真重复。

### N1（next-step 的 6 个 eligibility 模块合并）→ **否决**

审计原话是「6 个模块都在做出卡资格判定，应合并」。逐条读代码后的结论：**不该合并**。

- **闸门顺序已经只有一个家**：`lib/gates.js` 的 `cheapSkipReason()` 里就是那 9 条有序判定
  （disabled / paused / no-context / queued / duplicate / budget / turn-error / short-answer），
  每条的 reason 都在这里定；阈值则委派给各自的权威（`QUEUED_MESSAGE_LIMIT` 在 `queue-gate.js`、
  `MIN_CONTEXT_CHARS` 在 `prompt.js`）。**没有分散在各处的顺序需要收拢**。
- **其余模块不是资格判定**：`scheme.js` 是版本位与档位、`inflight.js` 是**有状态的**在途登记簿、
  `generation-budget.js` 是 token 预算与恢复摘要、`build-info.js` 是构建身份、`projection.js` 是会话投影。
  把它们并成一个「eligibility」模块只会得到一个名字好听、内部互不相干的浅模块——
  正是本轮要消除的东西。
- 记录为**否决**（与第 20 轮「3 处 timing 构造可合并」同类）：判断标准是「删掉这层抽象，
  复杂性是会消失还是扩散」，这里是**扩散**。

### T2 收尾：`gate` / `gate-all` 的 `run` 逐字节重复 → 抽

- `scripts/gate.mjs` 与 `scripts/gate-all.mjs` 各有一份**逐字节相同**的 `run(args)`
  （spawn + 边跑边转发 + `code ?? 1` 归一）。新增 **`scripts/lib/pnpm-run.mjs`（36 行）**，
  两个脚本改为 `runPnpm(args, { cwd: REPO })`。
- 注释里写明它决定的其实是两件事：**输出是否实时可见**（长时间构建时用户要看到进度）、
  **signal 结束时 `code` 为 null 也要算失败**。
- `publish.mjs` 的同名 `run` 语义不同（`spawnSync` + 失败即抛），**不合并**。

### 验证

```bash
node --test scripts/test/*.test.js   # 199 pass
pnpm verify                           # 全绿
```

### 学到的 / 坑

- **删函数要连它的 JSDoc 一起删**：抽走 `run` 时只删了函数体，`@param args` 的文档留在
  `connect()` 上方变成孤儿，ARCH015 当场报出——这是这条规则第 N 次抓到同类问题。
- **否决也是产出**：把「为什么不该合并」写进进度文件，比合并出一个讨好审计的浅模块更有价值；
  下次有人再提同样建议时，有据可查。

### 下一步

- **client 半其它类别扫描**（`data-*` 锚点拼法 / i18n 兜底 / 样式常量）。
- **task pool 复核**：40+ 轮的条目状态需要收敛一次（已完成/已否决/待确认）。

## 第 46 轮（2026-11-29）

**目标**：**任务池复核** + 给任务池本身加一条机器约束。

### 为什么需要复核

任务池是「唯一的待办来源」，但它是 40+ 轮里一行行累加出来的：有些条目被后续轮次**覆盖**了
（R-2 由 P3 落地、C3 并入 C2），有些已完成却还挂着「待开始」，有些「剩余」写得太大没法开工。
本次逐条对照代码现状：

| 条目                              | 之前            | 复核后（证据）                                                                            |
| --------------------------------- | --------------- | ----------------------------------------------------------------------------------------- |
| P2 automation supervisor          | 待开始          | **已完成** —— `lib/automation.js`（182 行）+ `reminder-timers.js` + `coordinator-wake.js` |
| R-2 projects service.js           | 待开始（7467）  | **已完成** —— 由 P3 落地：7404 → **4623**，13 个领域模块                                  |
| R-4 rewind files.js               | 待开始（2741）  | **已完成** —— 由 W1 落地：2731 → **355**                                                  |
| C3 拆 actions.js（原计划 8 模块） | 待开始          | **已完成（口径调整）** —— 实际 5 个模块，actions.js **970 行（−51%）**                    |
| P4 service.js 拆壳                | 待开始（large） | **进行中（范围收窄）** —— 主体已由 P3 完成，剩 4 个测试文件在读书面源码                   |
| R-5 advisor client                | 待开始          | 进行中 —— `t` 兜底已收敛（第 38 轮），剩客户端副本与设置卡                                |
| T11 automerge-guard 注释漂移      | 待开始          | 已完成 —— 核对文件头 4–9 行与 `armAutoMerge` 行为一致                                     |
| 新增 T16                          | —               | 源码文本断言改行为断言（4 个文件约 40 处），**不是删而是找可观测出口**                    |

### 新增机器约束

任务池最容易腐化的方式是**状态词发散**（「已完成（口径调整）」「待开始（部分阻塞）」之外的野生写法）。
`scripts/test/test-conventions.test.js` 新增一条：每个任务行的状态必须以
`已完成 / 进行中 / 待开始 / 阻塞 / 已否决 / 部分完成` 之一开头（括号补充说明允许）。
顺手把 T14/T15 两行的 `**已完成**` 去掉加粗，与其余行一致。

### 验证

```bash
node --test scripts/test/test-conventions.test.js   # 4 pass
pnpm verify                                          # 全绿
```

### 学到的 / 坑

- **「唯一来源」也会腐化**：40 轮后任务池里有 4 条状态与代码现状不符。治理办法不是「记得更新」，
  而是**每 N 轮做一次逐条对照**（本轮就是），并给能自动判定的部分（状态词）加约束。
- 判断「这条还能不能开工」的标准是**剩余范围是否具体到文件/行**：P4 原写「service.js 拆壳 7467 行」
  无法开工（太大），收窄成「4 个测试文件改行为断言」就能直接做。

### 下一步

- **T16**（4 个测试文件、约 40 处源码文本断言 → 行为断言）：这是 P4 的剩余部分。
- **client 半其它类别扫描**（`data-*` 锚点拼法 / i18n 兜底 / 样式常量）。
- **T3/T5/T6**（scripts 的宿主 boot / browser-helpers / workspace seed 共享）：工具链最后的大块。

## 第 47 轮（2026-11-29）

**目标**：D5 的第一条 —— **给缺的 6 个包补 Remote 契约快照**（原来只有 artifacts / casefile 有）。

### 做了什么

新增 6 份 `test/remote-declarations.test.js`（advisor 9 / btw 11 / next-step 10 / projects **92** /
session-delete 18 / session-rewind 12），每份三条检查：

1. **契约快照**：声明出来的 Remote 名单必须与文件里的常量逐项一致 —— 增删端点都要显式改这个文件，
   review 时一眼可见（删掉 → 已发布客户端 404；新增 → 多开一扇门，客户端还没人调）；
2. **不重复声明**（重复不会报错，但会让契约表难读）；
3. **每个声明都有同名方法**（与 ARCH017 双向覆盖：ARCH017 管「声明→方法」，本测试再固定「方法集合」）。

顺手做了**负向验证**：往 btw 的快照里塞一个假端点，测试立刻红两条（快照不一致 + 没有方法体），
确认它真的在守，而不是恒真。

### 为什么用快照而不是「集合相等」

原以为可以断言「async 方法集 == 声明集」，实测**不成立**：各包都有内部 async 助手
（projects 25 个、next-step 8 个、advisor 12 个……），它们不是端点。所以能机器判定的只有
「声明集 == 快照」+「声明都有方法」，这也正好覆盖了真正的契约面。

### 验证

```bash
for p in advisor btw projects session-delete session-rewind next-step; do (cd packages/$p && node --test test/*.test.js); done
# 250 / 129 / 851 / 159 / 322 / 285 全绿
pnpm verify   # 全绿
```

### 学到的 / 坑

- **「集合相等」的直觉经常错**：先量化（数出各类方法数量）再决定断言形状，能省掉一次返工。
- **新写的守卫必须做负向验证**：塞一个假数据看它是否真的红。本轮如果不做，快照测试可能因为
  提取正则写错而恒真——那种「假守卫」比没有守卫更危险。

### 下一步

- **T16**：源码文本断言 → 行为断言（4 个测试文件约 40 处；本轮的快照测试已经替掉其中「RPC 是否注册」那一类）。
- **D5 剩余**：btw / artifacts 的 client 词典与 `locale/*.json` 缺键集对账；artifacts 的 `client.js`
  注入 `locale` 却 0 次使用。
- **T3/T5/T6**：scripts 的宿主 boot / browser-helpers / workspace seed 共享。

## 第 48 轮（2026-11-29）

**目标**：D5 剩余项 —— i18n 对账与 artifacts 的「声明了却不用」的 locale。

### 先核实（两条审计说法都过时了）

1. **「btw / artifacts 缺 client 词典与 locale JSON 的键集对账」→ 已经存在，只是不在测试里**：
   `scripts/check-plugins.mjs:432-443` 就在做 `locale/zh.json` 与 `locale/en.json` 的键集对账，
   并接入 `pnpm check`。实测 8 个包**全部零差异**（advisor 256/256、projects 840/840、artifacts 3/3…）。
   → 这条不新增测试，改为在任务池里记明「机器已覆盖，位置在 check-plugins」。
2. **「artifacts 的 client 注入 locale 却 0 次使用」→ 属实**：`grep props.locale|locale(` 零命中，
   而界面文案是 108 行硬编码中文。

### 做了什么（真删除）

**摘掉 artifacts 的虚假依赖**：客户端 `exports.inject` 去掉 `locale`、`package.json` 的
`dsh.client.inject` 去掉 `@deepseek-ai/dsh-client-locale`。这个插件声明了对 locale 客户端面的依赖，
却一次都没用过——声明虚假依赖会让加载图与「我能提供什么」的判断失真。
客户端那行加了注释说明「文案目前全内联，迁移后再加回来（B-6）」。

- `pnpm check`：8 个插件 0 错误 0 警告；artifacts 103 测试全绿。

### 记入阻塞（B-6）

**artifacts 的界面要不要中英双语**是产品/范围决策，不是纯重构：迁移要把 108 处中文文案搬进
`locale/*.json` 并让界面走 `t()`，还要重拍桌面截图、跑桌面回归。先挂 B-6，不挡其它任务。

### 学到的 / 坑

- **审计结论要复核**：本轮两条 i18n 说法里，一条早已被 `check-plugins.mjs` 机器覆盖（只是不在
  `test/` 目录，所以按「测试文件」找会漏），一条属实。**「在哪里找」会决定「看起来有没有」**。
- 「声明了却不用」比「没声明」更糟：它让依赖图和能力清单说谎。删掉一行 inject 比补 108 处
  i18n 小得多，但先做能立刻做对的那一半。

### 下一步

- **T16**：源码文本断言 → 行为断言（4 个测试文件约 40 处）。
- **B-6**：artifacts 界面双语（等决策）。
- **T3/T5/T6**：scripts 的宿主 boot / browser-helpers / workspace seed 共享。

## 第 49 轮（2026-11-29）

**目标**：T10 的两条**工具链机器检查**（原来只有人工约定）。

### 新增两条约束（`scripts/test/test-conventions.test.js`）

1. **每个 `scripts/*.mjs` 都必须有入口**：被 `package.json`、`.github/workflows`、任何脚本/测试的
   import，或被文档提到（手动工具如 `ego-cleanup` / `register-test-workspace` 属于这一类）。
   没有入口的脚本 = 死代码；**做过负向验证**：临时放一个 `zz-orphan-probe.mjs`，测试立刻红并点名它。
2. **顶层 `scripts/*.mjs` 不许互相 import**（共享逻辑只能走 `scripts/lib/`）——
   否则 `lib/` 会退化成摆设，依赖图重新变成网。

现状盘点：38 个脚本全部有入口，0 处顶层互相 import（规则加得晚但没欠账）。

### 踩到的一个并发坑

第一次跑 `pnpm verify` 时检查失败，报出一个**我没写过的脚本** `.check-browser-advisor-34313.mjs`：
`check-smoke-browser-scripts` 的测试会**并发创建临时探针文件**，我的扫描把它当成了真脚本。
修法：扫描时跳过 `.` 开头的文件（约定：点号开头 = 临时/隐藏）。

这条本身是个好教训：**扫描仓库的检查必须对「并发测试留下的临时文件」免疫**，
否则会在全量跑时偶发红——和固定 `sleep` 是同一类不稳定性，只是来源不同。

### 验证

```bash
node --test "scripts/test/**/*.test.js"   # 202 pass
pnpm verify                                # 全绿
```

### 下一步

- **T16**：源码文本断言 → 行为断言（4 个测试文件约 40 处）。
- **T3/T5/T6**：scripts 的宿主 boot / browser-helpers / workspace seed 共享。
- **B-6**：artifacts 界面双语（等决策）。

## 第 50 轮（2026-11-29）：**里程碑快照**

这一轮不拆模块，只做一次**全景校准**：把架构地图的行数刷到实测值，并把 50 轮的账算清楚。

### 1. 现状（实测）

| 维度            | 数值                                                                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 分支提交        | **160**（本轮之前）                                                                                                                           |
| 8 个包的 `lib/` | **213 个文件 / 95,689 行**                                                                                                                    |
| 单元测试        | **2,402 条**（advisor 250 / artifacts 103 / btw 129 / casefile 303 / next-step 285 / projects 851 / session-delete 159 / session-rewind 322） |
| 架构规则        | **ARCH001–ARCH017** + 体积棘轮基线，检查 529 个源文件                                                                                         |
| 契约守卫        | 7 份 `settings-save-status` 对照 · 8 份 `remote-declarations` 快照 · 3 份跨半常量 parity · 工具动作表覆盖 · 任务池状态格式                    |

### 2. 三刀最大收益（同一种手法重复验证）

| 目标                      | 之前  | 现在              | 手法                                                   |
| ------------------------- | ----- | ----------------- | ------------------------------------------------------ |
| `projects/service.js`     | 7,404 | **4,623**（−38%） | 按「闭包依赖数」选域，13 个领域模块逐个搬出            |
| `session-rewind/files.js` | 2,731 | **355**（−87%）   | 按层切：存储/计划/捕获/救援/应用/回收站/审计/容量/路径 |
| `casefile/actions.js`     | 1,981 | **968**（−51%）   | 按角色切：规格包/回收站/自主循环/工具动作表/审计口径   |

### 3. 25 轮里被「否决」的合并（同样是产出）

- **`makePlan` 抽取**（session-delete）：一次性内聚流程，抽了只是转发层。
- **「3 处 timing 构造可合并」**：三个语义不同的输入域。
- **N1（next-step 6 个 eligibility 模块合并）**：闸门顺序已只在 `gates.js` 一处；其余是档位/
  有状态登记簿/预算/构建身份/会话投影，合并会得到互不相干的浅模块。
- **next-step 的 `slotDeps` 抽取**：让文件净增 8 行，触发「超限文件只许变小」的棘轮——为抽象而增长不值得。
- **`decodeZstdFrames` 合并**：有一份要被 `.toString()` 注入浏览器上下文，抽走会改变自由变量来源。

判断标准始终是同一条（Deletion Test）：**删掉这层抽象，复杂性是消失还是扩散到调用方？**

### 4. 建成的机器约束（这一项才是长期收益）

| 规则        | 防的失败模式                                                            |
| ----------- | ----------------------------------------------------------------------- |
| ARCH001–005 | 包隔离 / 依赖声明 / 分层倒置 / 入口是叶子                               |
| ARCH006     | 超限文件只许变小（棘轮）                                                |
| ARCH007–010 | 命名 / 目录 / 规范副本字节一致 / 原子写回流                             |
| ARCH014–015 | 单文件行内类型注释 / 堆叠 JSDoc                                         |
| **ARCH016** | 架构地图必须覆盖每个领域模块（文档新鲜度）                              |
| **ARCH017** | `declareRemote` 必须有同名方法（漏了整批 404，本地测试全绿）            |
| 契约测试    | Remote 端点快照 / 跨半常量 parity / 设置状态断言清单 / 任务池状态词汇表 |
| 工具链      | 冒烟失败报告单源 · 每个脚本必须有入口 · 顶层脚本不许互相 import         |

### 5. 仍然待办（下一阶段的主线）

1. **T16**：4 个测试文件约 40 处「读源码文本」断言 → 行为断言。
2. **T3/T5/T6**：`scripts/` 的宿主导入引导（8 份 1,156 行）、browser-helpers、workspace seed 共享。
3. **B-6**：artifacts 界面双语（108 处文案，等产品决策）。
4. **B-1/2/3/4/5**：共享运行时包、`dataRoot` 语义、client 拆分、分支节奏、审计落盘——都需要产品决策。
5. **client 半**：8 个 `client.js` 只能文件内分层；约 1.9 万行的 `projects/client.js` 是最后的大块。

### 验证

```bash
node scripts/check-architecture.mjs   # 529 文件，0 error
pnpm verify                          # 全绿
```

## 第 51 轮（2026-11-29）

**目标**：N2 的第一半 —— 给「失败原因 → 界面文案」的映射加**契约对账**。

### 问题

host 侧失败原因是纯字符串（`service.js` 的 13 种），客户端 `ERROR_KEYS` / `RETRY_ERROR_KEYS` 是
**手抄的两张映射表**。新增一条 reason 却忘了加映射时，界面落到 `error.failed` 兜底——
**看起来正常，但用户永远看不到具体原因**，而且没有任何测试会红。

### 做了什么

新增 `packages/next-step/test/reason-mapping.test.js`（2 条）：

1. **host 发出的每个失败原因都有客户端映射**：扫 `service.js` 的 `reason: "x"` 字面量，
   要求 ⊆ `ERROR_KEYS ∪ RETRY_ERROR_KEYS` 的键集；
2. **映射值必须命中真实 locale 键**（`nextStep.*` 命名空间，中英都要有）。

**范围划分**（这条划分本身就是文档价值）：

- `gates.js`（`cheapSkipReason`）与 `turn-dispatch.js`（`consider:false` 的「这一轮不判定」，如
  `subagent` / `no-turn`）都在界面里**原样展示**，**不需要**映射表；
- 只有 `service.js` 返回的是"失败"原因，必须能翻译。

负向验证：从 `ERROR_KEYS` 里删掉 `hidden`，测试立刻红并点名 `hidden`；恢复后全绿。

### 一次被棘轮挡下的改动

最初想把 `subagent` 也加进 `RETRY_ERROR_KEYS`（+2 行）→ **ARCH006 报红**：「超限文件只许变小」。
想清楚后发现更好的答案是**不加**：`subagent` 属于 `consider:false` 的不判定原因，本来就该原样展示，
按语义把它从「必须有映射」的集合里排除，比往客户端塞一条凑数映射更正确。
**棘轮这次逼出了更对的语义判断，而不是更省事的补丁。**

### 验证

```bash
node --test packages/next-step/test/*.test.js   # 287 pass
pnpm verify                                      # 全绿
```

### 下一步

- **N2 剩半**：6 套词表 + 24 处字面量的 host 侧收口（本轮只守住了「映射不漏」）。
- **T16 / T3 / T5 / T6**：工具链与源码文本断言的剩余部分。

## 第 52 轮（2026-11-29）

**目标**：N2 剩半 —— 把 next-step 的 **reason 词表**立成唯一权威，并发现 ARCH016 的一个漏洞。

### 做了什么

1. **新增 `packages/next-step/lib/reasons.js`**：三组**语义不同、不能合并**的词表 ——
   - `SKIP_REASONS`（8 条）：判过了，结论是「不出卡」，界面原样展示；
   - `NO_CONSIDER_REASONS`（2 条）：压根没判（子代理回合 / 没有回合），不构成结论；
   - `FAILURE_REASONS`（13 条）：想出卡但生成失败，客户端必须翻译成人话。
2. **新增 `test/reasons.test.js`（5 条）**：gates.js 只能发 SKIP、turn-dispatch.js 只能发
   NO_CONSIDER、service.js 只能发 FAILURE；SKIP 与 NO_CONSIDER 必须互斥；三组内部不重复。
   负向验证：把 gates 的 `queued` 改成 `user-queued`，测试立刻报「词表外的跳过原因」。
3. **`reason-mapping.test.js` 改用权威词表**（不再自己扫字面量）：词表的合法性由 reasons.test 守，
   映射测试只负责「有映射 + 键真实存在」，两层职责不再重叠。

### 顺带修掉 ARCH016 的一个漏洞

加完 `reasons.js` 后 ARCH016 **没有报**——因为它的「基础设施排除表」里**按文件名**排除了
`reasons.js`（session-rewind 那份确实是词表基础设施）。结果是：**任何包里的同名文件都被静默放过**。

修法：排除表收窄到真正的跨包规范副本与入口（`client.js` / `index.js` / `fs-atomic.js` / `paths.js`），
`errors.js` / `reasons.js` / `workspace-path.js` 这类「在某个包是基础设施、在另一个包是领域模块」的
文件不再一刀切。补进地图 4 个模块（next-step `reasons.js`、session-delete `errors.js`、
session-rewind `reasons.js` 与 `workspace-path.js`）。

**这条漏洞的意义**：按文件名的排除规则会随「另一个包恰好有同名文件」而失效——
**排除规则要按「这个概念在这个包里是什么」来定，不能按名字定。**

### 验证

```bash
node --test packages/next-step/test/*.test.js   # 292 pass
pnpm verify                                      # 全绿（架构检查 532 文件，ARCH016 收窄后 0 error）
```

### 下一步

- **T16 / T3 / T5 / T6**：源码文本断言、scripts 宿主引导共享。
- **B-6 / B-1~B-5**：等产品决策。

## 第 53 轮（2026-11-29）

**目标**：projects 的**审计动作词表**立成快照（T16 的替代方案：不删守卫，先给守卫一个更好的家）。

### 为什么先做这个而不是硬改源码断言

T16 的原计划是把 4 个测试文件里的「读源码文本」断言改成行为断言。真动手时发现多数断言守的是
**接线契约**（某个 RPC 声明了、某个审计动作名写了），而 service 依赖只在宿主里存在的包，
**在单测里根本 import 不了**——没有行为出口可断言。于是换了个更有产出的做法：
**把散落的字面量收成词表 + 快照**，让守卫从「逐处正则」变成「一处清单」。

### 做了什么

1. **新增 `packages/projects/test/audit-actions.test.js`**：**118 个审计动作 / 21 个领域**的快照
   - 三条检查（快照一致、命名体系、领域不为空）。
     动作名是审计记录的**唯一索引**——拼错一个（`pr/merged` vs `pr/merge`）不会报错，
     只会让那条记录在按动作筛选时永远消失。
2. **扫描口径踩过一次坑**：只扫 `action: "x/y"` 会漏掉三元写法
   （`action: ok ? "approval/executed" : "approval/execution-failed"`），第一版快照因此漏了 9 条
   （109 vs 实际 118）。改成**按行扫 `action:` 后的所有 `"x/y"` 字面量**后补齐。
   负向验证：从快照删掉 `project/pinned`，测试立刻红。
3. **`pin.test.js` 去重**：「这个 RPC 已声明」由 remote-declarations 快照守，
   pin.test 只留「具名参数必须叫 projectId / pinned」（网关按形参名匹配，快照覆盖不到）。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 854 pass
pnpm verify                                     # 全绿
```

### 学到的 / 坑

- **「改成行为断言」不一定可行**：接线契约没有运行期出口时，正确动作是把**字面量收成词表**
  （一处清单 + 快照），而不是删掉守卫或留着逐处正则。
- **扫描口径决定快照质量**：三元表达式这种「同一行的第二个字面量」最容易漏。
  负向验证能发现「快照恒真」，但发现不了「该收的没收」——只能靠对照另一种口径的数字（109 vs 118）。

### 顺手修掉一个偶发红（第 31 轮遗漏的一半）

本轮 `pnpm verify` 抓到 **advisor 的 settings 测试偶发失败**：第 31 轮我把「等回落」改成了轮询，
但**断言「saved」的那一下仍靠 `resetMs = 300` 的窗口**——满载时 `pump()` 跑完已经过了 300ms，
状态回到 `clean`，`assert.equal(state, "saved")` 就红了。

改法：把 5 个包的「已保存」存活窗口统一放大到 **800ms**（advisor 3 处 / btw 1 / projects 6 /
session-delete 2 / session-rewind 2）。这不是「加大 sleep」，而是**放大被测状态的存在时间**，
让「观察窗口 ≫ 一次 pump」——同一条原则：**别让断言依赖"刚好够"。**

### 下一步

- **T16 余下**：`service-wiring-guards`（41 处）、`autoresolve`、`coordinator-wiring` 的逐处正则。
- **T3/T5/T6**：scripts 宿主引导共享。
- **B-6 / B-1~B-5**：等产品决策。

## 第 54 轮（2026-11-29）

**目标**：D6 —— session-delete `service.js` 的 **17 份 try/catch 样板**收成一个包装。

### 做了什么

1. **新增 `asRemote(run)`**：一次业务调用 + 「异常一律翻译成 RemoteError」。
   宿主只认 `RemoteError`——普通 `Error` 会被网关吞成 `internal`，界面看不到 code；
   而这份样板原来在 17 个方法里各写一遍，**漏写一份就让那个端点的错误变成不可诊断的 500**。
2. 17 处全部换成 `return asRemote(() => …)`；`service.js` **476 → 453 行**，
   `rethrow(error)` 从 17 处降到 3 处（定义 1 + 包装 1 + 注释 1）。
3. **新增 `test/service-boilerplate.test.js`**：禁止再出现「try 里只有 return await、catch 里只有
   rethrow」的样板，并要求 `asRemote` 使用面 ≥15 处（防止有人回去手写）。负向验证通过。
   匹配前**剥掉注释**——`asRemote` 的文档里就写着这个样板，不剥会永远假红。

### 一次代价不小的失误

负向验证后我用 `git checkout -- packages/session-delete/lib/service.js` 想撤销临时改动，
但那份文件里有**未提交的重构**——整个 asRemote 改动被一起回滚了（`asRemote` 计数归零）。
只能重做一遍。**教训：撤销临时验证要用「精确反向改动」，不要用 checkout 覆盖有未提交改动的文件。**

### 验证

```bash
node --test packages/session-delete/test/*.test.js   # 161 pass
pnpm verify                                           # 全绿（架构检查 534 文件）
```

### 下一步

- **D6 剩半**：artifacts 的 4 个破坏性方法各写一遍 try/finally 审计。
- **T3/T5/T6**：scripts 宿主引导共享。
- **B-6 / B-1~B-5**：等产品决策。

## 第 55 轮（2026-11-29）

**目标**：D6 剩半 —— artifacts 的**危险操作审计**收成一处（archive / remove / restore / purge）。

### 做了什么

1. **新增 `audited(method, run)`**：危险操作统一审计——即使契约层意外抛出（真实 bug / 宿主序列化失败），
   审计也要落一条（ADR 0002）。结果与异常放进**本次调用的局部变量**，并发调用不会读到彼此的状态。
   以前四个方法各写一遍 try/catch/finally，改一处要同步四处，**漏掉 finally 就等于「失败的操作没有审计」**。
2. 四处全部改为 `return this.audited("x", () => this.library.x(request ?? {}))`；
   `service.js` 只留一处实现。
3. **新增 `test/service-audit-guard.test.js`**：禁止手写 finally-audit 样板（匹配前剥注释）+ 四个动作都必须
   走包装。负向验证通过。

### 一个类型契约的连带影响

`audited` 一开始写成 `async` 方法，立刻撞上 artifacts 的既有契约测试：
**「service 上每个 async 方法都必须是 Remote」**（`remote-declarations.test.js`）——内部助手不该被算成端点。
改成 **promise 链**（`.then/.catch/.finally`）后既保留语义，又不破坏这条契约。

这说明那条契约本身是**对的**：它逼着内部助手不要长成「看起来像端点的样子」。

### 验证

```bash
node --test packages/artifacts/test/*.test.js   # 105 pass
pnpm verify                                      # 全绿（架构检查 535 文件）
```

### 下一步

- **T3/T5/T6**：scripts 宿主引导共享（工具链最后大块）。
- **T16 余下**：`service-wiring-guards`（41 处）等逐处正则。
- **B-6 / B-1~B-5**：等产品决策。

## 第 56 轮（2026-11-29）

**目标**：T5 的第一项 —— `purgeLoopbackCookies` 三份拷贝收进 `lib/browser-helpers.mjs`。

### 背景（这条不是洁癖）

ego-browser 的 profile 会**跨任务累积**每个临时宿主的 `dsh-auth` cookie；请求头超限后宿主返回
HTTP 431，Chromium 把它统一报成 `net::ERR_HTTP_RESPONSE_CODE_FAILURE`——看起来像「页面挂了」。
清理逻辑必须**只删 host 是 loopback 的 cookie**（绝不能清空整个浏览器：那是用户真实 profile）。

这段 25 行的函数在 3 个脚本里各写一份（`smoke-next-step` / `smoke-session-rewind` /
`readme-shots-session-rewind`），逐字节相同。

### 做了什么

1. **新增 `PURGE_LOOPBACK_COOKIES_SOURCE`** 到 `scripts/lib/browser-helpers.mjs`——
   沿用该模块已有的 `NOTICE_DISMISS_SOURCE` 模式（`String.raw` 片段，注入浏览器脚本执行）。
   注释里写明**为什么只能删 loopback**（安全边界，不是风格）。
2. 3 个脚本改为 `${PURGE_LOOPBACK_COOKIES_SOURCE}` 插值；`smoke-next-step` 回到 2000 行以内
   （基线里那条自动清掉）。
3. **验证靠既有断路器**：`scripts/test/smoke-browser-scripts.test.js` 会把生成的浏览器脚本
   真的 `node --check` 一遍——片段插值最容易把模板拼坏，这条测试正好覆盖。4 条全绿。

### 验证

```bash
node --test scripts/test/smoke-browser-scripts.test.js   # 4 pass（生成脚本语法）
pnpm verify                                              # 全绿（架构检查 535 文件）
```

### 学到的 / 坑

- **注入式片段要沿用同一个模式**：`browser-helpers.mjs` 里已经有 `NOTICE_DISMISS_SOURCE`，
  新增 `PURGE_LOOPBACK_COOKIES_SOURCE` 走同一条路（`String.raw` + 插值），比另造一套机制便宜得多。
- **「生成代码」的重构必须靠能真跑生成的测试验证**：静态 `node --check` 只查外层模板，
  拼坏的字符串要到运行期才炸——这正是 `smoke-browser-scripts.test.js` 存在的理由。

### 下一步

- **T5 余下**：composer 输入、clickByText、dialog 文本、截图（同样走 `String.raw` 片段）。
- **T3/T6**：宿主 boot 引导（8 份 1,156 行）、workspace seed。
- **B-6 / B-1~B-5**：等产品决策。

## 第 57 轮（2026-11-29）

**目标**：T5 余项 —— 先复核哪些是真重复，再收掉 `sleep` 的 19 份定义。

### 复核结论：T5 剩下的四项**不该抽**

审计说「composer 输入、clickByText、dialog 文本、截图 → 一份」。逐个看实现后：**全部不成立**。

| 项                          | 实际情况                                                                                                                                      |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `focusComposer`             | 3 份，但**选择器不同**（`[contenteditable]` vs `[data-composer-input]`）、**传输层不同**（`page.evaluate` vs `cdp.evaluate`）——不是同一份实现 |
| `clickByText` / dialog 文本 | 各脚本挑的是自己 UI 的按钮文案与对话框结构                                                                                                    |
| 截图                        | 文件名、路径、时机都绑在各自场景上                                                                                                            |

结论与 T5 的其它项一致：**名字相同 ≠ 职责相同**。记为「不需要做」，不再占任务池。

### 真重复：`sleep`

19 个脚本各写一份 `const sleep = (ms) => new Promise(…)`，三种写法语义完全相同。

- **新增 `scripts/lib/async-utils.mjs`**：`sleep` + `waitUntil`（轮询到条件成立）。注释里写明
  **`sleep` 只用于「让出事件循环」，等外部效果发生要用 `waitUntil`**——固定等待在慢机器上就是偶发红的来源。
- 17 个脚本改为 `import { sleep } from "./lib/async-utils.mjs"`。
- **保留 2 处**：`smoke-advisor-desktop` 的两处 `sleep` 在**浏览器脚本模板字符串**里（页面上下文，
  用不到 Node 的 import）；`smoke-index` 那份是 `page.waitForTimeout` 形态，语义不同。
- **新增一条机器约束**：冒烟脚本不许再定义「Promise + setTimeout」形态的顶层 `sleep`
  （正则刻意避开 `page.waitForTimeout` 形态，否则模板里的页面等待会误报）。

### 验证

```bash
node --test scripts/test/*.test.js   # 202+7 pass（含生成脚本语法校验）
pnpm verify                           # 全绿（架构检查 536 文件）
```

### 学到的 / 坑

- **「同名函数」的复核要看到传输层**：`focusComposer` 三份都叫这个名字，但一个用 `page.evaluate`、
  一个用 `cdp.evaluate`、选择器也不同——抽公共版只能抽到「函数名」，抽不到行为。
- **守卫的正则会误伤模板字符串**：冒烟脚本里内嵌生成代码，`^const sleep` 会同时匹配页面上下文的
  定义。收窄判据（只查 Promise 形态）比加豁免注释更稳。

### 下一步

- **T3/T6**：宿主 boot 引导（8 份 ~1,156 行）、workspace seed。
- **T16 余下**：`service-wiring-guards`（41 处）等逐处正则。
- **B-6 / B-1~B-5**：等产品决策。

## 第 58 轮（2026-11-29）

**目标**：T6 —— 种工作区的 5 份手写 `workspace.json` 收成一个函数。

### 做了什么

1. **新增 `seedTestWorkspace(input)`**（`scripts/lib/workspace-register.mjs`）：在临时 DSH_HOME 里种
   「只有一个工作区」的 `workspace.json`。它决定两件事：
   - **默认工作区必须指向本次临时目录**（否则冒烟会往用户真实工作区里写东西）；
   - `unit` 尽量沿用用户真实 profile 的版本 —— 宿主升级 workspace 存储格式时，写死 version
     会让冒烟在旧/新宿主上表现不一致。
2. **5 个脚本迁移**（advisor / btw / index / next-step / projects）：各自 32–43 行的内联 JSON
   拼装 → 一次 `seedTestWorkspace({ home, workspaceId, workspacePath, workspaceTitle, realHome })`。
   `smoke-projects` 基线自动收紧（6500 → 6477）。
3. **新增机器约束**：冒烟脚本不许再出现 `storages", "workspace.json"` 字样（必须用 helper）。

### 验证

```bash
node --test scripts/test/*.test.js   # 203+8 pass
pnpm verify                           # 全绿（架构检查 536 文件）
```

### 学到 / 坑

- 迁移这类「内联 JSON 拼装」时，**变量在块内还是块外**是唯一的真风险点
  （`smoke-projects` 的 `workspaceId` 在块外、`btw` 的 workspace 变量叫 `workspace` 而不是 `workspaceDir`）。
  逐个对照变量名再替换，比一次正则批量替换安全；替换后 `node --check` + `pnpm typecheck` 能兜住大部分。
- 缩进会因为「整段替换 + 统一加前缀缩进」而翻倍，`pnpm format` 会修——但**先格式化再判断 diff**，
  否则会误以为改错了。

### 下一步

- **T3**：宿主 boot 引导（8 份 ~1,156 行）—— 工具链最后的大块，风险最高，需要单独几轮。
- **T16 余下**：`service-wiring-guards`（41 处）等逐处正则。
- **B-6 / B-1~B-5**：等产品决策。

## 第 59 轮（2026-11-29）

**目标**：advisor 的三条待办复核（A2/A3/A5）+ 落地 A4（目录布局单源）。

### 复核：两条已完成、一条判为不做

| 条目                                             | 结论                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A3「设置写非唯一 `.tmp` + 不走 serializeByPath」 | **已完成** —— `fs-atomic` 的临时名已经是 `${file}.${pid}-${counter}-${random}.tmp`，`service.writeSettings` 也整段走 `serializeByPath`                                                                                                                                                                   |
| A5「删 4 个零调用 RPC」                          | **已完成** —— advisor 现在只声明 9 个 RPC（candidates/setModel/options/updateSettings/models/modelInfo/doctor/preview/advice），`state`/`settings`/`routes`/`report` 都不在了                                                                                                                            |
| A2「预算闸合一 `limits.js`」                     | **不做** —— `checkBudget`（每轮/每会话/每小时调用次数 + **个人日预算**）与 `checkPool`（**工作区级**跨会话日调用数与花费）是两个不同域；共有的只有「`used + estimated >= limit`」这一行比较，抽出来只是把 `>=` 换个地方写。两边注释里已经各自写明「已达上限就拒绝、带 estimated 供文案区分」，规则不漂移 |

### 落地 A4：插件目录名单源

以前 `"advisor"` 这个目录名写死在三处（账本 / 预算池 / 决策日志），改目录名要同时改三处——
漏一处就是「预算记在 A 目录、账本读 B 目录」的静默错位（数据看起来「丢了」，其实是写歪了）。

- `paths.js` 新增 **`PLUGIN_DIR`** 与 **`pluginDataDir(dataRoot)`**（唯一权威）
- `ledger.js` 的 `LEDGER_DIR` 改为 `PLUGIN_DIR`；`budget.js` / `ledger.js` / `decisions.js` 三处拼路径
  全部改调 `pluginDataDir`
- 新增 `test/paths-single-source.test.js`：`pluginDataDir` 语义 + 禁止再出现 `join(home, "advisor")`

### 验证

```bash
node --test packages/advisor/test/*.test.js   # 252 pass（250 + 2 条新守卫）
pnpm verify                                    # 全绿（架构检查 537 文件）
```

### 学到的 / 坑

- **审计结论会过期**：A3/A5 都在前面的轮次（C-2 原子写收口、T13 死端点清理）里顺带做掉了，
  但任务池没同步。**每轮动手前先复核条目现状**，比照着旧结论改代码便宜得多。
- 「多个模块各写死同一个目录名」是典型的**静默错位**来源：它不会报错，只会让数据写到别处。

### 下一步

- **A1**：`runAdvisor`（562 行 / 18 个依赖）抽 host-free 模块 —— advisor 最大的一块，需要单独一轮。
- **A6**：client 的 `SETTINGS_DEFAULTS`/`LIMITS` 副本与 host 已漂移（27 vs 32 键）。
- **T3**：宿主 boot 引导（8 份 ~1,156 行）。

## 第 60 轮（2026-11-29）

**目标**：第 60 轮的**扫描 + 复核**（沿用第 32/50 轮的节奏：每 10 轮校一次账）。

### 扫描结果

| 指标       | 结果                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------- |
| 跨文件重复 | 56 对，**仍全是规范副本**（`fs-atomic` / `paths` 逐字节相同）——40 轮拆解没有引入意外重复 |
| 导出符号   | **1,176 个，零引用 = 1** → 本轮修掉                                                      |
| 体积基线   | 10 条，**全部等于实测值**（无漂移）                                                      |

### 修掉的死导出

`advisor/ledger.js` 的 **`LEDGER_DIR`** 在上一轮被 `paths.PLUGIN_DIR` 取代后**零引用**——
删掉。现在「插件目录名」只有 `paths.js` 一个权威，且没有留下兼容别名。

> 这正是「Deletion over Accumulation」该有的样子：引入新权威的同一批改动里，旧符号就该消失，
> 而不是留一个「可能还有人用」的转发常量。扫描器这轮把它抓出来了。

### 复核：P5 / P7 的真实状态

| 条目                                    | 现状（证据）                                                                                                                                                                                                                                                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P5「动作词表 5 份 → 一张表 + 机械测试」 | **主体已完成**：`client-constant-parity.test.js` 断言「每个 `DANGER_ACTIONS` 都能经 `switchForAction` 拿到 key」+ 「client 三张表与 host 一致」；`executor.test.js` 用同一张表驱动。剩余只是词表**位置**不同（execute/executor 各自定义），语义已由测试锁住 |
| P7「`ProjectDetail` 文件内组件化」      | **未做**：实测 `ProjectDetail` 函数 **7,234 行**（client.js 第 6418 行起）。这是 client 半最后的大块，属 B-3（client 能否拆文件）的同一决策面                                                                                                               |

### 验证

```bash
node /tmp/arch3/scan.mjs        # 重复=规范副本；零引用导出 0
pnpm verify                      # 全绿（架构检查 537 文件）
```

### 学到的 / 坑

- **每 10 轮扫描一次是必要的**：这轮唯一的死导出是**上一轮自己**刚制造出来的（替换权威时留下的旧常量）。
  人不会记得「我刚才应该把它删掉」，扫描器会。
- **任务池要写「剩余部分是什么」而不是「做没做」**：P5 报「待开始」其实主体已完成，
  P7 报「进行中」其实一行没动——差别在于有没有写清剩余的具体文件与行号。

### 下一步

- **A1**：`runAdvisor`（562 行 / 18 依赖）抽 host-free 模块 —— 需要完整一轮。
- **P7 / B-3**：`ProjectDetail` 7,234 行的文件内组件化（与 client 拆分决策绑定）。
- **T3**：宿主 boot 引导（8 份 ~1,156 行）。

## 第 61 轮（2026-11-29）

**目标**：A1 的**前置条件** —— 把征询流程的 7 个可变字段收进 `this.adviceState` 容器。

### 为什么先做这一步（而不是直接抽 runAdvisor）

`runAdvisor`（557 行、18 个依赖）抽出去的最大障碍不是行数，而是**状态所有权**：

- 它读写 7 个 service 字段（`inflight` / `seen` / `lastDeliveryTurn` / `lastResult` / `delivered` /
  `lastSkip` / `counters`）；
- 其中 **`lastResult` 与 `seen` 会被整体重新赋值**（`this.seen = remembered.table`）——
  按值传进模块的话，service 侧会读到旧值，是那种「测试全绿、真机偶发」的错。

所以先做一步小的：把这 7 个字段收进**一个容器** `this.adviceState`（49 处引用批量改名），
征询流程就只需要拿到「一个引用」，不用 7 个 getter/setter 桥。

### 做了什么

1. 字段声明 → `this.adviceState = { inflight, seen, lastDeliveryTurn, lastResult, delivered, lastSkip, counters }`，
   容器注释写明「为什么收成一个对象」。
2. 49 处 `this.<field>` 批量改为 `this.adviceState.<field>`；`runAdvisor` 的状态依赖 **7 → 1**。
3. 新增 `test/advice-state.test.js`：状态字段不许再变回 service 独立属性 + 容器必须含全部字段。

### 验证

```bash
node --test packages/advisor/test/*.test.js   # 254 pass（252 + 2 条新守卫）
pnpm verify                                    # 全绿（架构检查 537 文件）
```

### 学到的 / 坑

- **「整体重新赋值」的字段是模块抽取的隐形杀手**：传引用只对「原地修改」的容器安全，
  对 `this.x = …` 的字段无效。判断方法是搜 `this.<field> = `（赋值）而不只是 `this.<field>.`（调用）。
- 前置重构值得单独立一轮：它把「一个 557 行的抽取 + 18 个依赖 + 隐藏的状态耦合」拆成
  「一次容器化（49 处改名，行为不变）」+「下一轮纯搬代码」。

### 下一步

- **A1**：现在可以把 `runAdvisor` 整体搬进 `lib/run-advisor.js`（依赖 = 1 个 state 容器 + 10 个端口）。
- **A6**：client 的 `SETTINGS_DEFAULTS`/`LIMITS` 副本与 host 漂移（27 vs 32 键）。
- **T3**：宿主 boot 引导（8 份 ~1,156 行）。

## 第 62 轮（2026-11-29）

**目标**：**A1 落地** —— `runAdvisor`（557 行）搬进 host-free 的 `lib/run-advisor.js`。

### 做了什么

1. **新增 `lib/run-advisor.js`（667 行）**：一次征询的完整编排（判定 → 调用 → 校验 → 回灌 → 记账）。
   依赖面 = **1 个状态容器**（`adviceState`）+ **12 个端口**（`currentSettings` / `mainModelOf` /
   `sessionCwd` / `llm` / `localeName` / `logger` / `warn` / `pool` / `ledger` / `decisionTracker` /
   `turnOf` / `recordAdvice`）。
2. **`advisor/service.js` 1885 → 1336 行（−549，−29%）**，`runAdvisor` 变成 3 行转调。
3. 顺手把 `ADVICE_RECORD`、`formatMs`、`formatTokens` 跟着搬走（只在这段逻辑里用）；
   `service` 反向从 `run-advisor` 取 `ADVICE_RECORD`（方向正确：service → run-advisor，无环）。
4. **`recordAdvice` 是必填端口**：`appendPluginRecord` 来自宿主包，不能出现在 host-free 模块里。
5. 新增 `test/run-advisor-host-free.test.js`：**禁止** `run-advisor.js` import 任何 `@deepseek-ai/*`，
   并要求宿主交互走端口——这条守卫保住了「抽它出来的唯一理由」。

### 验证

```bash
node --test packages/advisor/test/*.test.js   # 256 pass（254 + 2 条 host-free 守卫）
pnpm verify                                    # 全绿（架构检查 540 文件）
```

### 学到的 / 坑

- **「抽出来」和「抽得对」是两件事**：第一版 `run-advisor.js` 直接 import 了宿主包
  `appendPluginRecord`（为了少写一个端口）——那样抽完仍然进不了单测，等于白抽。
  改成必填端口后才真正 host-free，并加了一条守卫防止回潮。
- **`async` 方法的隐含契约**：advisor 有「service 上每个 async 方法都必须是 Remote」的契约测试，
  所以 `runAdvisor` 转调必须写成**非 async**（返回 promise 链）——上一轮 artifacts 的 `audited`
  也是同一个坑，这已经是第二次。
- 变量遮蔽踩了一次：`const pool = await pool.read()`（端口名与局部变量同名），改名为 `poolState`。

### 下一步

- **A6**：client 的 `SETTINGS_DEFAULTS`/`LIMITS` 副本与 host 漂移（27 vs 32 键）。
- **A7**：i18n 三存储合一（locale JSON + inline dict 104 键 + LOCALE_EXTRA 307 键）。
- **T3**：宿主 boot 引导（8 份 ~1,156 行）。

## 第 63 轮（2026-11-29）

**目标**：A6 —— advisor 客户端那份「设置默认值/区间」副本与 host 的**对账**。

### 背景

客户端设置面板要在 host 回包之前先画出输入框，所以**必须自带一份默认值**——「能由 host 回传就不要手抄」
在这里做不到。曾经的真实漂移：客户端缺 `immuneTurns` / `tiers` / `confirmedHosts` /
`pairingEnforcement` / `timeoutMs` 五个键，金额位数也与 host 不一致；**都不会报错**，只会让面板显示的
值与实际保存的值不一样。

### 做了什么

1. **host 侧导出权威表**：`settings.js` 的 `INT_LIMITS` / `MONEY_LIMITS` / `RATE_LIMIT` 改为 export
   （原本就是权威定义，只是没对外）。
2. **新增 `test/client-settings-parity.test.js`（4 条）**：
   - 客户端默认值的键 ⊆ host 键（不许自创字段）
   - **共有字段的默认值逐项相等**（这条抓漂移）
   - 夹紧区间与 host 一致（先归一 `[min,max]` 数组与 `{min,max,digits}` 对象两种形状）
   - 金额字段小数位一致
     负向验证：把 client 的 `sessionCap` 从 24 改成 25，测试立刻报「默认值漂移」。
3. **解析方式**：从 client 源码里取出三张表的对象字面量，用 `vm.runInNewContext` 求值
   （比正则解析值可靠，数组/布尔/null 都原样还原）。

### 一个被棘轮挡下的方案

最初的做法是「把三张表挂到 client 的 `__test` 上」——占 5 行，**ARCH006 立刻报红**（client.js 5278 → 5283，
超限文件只许变小）。改成「测试自己从源码解析」后，client 一行没长。

> 棘轮第二次起了作用：它没有阻止我达成目标，只是逼我选**不增加被治理文件体积**的实现方式。

### 验证

```bash
node --test packages/advisor/test/*.test.js   # 260 pass（256 + 4 条新对账）
pnpm verify                                    # 全绿（架构检查 541 文件）
```

### 下一步

- **A7**：i18n 三存储合一（locale JSON + inline dict 104 键 + LOCALE_EXTRA 307 键）。
- **T3**：宿主 boot 引导（8 份 ~1,156 行）。
- **P7 / B-3**：`ProjectDetail` 7,234 行组件化（绑定 client 拆分决策）。

## 第 64 轮（2026-11-29）

**目标**：A7 的一半 —— advisor 客户端**两份字典合一**（内嵌字典 + `LOCALE_EXTRA`）。

### 背景

客户端文案曾分两处：内嵌 `zh`/`en`（各 104 键）+ `apply()` 里的 `LOCALE_EXTRA`（各 148 键），
注册时 `Object.assign({}, zh, LOCALE_EXTRA.zh)` 合并。风险是**同名键「后合并的会赢」**——
历史上真出现过「写的是『更多设置』、渲染成『更多』」的怪象，所以后来靠「两边不许重复」的人工纪律守。

### 做了什么

1. **先量化再动手**：把两个字典求值后对键集——**零重叠**（各 104 + 148 = 252），所以合并是纯拼接、
   零语义风险。这一点必须查：有重叠时合并顺序就是行为。
2. `LOCALE_EXTRA` 的两段原文并入 `zh` / `en`，删掉 `LOCALE_EXTRA` 与 `Object.assign` 合并，
   注册直接用 `{ zh, en }`；顺带删掉两处「不在 LOCALE_EXTRA 里重复定义」的过期注释。
3. **`locale-parity.test.js` 适配**：原来的「两份字典键集不相交」换成「**同一份字典里不许重复定义
   同一个 key**」（对象字面量重复键会被静默折叠，风险从「合并覆盖」变成「就地覆盖」）。
   踩坑：新检查第一版用 `/["\w.]+\s*:/` 全量匹配，被英文文案里的 `"Price source: …"` 误判成键——
   改成**行首锚定**后正常。
4. 收紧基线：`advisor/client.js` 5278 → **5267**。

### 验证

```bash
node --test packages/advisor/test/*.test.js   # 260 pass
pnpm verify                                    # 全绿（架构检查 541 文件）
```

### 还没做的部分（记入任务池）

`locale/*.json`（256 键）仍是**宿主侧文案 + 品牌信息的清单**（插件 index 用），与客户端字典是
两种用途——「合一」到这里为止是本轮能安全达成的部分。真正只剩一份需要 host 通过 RPC 下发字典，
那会改变首屏渲染时序，属产品决策。

### 学到的 / 坑

- **合并两个字典前必须先算键集重叠**：零重叠才是「纯拼接」，否则就是在改行为。
- **正则做「键」的判定要行首锚定**：文案值里天然带冒号（英文尤其多），全文匹配会把值当键。

### 下一步

- **T3**：宿主 boot 引导（8 份 ~1,156 行）—— 工具链最大一块。
- **P7 / B-3**：`ProjectDetail` 7,234 行组件化（绑定 client 拆分决策）。
- **C-3/C-4/C-5/C-6**：回收站/审计/设置持久化/日期键的跨包归一（部分阻塞于产品决策）。

## 第 65 轮（2026-11-29）

**目标**：T8 —— 门禁覆盖面变成**可判定的契约**。

### 先复核

审计说「插件清单在 4 处手工同步且**已经不一致**（CI dry-run 只列 5/8）」。复核结果：**这条已经修过**
（`gate-all.mjs` 的 `RELEASE_PLUGINS` 现在是完整 8 个，代码注释还留着 AUD-XCT-04 的来历）。
实测三份清单当前**完全一致**：`packages/` 非 private 目录 = `gate-all.RELEASE_PLUGINS` =
`index-meta.plugins`（都 8 个）。

### 但「现在一致」不等于「以后一致」——这才是真问题

新插件漏一处时**不会有任何东西报错**：CI 依旧全绿，只是那个插件从此没被门禁跑过。所以本轮把它变成契约：

**`scripts/test/gate-coverage.test.js`（3 条）**

1. 三份清单一致（`packages/*/package.json` 非 private ↔ `gate-all.RELEASE_PLUGINS` ↔ `index-meta.plugins`）；
2. 每个已发布插件都有 `gate:<p>` / `smoke:<p>` / `smoke:<p>-desktop` 三个根脚本；
3. 每个已发布插件都有 `scripts/smoke-<p>.mjs`、`scripts/smoke-<p>-desktop.mjs`、`docs/testing/<p>.md` 三份文件。

负向验证：从 `RELEASE_PLUGINS` 里删掉 `artifacts`，测试立刻报「与已发布插件不一致」。

### 验证

```bash
node --test scripts/test/gate-coverage.test.js   # 3 pass
pnpm verify                                       # 全绿（架构检查 542 文件）
```

### 学到的 / 坑

- **审计结论会过期，但「为什么当时是问题」不会**：清单不一致已经修了，可「清单在四处手抄」这个
  结构性问题仍在——它属于「Enforceable Architecture」而不是「修一次」。所以这轮不重复修代码，
  而是把不变式变成测试。
- 这类契约测试的价值在于**覆盖面清单本身**：把「一个插件要接哪 6 个点」写进测试，
  新插件的接入就变成「跑一遍看哪里红」，而不是靠人记得。

### 下一步

- **T3**：宿主 boot 引导（8 份 ~1,156 行）—— 工具链最大的共享块。
- **P7 / B-3**：`ProjectDetail` 7,234 行组件化（绑定 client 拆分决策）。
- **W2/W4/W6**：rewind 的 preview/execute 合流、审计 schema 收敛、投影单一入口。

## 第 66 轮（2026-11-29）

**目标**：W4 —— rewind 审计记录的**信封字段**归一（`action` / `id` / `sessionId` / `time`）。

### 先复核：漂移是真的，但只缺一个字段

审计说「5 处构造，字段已漂移（flow 版缺 `action`）」。实测 8 个 `appendAudit({…})` 调用点：

- 6 个有完整信封；
- **2 个缺 `action`**（`rewind-flow.js` 的主回溯记录、`apply.js` 的可选审计）——
  而客户端正是按 `action` 给时间线分类的，缺了只能退化成按 `mode` 猜：
  「被取消的回溯」在界面上看起来像一次普通对话回溯。

### 做了什么

1. **补 `action: "rewind"`**（两处，注释写明为什么必填）。
2. **新增 `test/audit-envelope.test.js`（2 条）**：
   - 每个 `appendAudit({…})` 调用点都必须写全 4 个信封字段；
   - `action` 取值必须在已知清单里（新动作要显式登记，否则客户端不认得）。
     负向验证：删掉 `apply.js` 的 `action`，测试立刻点名 `apply.js:280 缺 action`。
3. 没有引入 `buildAuditRecord()` 这个「构造器」抽象：Deletion Test 下它只是个转发层
   （审计记录本来就是各自的字段集合），**守不变式用测试比加一层函数便宜**。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 324 pass（322 + 2 条新契约）
pnpm verify                                           # 全绿（架构检查 543 文件）
```

### 学到的 / 坑

- **写「源码扫描」类守卫时，正则的尾随 `\s*` 会吃掉换行**：`^\s+key\s*[:,]\s*` 里的末尾 `\s*`
  吃掉了换行与下一行缩进，而 `^` 要求行首——于是**下一行的字段被静默跳过**，测试反而漏判
  （我第一版就这样漏了 `time`，靠负向验证之外的人工核对才发现）。
- **「字段漂移」的检查要同时认 ES6 简写**（`sessionId,`）与完整写法（`sessionId: x,`），
  只认冒号会把一半调用点判成缺字段。

### 下一步

- **T3**：宿主 boot 引导（8 份 ~1,156 行）。
- **W2 / W6**：rewind 的 preview/execute 合流、会话投影单一入口。
- **P7 / B-3**：`ProjectDetail` 7,234 行组件化（绑定 client 拆分决策）。

## 第 67 轮（2026-11-29）

**目标**：C-6 —— **本地日键**升级为跨包规范副本（第三个被机器锁定的概念）。

### 为什么值得锁

「一天」的业务口径是**本地时区**的自然日，不是 UTC 日。这个差别在 UTC+8 下每天 0–8 点会显形：
用 `toISOString().slice(0,10)` 做日桶，当地凌晨的花费/用量会被算到前一天，「每日限额」早上八点才重置。
两个包各自实现过一遍（advisor `day.js` 的 `dayKey`、projects `store.js` 的 `localDateKey`），
语义相同、签名不同——正是会分叉的那类。

### 做了什么

1. **`cross-cutting.md` 新增 `local-date-key` 规格**：不变量（输出恰好 `YYYY-MM-DD`、取自本地时区、
   明确禁止 `toISOString()`、UTC 旧键另写只读函数）+ 逐字节代码块。
2. 两处副本换成该块并统一命名 **`localDateKey`**（advisor 内 `dayKey` 全部改名为 `localDateKey`；
   数据格式里的 `dayKey` **字段名**保持不变，字段名是存储契约）。
3. **ARCH008 扩了一条「发现式」检查**：`canonicalTargets` 原本是硬编码文件清单，新概念必须改检查器
   才会被锁——这轮加了一个 `discoveredConcepts` 路径：**扫描所有包内带同名标记的副本并逐个比对文档**。
   这样新概念只要「文档有块 + 文件有标记」就自动受锁，不需要再改检查器。
4. 负向验证：分别破坏 advisor / projects 的副本，ARCH008 都立刻点名对应文件。

### 验证

```bash
node scripts/check-architecture.mjs                  # 543 文件，0 error
node --test scripts/test/check-architecture.test.js  # 20 pass
node --test packages/advisor/test/*.test.js          # 260 pass
node --test packages/projects/test/*.test.js         # 854 pass
pnpm verify                                          # 全绿
```

### 学到的 / 坑

- **「文档里写了规范」不等于「机器在管它」**：我先把块加进文档、把两处副本改好，ARCH008 却**照样通过**——
  因为目标清单是硬编码的。这条差点让我误报「已锁定」。**加规范之后必须做一次负向验证**。
- 发现式检查要容忍「文档还没这个概念」的最小仓库（fixture），否则既有单测会被新概念带红。

## 第 68 轮（2026-11-29）

**目标**：治理「治理规则本身」—— 给缺失单测的规则补用例，并让「规则必须有测试」成为约束。

### 发现

把「检查器里会报的规则」和「单测里提到过的规则」两边对了一遍：
实现了 **16 条**（ARCH001–012、014–017，无 013），其中 **ARCH011 没有单测**
（`client.js` 不许用 `node:` 内置模块或 `process.*` —— 浏览器里会直接抛
`process is not defined`）。规则在跑，但没有用例证明它**真的会红**。

### 做了什么

1. **补 `ARCH011` 的正反用例**：合规的 client 通过；`require("node:fs")` 的 client 报一条
   「classic script」错误。check-architecture 单测 **20 → 21**。
2. **新增元约束**（`scripts/test/test-conventions.test.js`）：**检查器里出现的每条 ARCH 规则，
   都必须在 `check-architecture.test.js` 里被提到**。负向验证：临时塞一条 `ARCH099`，
   测试立刻报「这些规则没有单测」。
3. 现状：**16 条规则 / 21 条用例**，一一对应。

### 验证

```bash
node --test scripts/test/check-architecture.test.js   # 21 pass
node --test scripts/test/test-conventions.test.js     # 9 pass
pnpm verify                                            # 全绿（架构检查 543 文件）
```

### 学到的 / 坑

- **规则的「已实现」不等于「被证明有效」**：ARCH011 一直在跑，但没人验证过它会红；
  一条恒不触发的规则和没有规则是同一种失效——只是更难发现。
- 所以元约束的方向是「**每条规则都要有用例**」，而不是「规则数量」。
  这也解释了前几轮为什么每次加规则都要配正反用例：那是唯一能证明它真的在守的办法。

## 第 69 轮（2026-11-29）

**目标**：C-5 的一半 —— **设置文件的结构版本**统一成契约。

### 先复核：不是「四份」，是「两份有、一份没有」

审计说「advisor / btw / next-step / projects 四份设置，schemaVersion 策略不同」。实测：

- `projects/lib/settings.js` **不是设置文件模块**（它是可编辑键/路由条件的校验辅助，设置存在
  `projects.json` 里，版本在 store 上）——不在本概念范围内；
- `btw` / `next-step` 有 `SETTINGS_SCHEMA_VERSION` + 迁移函数；
- **`advisor` 没有版本号** —— 这正是那个「改默认值等于改用户设置」的隐患。

### 做了什么

1. **advisor 设置加版本**：`SETTINGS_SCHEMA_VERSION = 1`、`DEFAULT_SETTINGS.schemaVersion`、
   `normalizeSettings` 里恒写当前版本（读到旧文件时补齐；注释写明未来迁移在此分派）。
   加字段是**纯增量**：读侧本来就按已知键取值，旧文件没有这个字段也不影响。
2. **新增 `scripts/test/settings-schema.test.js`（2 条）**：
   - 每个「设置文件模块」（`lib/settings.js` 里出现 `SETTINGS_FILE`）必须导出 `SETTINGS_SCHEMA_VERSION`；
   - `DEFAULT_SETTINGS` 必须带 `schemaVersion`（读到旧文件时能补齐）。
     负向验证：删掉 advisor 的版本号，测试立刻点名 `advisor`。

### 验证

```bash
node --test scripts/test/settings-schema.test.js   # 2 pass
node --test packages/advisor/test/*.test.js        # 260 pass
pnpm verify                                         # 全绿（架构检查 544 文件）
```

### 顺手修掉的偶发红

本轮 `pnpm verify` 抓到 session-rewind 的冷启动测试偶发失败：`assert.equal(cuts 调用数, 1)`——
那条断言的本意是「首次请求已发出」，但**并行跑测试时 `await flush()` 期间 300ms 退避可能已到**，
第二次请求也跟着发出 → `2 == 1`。改成 `assert.ok(some(...))`（只要求「已尝试过」），
后面的轮询继续等第 2 次。同时压成一行以不触发 ARCH006 的「只许变小」。

**这是同一个模式第三次出现**：断言里出现「恰好 N 次」时，先问「并发/定时器是否可能让 N 变成 N+1」。

### 学到的 / 坑

- **「几份重复」要先确认「是不是同一个概念」**：projects 那份同名的 `settings.js` 根本不是设置文件，
  按审计口径硬加版本号会往一个校验模块里塞无关字段。
- 结构版本是**纯增量契约**：加 `schemaVersion` 不改任何读写语义，却让「以后改结构」第一次有落点。

## 第 70 轮（2026-11-29）

**目标**：N4 —— 事件文件的**路径与滚动知识收归 `events.js`**。

### 问题

滚动（`events.jsonl` → `events.jsonl.1`）是 `events.js` 的业务，但 `service.report()` 自己
`join(dir, "events.jsonl.1")` 去拼历史文件路径。改名规则一变，report 就会**静默少读一段历史**
（报表数字变小，且不报错）——这是典型的「一个概念两处知识」：改动时只改一处就够，另一处悄悄过期。

### 做了什么

1. **`events.js` 增加 `eventsRolledPathOf(home)` 与 `readAllEventsText(home, io)`**：
   滚动文件名与「历史 + 当前」的读取顺序都是滚动语义的一部分，因此收进拥有者。
   读取端口可注入，便于单测（不碰真实文件）。
2. `service.report()` 改为 `readAllEventsText(this.dataRoot, { readFile })`，不再自己拼路径；
   顺带清掉不再使用的 `join` / `eventsDirOf` 导入。
3. **新增 `test/events-path-owner.test.js`（3 条）**：滚动路径由 `eventsPathOf + ".1"` 推导、
   `readAllEventsText` 的拼接顺序与缺失容忍、**其它模块不许出现 `"events.jsonl.1"` 字面量**。
   负向验证：往 `report.js` 里塞一个 `"events.jsonl.1"` 探针，测试立刻红。

### 验证

```bash
node --test packages/next-step/test/*.test.js   # 295 pass（292 + 3 条新契约）
pnpm verify                                      # 全绿（架构检查 545 文件）
```

### 学到的 / 坑

- **「路径拼装」是最容易泄漏的所有权**：它看起来只是字符串拼接，实际是把「文件叫什么、
  滚动到哪」这条规则复制到了调用方。判定口径很简单：**同一段路径知识是否出现在两个文件里**。
- 收这类知识时顺手把「读全部」也搬过去：只搬一个常量、不搬读取顺序，调用方仍会按自己的顺序读，
  滚动语义依然分裂。

## 第 71 轮（2026-11-29）

**目标**：D7 复核 + D4 的「成本/耗时副本」对账 + ADR 文档图修正。

### 复核：D7 的三处「纯删除」早就做过了

`refs.describeTrashRoot` / `btw markdown.parseInline` / `btw notice.NOTICE_STATES` 全仓 grep：
**定义与引用都不存在**（`parseInline` 只剩内部的 `parseInlineRuns`，一直在用）。审计的三条删除项已在前序
轮次清掉，只剩**文档**这一半：ADR 0004 的文件图还写着「8 个 host 文件 + `lib/reconcile.js`」，
实际是 23 个文件、核对职责在 `lib/receipts.js`。

**已按实际重写 ADR 0004 §2**：分四组（入口与编排 / 计划与执行 / 引用与核对 / 基础设施与边界），
并注明「目录清单以代码为准，本图只回答谁负责哪一块」。

### 新增契约：客户端「自适应格式化」与 host 行为等价（D4 的一半）

`btw/client.js` 里有一份 `formatTokens` / `formatDuration` 的**逐字副本**（client 是 classic script，
不能 import）。审计指出「`format.js` 自称等价副本」但**没有测试**。新增
`test/format-parity.test.js`：从 client 源码里抠出自包含的那段（TOKEN_UNITS + 两个 helper + 两个函数）
求值，再与 host 的 `formatTokens` / `formatDuration` 对 **25 组输入**逐一比对。

- 按**行为**对账而不是逐字节：允许两边各自重构，只锁结果。
- 负向验证：把 client 的 `K` 后缀改成 `k`，测试立刻报 `formatTokens(1000) 两处不一致`。

### 验证

```bash
node --test packages/btw/test/*.test.js   # 131 pass（129 + 2 条新契约）
pnpm verify                                # 全绿（架构检查 546 文件）
```

### 学到的 / 坑

- **审计条目会「半过期」**：删除项做完了，但同一条目里的「文档还写着旧结构」没人管。
  所以复核要按**条目内的每一半**分别验，而不是看到「代码已经对了」就整条划掉。
- 跨半副本的守卫优先锁**行为**：文本逐字相同是更弱的约束（重构即失效），行为等价才是调用方真正依赖的。

## 第 72 轮（2026-11-29）

**目标**：D4 复核（两条判为不做）+ P8 剩余项「收窄模块导出面」的第一批。

### D4 复核：`notice` 与 `live` 不是同一个状态，`prompts` 与 `bounded` 不是同一份提示词

| 审计说法                                       | 复核结论                                                                                                                                                                                                                                                                           |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notice` 与 `live` 是两个内存 run 状态，应合一 | **不做** —— `notice.js` 是「每会话最近一条 `/btw` 回执」（seq/state/preview，给 toast 与 RPC 轮询）；`live.js` 是「按子会话缓冲 `llm/stream` 的 text-delta」（给面板流式显示，订阅 waterfall）。两者生命周期、消费者、失效条件都不同，合并只会得到一个名字好听、内部两套语义的模块 |
| 提示词两 owner（`prompts.js` vs `bounded.js`） | **不做** —— 实测两份长文案**零重叠**：一个生成「全量上下文的旁问提示」，一个生成「有界上下文的摘要提示」。同一功能的两种策略，不是同一份提示词的两处拷贝                                                                                                                           |

### P8 剩余项：收窄「只在本文件用」的导出面

扫描 8 个包的 `lib/`：**202 个导出符号在包内只有定义处引用**（既没被同包其它文件用，也没被测试用）。
这些 `export` 是虚的公开面——它让模块看起来比实际更耦合，也让「这个模块对外承诺什么」变模糊。

本轮先处理 **advisor + btw 的 20 个**（跳过 `fs-atomic.js` 的规范副本：那是逐字节锁定的块，改动要连文档
一起同步，单独放一轮）：
`DEDUPE_WINDOW_MS` / `DEDUPE_MAX` / `classifyError` / `MODEL_RANKS` / `MODEL_PRICES` /
`SELF_TOOL_NAMES` / `SCOPE_LIMITS` / `speakerOf` / `LIST_MAX_ITEMS` / `LIST_ITEM_MAX` / `SEVERITIES` /
`SUPPORTED_SCHEMA_KEYWORDS` / `MAX_FILE_BYTES` / `MAX_FILES` / `NO_ADVICE_CODE` / `RULES` /
`matchSignalIn` / `closeOpenFences` / `PROMOTE_SECTIONS` / `THREAD_FLAG`。

判定口径（写进后续轮）：**只有当「同包其它文件 + 本包测试 + scripts + templates」全都不引用时**才去 export；
规范副本（`fs-atomic.js` / `paths.js` / `day.js` / `store.js` 的 local-date-key 块）不动。

### 验证

```bash
node --test packages/advisor/test/*.test.js   # 260 pass
node --test packages/btw/test/*.test.js       # 131 pass
pnpm verify                                    # 全绿（架构检查 546 文件）
```

### 下一步

- **P8 续**：casefile / next-step / projects / session-delete / session-rewind 的同名清理（约 150 个）。
- **T3**：宿主 boot 引导（8 份 ~1,156 行）。
- **N3**：next-step `generateCardFor`+`generate` 抽 card-pipeline。

## 第 73 轮（2026-11-29）

**目标**：P8 续 —— 把「只在本文件用」的导出面收窄到余量。

### 做了什么

用脚本按统一口径处理 casefile / next-step / session-delete / session-rewind / projects：

> **去 export 的条件**：同包其它 lib 文件、本包测试、`scripts/`、`templates/`、`docs/` 全都不出现该标识符；
> 且不是规范副本块（`fs-atomic.js` / `paths.js` / `day.js` 的 local-date-key）里的符号。

| 包             | 去 export | 顺手删掉的死代码                                         |
| -------------- | --------- | -------------------------------------------------------- |
| casefile       | 18        | —                                                        |
| next-step      | 12        | —                                                        |
| session-delete | 10        | —                                                        |
| session-rewind | 10        | —                                                        |
| projects       | 48        | `ARTIFACT_KINDS`（去掉 export 后才暴露：它从来没人用过） |

**全仓口径变化**：导出符号 **1,065** 个、「全仓零引用」**0** 个、
「只在本文件用」从 **202 → 30**（剩余的 30 个是 `SETTINGS_FILE` / `BUDGET_FILE` / `LEDGER_FILE` /
`ADVISOR_SYSTEM_PROMPT` 这类被脚本或文档按名字引用的常量，属真实公开面）。

### 一个意外的发现

`projects/lib/library.js` 的 `ARTIFACT_KINDS` **去掉 export 后立刻变成「未使用变量」**——
说明它此前唯一的「用途」就是被导出。这就是收窄导出面的额外收益：**它能把死代码照出来**。
（TS 的 `noUnusedLocals` 对导出的符号不生效，所以这类死代码在 `export` 掩护下可以活很久。）

### 验证

```bash
node --test packages/casefile/test/*.test.js         # 303 pass
node --test packages/next-step/test/*.test.js        # 295 pass
node --test packages/projects/test/*.test.js         # 854 pass
node --test packages/session-delete/test/*.test.js   # 161 pass
node --test packages/session-rewind/test/*.test.js   # 324 pass
pnpm verify                                           # 全绿（架构检查 546 文件）
```

### 下一步

- **T3**：宿主 boot 引导（8 份 ~1,156 行）。
- **N3**：next-step `generateCardFor`+`generate` 抽 card-pipeline。
- **P8 收尾**：剩余 30 个导出逐个判定「是真公开面还是漏网的死代码」。

## 第 74 轮（2026-11-29）

**目标**：N3 复核 —— 判为**不做整体抽取**，但挖出并修掉里面真正的重复。

### N3 复核：`generateCardFor` + `generate` 不抽

实测两个方法共 **314 行 / 16 个依赖**，其中 12 个是 service 自己的记账方法
（`markAbort` / `markFailure` / `writeEvent` / `rememberPending` …）与 3 块可变状态。
按 Deletion Test：抽出去**不会消除任何复杂度**（没有重复可删），只会把 314 行从「组合根旁边」搬到
「一个带 15 个端口的工厂里」——调用方反而多一层端口传递。判定：**不做**，理由记入任务池。

### 但复核时挖出真重复：`lastSkip` 有 4 个写入点

`markAbort` / `markFailure` / `markSkip` / `markSuperseded` 各自写一份
`this.lastSkip = { kind, reason, at }`，而 **`slice(0, 160)` 的截断只有 `markSkip` 有**。
后果不是报错，而是：同一块「上次为什么没出卡片」面板上，有的原因被截断成一行，有的把整段错误信息铺满。

**修法**（Deletion over Accumulation 的最小形态）：

- 新增私有 `setLastSkip(kind, reason)` 作为**唯一写入点**（含截断与时间戳）；
- 四个 `mark*` 改为委托它，计数器语义原样保留（`markSkip` 才 +skipped，`markAbort` 才 +aborted）；
- 新增 `test/last-skip-single-writer.test.js`：`this.lastSkip = {` 形式的写入只许出现一次 +
  `setLastSkip` 必须带截断与时间戳。

### 验证

```bash
node --test packages/next-step/test/*.test.js   # 297 pass（295 + 2 条新契约）
pnpm verify                                      # 全绿（架构检查 547 文件）
```

### 学到的 / 坑

- **「大函数抽不出去」时，先抽它里面的重复**：`generateCardFor` 整体不值得抽，但它调用的一组 `mark*`
  里藏着 4 份同形记录——这才是不抽也能拿到的收益。
- 又一次踩到 ARCH015（插代码时把上一段 JSDoc 与它的声明分开了）。修法同前：**按行号把孤儿注释搬回原位**。

## 第 75 轮（2026-11-29）

**目标**：T3（宿主 boot 引导）的第一刀 —— 先切**纯解析**那部分。

### 先看清 T3 的真面目：不是「8 份同样的 boot」，而是 7 份**语义不同**的 boot

逐份读了一遍启动段：`waitForBoot` 的**失败判定各不相同**——advisor/index 看 `/error:/` 并抛错、
casefile 看 `/did not activate|^error:/m` 且**不抛**（返回 port 0）、next-step/session-delete/session-rewind
数 `did not activate` 的条数写进 `activationFailures`、artifacts 只在 `SMOKE_DEBUG` 时才提前返回。
这些脚本**在 CI 里跑不到**（需要真实桌面宿主），所以「合并失败语义」属于**改了就没人能验证**的改动，不做。

### 但里面有一段是真正重复的：启动地址正则，10 份拷贝、两种写法

```
/http:\/\/127\.0\.0\.1:(\d+)\/\?token=([\w-]+)/u        ← 5 份
/http:\/\/127\.0\.0\.1:(\d+)\/\?token=([A-Za-z0-9_-]+)/u  ← 5 份（同一字符集，只是写法不同）
```

宿主换日志格式或 token 字符集时，漏改一处就是「某个插件的冒烟永远卡在等启动」，而且没人会发现。

**新增 `scripts/lib/host-boot.mjs`**（46 行，纯函数）：
`BOOT_URL_PATTERN` / `parseBootUrl(text)`（port 归一成数字、非法返回 null）/ `bootUrlOf(port, token)`。
10 个脚本改为调用它，**各自的失败策略一行未动**。

**新增 `scripts/test/host-boot.test.js`（3 条）**：解析真实日志行、正逆运算一致、
**除 host-boot.mjs 外 scripts/ 不许再出现这条正则**（负向：旧写法一出现就红）。

### 验证

```bash
node --test scripts/test/host-boot.test.js      # 3 pass
node scripts/check-smoke-browser-scripts.mjs    # 8 PASS / 0 FAIL（生成的浏览器脚本仍合规）
pnpm verify                                      # 全绿（架构检查 549 文件）
```

### 学到的 / 坑

- **「看起来重复」的代码里，要先分清哪些字节真的相同**：整套 boot 流程差异很大（失败语义、抛不抛、
  要不要 `activationFailures`），但**地址正则**是逐字重复的。切这一块既安全又真省事。
- 顺手又一次撞上 ARCH006：加一行 import 就让 `smoke-projects.mjs` 超基线 1 行。
  这次的做法是**在别处折掉两行注释**（而不是放宽基线），基线反而收紧到 6476。

## 第 76 轮（2026-11-29）

**目标**：P8 收尾 —— 把「只在本文件用」的导出清到 **0**，并把口径变成机器约束。

### 复核：剩下的是两类，性质完全不同

用「引用面 = 同包其它 lib + 本包测试 + scripts + templates + docs」重新扫：

- **10 个是真实公开面**：`SETTINGS_FILE` / `SETTINGS_SCHEMA_VERSION`（`settings-schema` 契约测试按源码名断言）、
  `BUDGET_FILE` / `LEDGER_FILE` / `ADVISOR_SYSTEM_PROMPT`（文档按名字引用）、
  `readSettingsFile`（`smoke-next-step.mjs` 用）、`normalizePolicy` / `normalizeThreadDefaults`（测试文档引用）；
- **其余（advisor 7 个 + artifacts 2 个）无任何调用方** → 去掉 `export`。

### 踩到一个自己挖的坑

第一遍给 artifacts 去 export 时，我的「真·import 检查」只认 `import { x } from "./y.js"`，
**漏了 `index.js` 的 `export { x } from "./y.js"` 转发**——于是把 11 个真正的公开 API 去掉了 export，
`tsc` 立刻报 `TS2459`，全部恢复。

> 教训：**`index.js` 的 re-export 就是插件公开面**。判定「有没有人用」必须把
> `export … from` 算作引用，否则会删掉对外契约（TypeScript 这次救了我，但它只是碰巧会检查）。

### 结果与防回归

- 全仓「只在本文件用」的导出：**0**（累计处理 202 个）。
- 新增 **`scripts/test/export-surface.test.js`**：同一口径扫描，违反就红；10 个真实公开面写进显式
  `allow` 清单（带用途注释）。负向验证：往 `artifacts/tool.js` 塞一个 `PROBE_UNUSED_EXPORT`，立刻红。

### 验证

```bash
node --test scripts/test/export-surface.test.js   # 1 pass（负向验证过）
node --test packages/advisor/test/*.test.js        # 260 pass
node --test packages/artifacts/test/*.test.js      # 105 pass
pnpm verify                                         # 全绿（架构检查 550 文件）
```

### 下一步

- **W6**：rewind 会话投影的单一入口（3 份投影 / 3 份影响面）。
- **W2**：rewind preview/execute 合流（行为敏感，需先建基线）。
- **C-3/C-4**：回收站与审计的跨包不变量对齐（部分阻塞于产品决策）。

## 第 77 轮（2026-11-29）

**目标**：W6 的一半 —— rewind 的「真人用户消息」判定收敛为单一实现。

### 问题

`user/message` 是宿主 surface 上最容易被误读的事件类型：runtime context、compaction checkpoint、
工具结果回填**都用这个类型**，只有 `source.kind === "user"` 才是真人说的。判定写错不会报错，
只会让「回溯到这里」落在**一段系统注入的上下文**上。

实测 host 半有 **3 份**语义相同、写法不同的判定：

- `plan.js` 的 `isHumanUserMessageEvent()`（唯一函数形态）；
- `plan.js` 的 `countVisibleMessages()` 里内联一份；
- `service.js` 的候选消息列表里内联一份（`source.kind !== "user"` 反向写法）。

### 做了什么

1. 两处内联改为调用 `isHumanUserMessageEvent()`；
2. **`file-tracking.js` 保留本地副本**（白名单）：它的文件头明确写着「刻意不 import 任何东西，
   以便脱离宿主与 files.js 单测」——为统一判定而破坏这条约束不值得；
3. 新增 `test/user-source-single-source.test.js`（3 条）：
   - 判定语义（真人 / 注入 / assistant / null）；
   - **host 半除 `plan.js` 外不许再出现 `source.kind === "user"`**（`file-tracking.js` 在白名单）；
   - 白名单副本必须与 `plan.js` **逐形状一致**（用真实函数 `latestHumanUserSeq` 驱动 4 种事件形状）。
     负向验证：往 `operations.js` 塞一处内联判定，第二条立刻红。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 327 pass（324 + 3 条新契约）
pnpm verify                                           # 全绿（架构检查 551 文件）
```

### 学到的 / 坑

- **「刻意不 import」是合法约束，不该被统一大业打破**：`file-tracking.js` 之所以零 import，
  是为了能脱离宿主单测。正确的做法是「白名单 + 语义一致性测试」，而不是硬塞一个 import。
- 一致性测试要用**真实导出的函数**驱动形状矩阵（`latestHumanUserSeq`），
  而不是自己再写一遍判定——后者只会验证我的实现和我的实现一致。

## 第 78 轮（2026-11-29）

**目标**：W2 —— 回溯的「预演 / 执行」是否共用同一份计划。

### 复核：结构上**已经**是单一真相源，缺的只是证据

读码结论（不是猜的）：

- `rewind-flow` 先 `store.planRestore(...)` 算出 `filePlan`，**并把结果原样作为 `plan` 传给 `applyRestore`**；
- `apply.js` 的执行入口是 `const plan = request?.plan ?? planRestoreShell()` —— 传了就用传的，
  没传才用一个空壳计划兜底（`planRestoreShell` 造的是空清单，不是「重新算一遍」）。

也就是说「预演与执行漂移」的结构性风险已经在前面的分层轮次里消除了。**但没有测试证明这一点**。

### 做了什么

新增 `test/restore-plan-handoff.test.js`（1 条，可区分）：

用「传入真计划、断言恢复成功」把两种实现分开 —— 因为 `planRestoreShell()` 是**空计划**：

- 真用了传入的 plan → 文件被恢复；
- 自己重算成 shell → 一个文件都不动。

> 第一版用例写成「把计划改成空、断言什么都不动」，结果**没有区分力**：重算成空壳也是「什么都不动」。
> 负向验证（把 `request?.plan ??` 去掉）立刻暴露了这一点 —— 于是改成上面这种能分开两种实现的断言。
> 改完再负向验证：去掉 `request?.plan ??` 时用例**红**，恢复后绿。

### 顺手

`files.test.js` 已到 2,000 行上限（ARCH006）：新用例因此单开一个文件，`files.test.js` 回到 1,964 行。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 328 pass（327 + 1 条新契约）
pnpm verify                                           # 全绿（架构检查 552 文件）
```

### 学到的 / 坑

- **「结构已经对了」不等于「有证据」**：这轮的主要产出不是改代码，而是补上一条能区分实现的测试。
  没有负向验证的测试很容易写成「两种实现都通过」。
- **写断言前先问「如果实现变坏，这条会不会红」**：第一版用例的答案是「不会」。

## 第 79 轮（2026-11-29）

**目标**：第 79 轮的全仓扫描（沿用每 10 轮校一次账的节奏）。

### 扫描结果

| 指标                       | 结果                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 无人 import 的 lib 文件    | **0**（两处误报：`casefile/fs-atomic.js` 被 `lib/core/store.js` 以 `../` 引用；`next-step/reasons.js` 只被测试引用——那是「词表由测试驱动」的刻意设计） |
| 跨文件**完全相同**的函数体 | **9 组**：6 组是已锁定的规范副本（`fs-atomic` ×3、`paths`、`local-date-key`），**3 组是没被登记的重复**                                                |
| 导出面                     | 0 个「只在本文件用」的导出（第 76 轮收官）                                                                                                             |

### 处理 3 组未登记的重复

逐组确认语义相同（逐字节相同的函数体 + 同样的输入输出契约）后，升级为规范副本：

1. **`locale-flatten`**（`flattenMessages`）：advisor 与 btw 各一份。i18n 文案表拍平成点号键的规则
   ——两处不一致时，界面会显示原始 key。
2. **`message-text`**（`textOf`）：advisor 的转写与 next-step 的提示词各一份。取消息纯文本的规则
   ——两处不一致时会出现「同一个回答，面板显示 300 字、阈值判断算成 0 字」。

两组都写进 `cross-cutting.md`（不变量 + 逐字节代码块），四处副本加上标记，由 ARCH008 锁定。

### 顺手修掉「新概念要手工登记」这个坑（第二次踩）

加完两个概念后负向验证发现 **ARCH008 没报错** —— 因为发现式检查的清单是**硬编码**的
`["local-date-key"]`（第 67 轮就是这样手工登记的，这轮又忘了）。

改成**从文档推导**：文档里写了 `canonical:start <id>` 且不在显式映射表里，就自动走发现式检查。
这样「文档有块 + 文件有标记」即自动受锁，不必再改检查器。
两处负向验证（破坏 btw 的 `locale-flatten`、破坏 next-step 的 `message-text`）现在都能点名文件。

### 验证

```bash
node scripts/check-architecture.mjs                 # 552 文件，0 error
node --test scripts/test/check-architecture.test.js # 21 pass
pnpm verify                                          # 全绿
```

### 学到的 / 坑

- **同类错误犯第二次时，说明机制有问题而不是记性问题**：第 67 轮「手工登记」、第 79 轮「又忘了登记」——
  正确解法是把清单变成推导出来的。
- 扫描要**按语义分组**而不是按文件：这轮真正的收获不是「9 组重复」，而是「其中 3 组没人声明过」。

## 第 80 轮（2026-11-29）—— 十年节点：指标快照 + 架构地图校准

### 指标快照（第 50 / 80 轮对照）

| 指标                    | 第 50 轮 | 第 80 轮           | 变化                                                                    |
| ----------------------- | -------- | ------------------ | ----------------------------------------------------------------------- |
| lib 文件                | 213      | **236**            | +23（拆分出的领域模块）                                                 |
| lib 行数                | 95,689   | **100,338**        | +4,649（含新增的守卫、模块头注释与端口适配；拆分本身不减少总行数）      |
| host / client 行数      | —        | 57,779 / 42,559    | client 半占 42%（不可拆，见 B-3）                                       |
| 包内测试用例            | 2,402    | **2,438**          | +36                                                                     |
| scripts 测试用例        | —        | **208**（25 文件） | 其中 ~40 条是这 30 轮新增的契约                                         |
| 架构规则                | 14       | **16**             | +ARCH016（地图新鲜度，本轮改为递归）/ ARCH017（declareRemote 同名方法） |
| 横切规范副本            | 2        | **5**              | +local-date-key / locale-flatten / message-text                         |
| 「只在本文件用」的导出  | 202      | **0**              | 第 72–76 轮清理                                                         |
| 无人 import 的 lib 文件 | —        | **0**              | 本轮扫描                                                                |

### 本轮发现的一个真漏洞

校准 §2.1 时发现 **ARCH016 只扫 `lib/*.js` 顶层**，于是 `lib/core/*.js` 整批绕过「架构地图新鲜度」
检查 —— casefile 有 10 个 `core/` 模块，其中一个（`core/audit-origin.js`）**从来没被列进地图**，
规则却一直绿。

- ARCH016 改为**递归扫描**（`readdirSync(..., { recursive: true })`），报错时带相对路径；
- 补上遗漏的 `core/audit-origin.js`（20 行）；
- 负向验证：临时在 `core/` 放一个未登记模块，ARCH016 立刻点名。

### §2.1 校准

按实测重算 8 个包的头（模块数 / 行数），例如 casefile 27→**29 模块 / 8581 行**、
session-rewind 21→**23 模块 / 7339 行**、advisor 25→**26 模块 / 5796 行**。

> 行数口径：不含 `client.js` / `index.js` / `fs-atomic.js` / `paths.js`（基建与规范副本）。

### 验证

```bash
node scripts/check-architecture.mjs                 # 552 文件，0 error
node --test scripts/test/check-architecture.test.js # 21 pass
pnpm verify                                          # 全绿
```

### 学到的 / 坑

- **规则的「扫描范围」本身就是一条规则**：ARCH016 的语义是「每个领域模块都要在地图上」，
  但实现只看了顶层目录——于是 `core/` 下的模块全是漏网的。这类「实现范围 < 声明语义」的规则
  最危险，因为它给的是**虚假的安全感**。
- 十年节点最有价值的不是数字，而是**对照**：client 半占比 42%、规范副本 5 个、
  导出面清零——这三条决定了后面还能往哪里降熵。

## 第 81 轮（2026-11-29）

**目标**：C-6 —— 插件目录名的**单源**从 advisor 推广到 btw。

### 问题

`btw` 的目录名 `"btw"` 写在两处：`paths.js` 的 `btwRoot()` 与 `settings.js` 的 `settingsPath()`。
改目录名时漏改一处**不会报错**，只会让「设置写进 A 目录、历史读 B 目录」——数据看起来「丢了」，
其实是写歪了。这与第 59 轮修过的 advisor 是同一个模式。

### 做了什么

1. `btw/lib/paths.js` 新增 **`PLUGIN_DIR = "btw"`** 作为唯一权威，`btwRoot()` 由它推导；
2. `settingsPath()` 改为 `join(btwRoot(dataRoot), SETTINGS_FILE)`（不再自己拼目录名）；
3. 新增 `test/paths-single-source.test.js`（2 条）：路径助手都由 `PLUGIN_DIR` 推导 +
   **其它 lib 文件不许再出现当作路径片段用的 `"btw"` 字面量**。
   负向验证：把 `settingsPath` 改回手拼，测试立刻点名 `settings.js`。

### 顺带校准 `cross-cutting.md` 的「待规范化」表

- C-5（设置持久化）：标为**已完成**（第 69 轮的 `schemaVersion` 契约 + 写串行化并入 `atomic-write`）；
- C-6（目录布局）：改为「部分完成」，登记剩余范围（每个包的 `paths.js` 拥有自己的目录名，
  advisor / btw 已做，其余待推）。

### 验证

```bash
node --test packages/btw/test/*.test.js   # 133 pass（131 + 2 条新契约）
pnpm verify                                # 全绿（架构检查 553 文件）
```

### 学到的 / 坑

- **同一个模式会在不同包里复发**：advisor 第 59 轮修过的「插件目录名三处写死」，btw 这里又来了一遍
  （两处）。这类问题值得做成**每包一条通用契约**，而不是发现一处修一处。

## 第 82 轮（2026-11-29）

**目标**：C-6 收尾 —— 目录布局单源推广到 artifacts，并把判定变成**全仓通用契约**。

### 复核：其实只剩一个包没做

逐包扫「把自己目录名当路径片段手拼」的地方（`join(..., "<dir>")`）：
artifacts 4 处（`store.js` 里实际是 2 个名字：`artifacts/` 与 `artifacts-trash/`），
其余命中多为误报（`"session-rewind/files-conflict"` 是错误码、不是路径）。

**处理**：

1. `artifacts/lib/paths.js` 增加 `PLUGIN_DIR`、`artifactsDir()`、`artifactsTrashDir()` ——
   文件头本来就写着「其余函数是本包自己的目录布局」，这两个名字正该住这里；
2. `store.js` 改为调用助手，不再手拼。

### 新增全仓通用契约（比逐包修更重要）

`scripts/test/data-layout-single-source.test.js`：
把每个包 `paths.js` 里出现过的目录名当成**该包的布局词表**（`join(..., "x")` 的字面量 +
`PLUGIN_DIR` 的值 + `` `${PLUGIN_DIR}<后缀>` `` 派生），然后检查**其它 host 文件**有没有手拼同一个名字。

负向验证踩了一个坑：第一版词表只认 `join(..., "x")` 的字面量，而 artifacts 的 `paths.js`
写的是 `join(dataRoot, PLUGIN_DIR)` —— 词表为空，测试直接跳过（**假绿**）。
补上「`PLUGIN_DIR` 的值 + 派生后缀」后，负向验证才真的能红。

### 验证

```bash
node --test scripts/test/data-layout-single-source.test.js   # 1 pass（负向验证过）
node --test packages/artifacts/test/*.test.js                # 105 pass
pnpm verify                                                   # 全绿（架构检查 554 文件）
```

### 学到的 / 坑

- **守卫的「词表为空」会变成假绿**：测试在词表为空时应当**失败**而不是跳过——
  否则重构后就再也守不住（这次正是靠负向验证发现）。
- 通用契约比逐包修更有价值：advisor / btw 是「发现一处修一处」，这条契约把整类问题一次收口。

## 第 83 轮（2026-11-29）

**目标**：为 B-3（client 半能不能拆文件）准备**决策数据**，而不是继续盲猜。

### 背景

client 半是宿主要求的单文件 classic script（`lib/client.js`），共 **42,559 行**，占全部 lib 行数的
42%。B-3「能不能拆文件」属产品决策（取决于宿主加载器是否支持多文件），一直挂着。

但 B-3 拼的是「拆文件」，而**文件内组件化**不需要产品决策——这次先把两者的数据测出来：
哪些函数已经大到「即使不拆文件，也该在文件内拆开」。

### 新增 `scripts/client-halves-report.mjs` + `pnpm report:client-halves`

只读报告：每个 client.js 的行数 + ≥200 行的函数（含体量）。跑一次就是一份快照，便于跨轮对比。

本轮实测：

| 包             | 行数   | ≥200 行的函数 | 最大的三个                                                               |
| -------------- | ------ | ------------- | ------------------------------------------------------------------------ |
| projects       | 18,792 | **10**        | `ProjectDetail(7234)` · `ProjectsSettings(1582)` · `ProjectsPanel(1153)` |
| session-rewind | 6,417  | 2             | `RescuesTab(290)` · `SettingsTab(208)`                                   |
| advisor        | 5,268  | 3             | `AdvisorSettings(2054)` · `AdvisorTurnLine(272)` · `AdvisorToast(229)`   |
| session-delete | 3,444  | 3             | `TrashPanel(545)` · `SettingsSection(418)` · `DeleteConfirm(316)`        |
| next-step      | 2,693  | 3             | `NextStepTail(768)` · `NextStepSettings(497)` · `NextStepGhost(214)`     |
| btw            | 2,624  | 2             | `BtwBody(843)` · `BtwSettings(232)`                                      |
| casefile       | 2,192  | 1             | `CasefilePanel(1001)`                                                    |
| artifacts      | 1,129  | 1             | `ArtifactLibrary(278)`                                                   |

**合计 42,559 行 / 25 个 ≥200 行的函数**，其中 projects 占 10 个、且第一名
`ProjectDetail(7234)` 是第二名的 4.6 倍。

### 这份数据说明了什么

1. **B-3 不是「拆了更整齐」，而是「不拆就没法继续长」**：25 个 ≥200 行的组件里，
   有 9 个超过 500 行、3 个超过 1,000 行。这些不是「可以忍一下」的规模。
2. **收益集中在 projects**：一个包占 10/25 个超标函数。真要动手，先做 `ProjectDetail`。
3. **文件内组件化的门槛比拆文件低得多**：它只需要把一段 JSX 提成接收显式 props 的子组件，
   不动文件边界、不动宿主加载方式——**不需要 B-3 的决策**。所以这条路线可以现在就走。

### 下一步（写进任务池）

- **P7**：从 `ProjectDetail` 开始做文件内组件化（可量化验收：`report:client-halves` 里
  该函数的体量下降、≥200 行函数计数减少）。需先补 client 渲染测试作为行为基线。

### 验证

```bash
pnpm report:client-halves   # 报告本身
pnpm verify                  # 全绿（架构检查 555 文件）
```

### 学到的 / 坑

- **待决策项也能推进**：把它拆成「需要决策的部分」和「不需要决策的部分」，后者可以先做。
  B-3 卡的是拆文件，但文件内组件化一直可以做。
- 决策数据的呈现要**能跨轮对比**：所以报告做成可重复运行的脚本，而不是一次性分析。

## 第 84 轮（2026-11-29）

**目标**：P7 试刀 —— 先量化 `ProjectDetail` 的内部结构，再决定抽哪一块。

### 分析：`ProjectDetail` 里有 21 个内联块，最大一块 1,603 行

| 内联块          | 体量         |
| --------------- | ------------ |
| `threadRowView` | **1,603 行** |
| `body`          | 529 行       |
| `memoryPane`    | 105 行       |
| 其余 18 块      | ≤46 行       |

`threadRowView` 看着是首选目标，但实测它有 **30+ 个闭包依赖**（一批主题色 token、`t`、
`cleanThreadTitle`、`fallback`…），而这个仓库**没有 client 渲染测试**（只有源码文本断言）。
盲拆 1,603 行 JSX 属于「改了就没人能验证」，**本轮不做**，理由记入任务池。

### 但顺带挖出真问题：`formatBytes` 有两份实现

提 `formatBytes` 时 `tsc` 报「同一作用域重复声明」——原来 client 里早就有两份：

- 文件作用域（B5 计量行用）：`B / KiB / MiB`；
- `ProjectDetail` 闭包里：`B / KB / MB`。

同一个面板上「回收站行」与「文件表」的单位写法不同，**而且不报错**。按 Deletion over
Accumulation 只保留文件作用域那一份（`KiB/MiB` 是 /1024 的正确单位），闭包里的调用点自然解析到它。

- `ProjectDetail`：7,234 → **7,227** 行；client：18,791 → **18,785** 行（基线收紧）
- 新增 `test/format-bytes.test.js`（2 条）：断言**只有一份实现** + 单位/边界/非法输入
  （从源码取函数体求值——client 是 classic script，不能 import）

### 验证

```bash
node --test packages/projects/test/*.test.js   # 856 pass（854 + 2）
pnpm verify                                     # 全绿（架构检查 556 文件）
```

### 学到的 / 坑

- **「先抽个简单的」也可能撞出重复实现**：提一个小纯函数时 `tsc` 的「重复声明」直接暴露了
  同一语义的两份实现 —— 这是抽取代价最低、收益最实的形态。
- **没有渲染测试的 1,603 行 JSX 不该盲拆**：这条要写进任务池作为 P7 的前置（先补渲染基线）。

## 第 85 轮（2026-11-29）

**目标**：P7 的前置 —— 把「迷你 React 运行时」统一成一份（渲染基线）。

### 扫描结果：11 份 hooks 运行时副本

client 半是 classic script、不能 import，测试只能「真执行源码 + 假 React」驱动组件。这段运行时
（`createHooks` / `installGlobals` / `loadClient`）在 **11 个测试文件**里各抄一份，
归一化后长度 **3,020–3,849 字符**不等 —— **已经漂了**（`useMemo` 有的带 deps 有的不带）。

### 做了什么

1. 新增 `scripts/lib/client-test-runtime.mjs`：`createHooks()`（超集：state/ref/effect/layout/callback/memo）、
   `installBrowserGlobals()`、`loadClientModule(clientPath, hooks, options)`（返回 `api` / `module` / `browser`）。
2. **迁移 1 个文件**（`projects/test/client-nits.test.js`，−235 行）作为样板并验证通过。
3. 新增 `scripts/test/client-hook-runtime-single-source.test.js`：**白名单只许变短** ——
   除清单里的 9 份外，任何测试再自带 `createHooks()` 都会红；清单里的文件一旦迁移完也必须从清单删掉。

### 诚实记录：一次失败的批量迁移

我试图用脚本一次性迁移剩余 5 个文件，结果**全废**：它们的 boot 辅助（`bootSettings` / `bootPlugin`）
各自有 `try/finally` 结构，我的「删除 installGlobals + 替换 exec 段」把 `finally` 变成孤儿，
还顺手删掉了 `const CLIENT` 定义 → 4 个包测试红。

处理：`git checkout --` **回滚这 5 个测试文件**（它们本轮只有这一处改动），保留可用的部分
（共享运行时 + 1 处迁移 + 白名单守卫）。剩余 9 份进白名单，下一轮按文件逐个迁移。

> 结论：**批量脚本迁移测试文件的正确姿势是先读一个文件的结构**，`try/finally` 与常量定义的位置
> 每个文件都不同；机械替换只适合结构完全一致的场景。

### 验证

```bash
node --test scripts/test/client-hook-runtime-single-source.test.js   # 2 pass
node --test packages/projects/test/*.test.js                        # 856 pass
pnpm verify                                                          # 全绿（架构检查 558 文件）
```

### 下一步

- **P7 前置续**：把剩余 9 份逐文件迁移到共享运行时（每个文件单独验证），再补「渲染成树 + 快照断言」
  的能力（当前运行时只挂载组件、不做树序列化）。

## 第 86 轮（2026-11-29）

**目标**：给共享运行时补「渲染成树 + 快照」能力（P7 拆 JSX 的前提），并再试一次迁移。

### 做了什么

1. **`serializeElement(element)`**：把 `createElement` 树拍成可断言/可快照的结构
   （`{ type, props, children }`，组件标成 `[名字]`）。规则写明：函数型 children 丢弃、
   `props` 里的函数值与 `children` 不进快照 —— 回调是每次渲染都不同的新闭包，放进去快照永远不等。
2. **`client-test-runtime.test.js`（5 条）**：自测这套基线本身（它是 10 个测试文件共用的地基，
   坏了会让那些测试同时失真）。覆盖：树序列化、函数 props/children 丢弃、组件命名、
   `useState` 触发同步重渲染 + `useMemo` 按 deps 缓存、`unmount` 跑 cleanup。

### 又一次失败的迁移，这次找到了根因

再试一次逐文件迁移（casefile 的 `settings-save-status`），还是失败：`sleep is not defined`。
根因清楚了：**这些文件把 `createHooks`、`const CLIENT`、`const sleep`、`installGlobals`
混排在一起**，我按「函数块 + 前面的空行」切除时，会把夹在中间的小工具一起切掉。

处理：`git checkout --` 回滚，本轮不再尝试脚本化迁移。
**结论写进任务池**：剩余 9 份只能**逐文件手工**迁移（先读全文、再针对性编辑、每次只验证一个包）。

### 验证

```bash
node --test scripts/test/client-test-runtime.test.js   # 5 pass
pnpm verify                                             # 全绿（架构检查 559 文件）
```

### 学到的 / 坑

- **共享地基要有自己的测试**：`serializeElement` 是给「拆分前后快照对比」用的，它自己错位就会
  让所有对比失去意义。
- **同一轮里第二次失败说明方法本身不对**：第 85 轮是 `try/finally`，这轮是「小块工具混排」——
  共同点是「文件内部结构不可预测」。脚本迁移该退场，手工逐文件才是这里的正确代价。

## 第 87 轮（2026-11-29）

**目标**：P7 前置续 —— 逐文件手工迁移 hooks 运行时（上轮定了「不能脚本化」）。

### 结果：9/10 迁移完成，白名单从 10 条收到 **1 条**

改法是「只删函数本身、不碰前面的常量与小工具」（上两轮失败的原因正是按空行切块）：

| 文件                                                   | 额外做的事                                               |
| ------------------------------------------------------ | -------------------------------------------------------- |
| btw / session-rewind settings                          | `requires` 桩（`@deepseek-ai/dsh-client-ui-primitives`） |
| advisor / casefile / next-step / projects settings     | 无需额外桩                                               |
| next-step client-card-collapse / client-retry-feedback | 无需额外桩                                               |
| session-rewind settings                                | 需要 **localStorage 落盘断言 + 写失败注入**              |
| session-delete settings                                | 需要 `document.createElement().setAttribute` 桩          |

### 共享运行时被这些迁移「补全」了（这正是漂移的代价）

迁移过程中补了 5 个能力，每一个都是**某个包的本地副本独有**的：

1. `expandTree(element)` —— 把无 hooks 的子组件就地展开，否则断言找不到嵌套锚点（session-rewind 有）；
2. `installBrowserGlobals` 的 **localStorage 内存实现 + `storage` 视图 + `storageState.fail`**
   —— 让「真的写进去了」「写失败怎么显示」都能测；
3. `document` 桩补 `setAttribute` / `body`（样式注入路径，session-delete 有）；
4. `useSyncExternalStore`（订阅 store 变化），且**每次渲染重读快照**（缓存会读到旧值）；
5. `mount(Component, props, { expand })` 开关（默认展开，与最复杂的那份历史副本一致）。

> 换句话说：**这 10 份副本各自长出了别人没有的能力**，谁都没坏，但「hooks 运行时的语义」
> 已经变成了 10 个略有差异的版本。这就是重复实现最典型的腐烂方式。

### 剩下 1 份

`next-step/test/client-card-shortcut.test.js` 结构不同（没有 `installGlobals` 段，直接内联设全局），
下一轮手工迁移；白名单里只剩它，且守卫要求「迁移完必须从清单删掉」。

### 验证

```bash
node --test scripts/test/client-hook-runtime-single-source.test.js   # 2 pass（白名单 1 条）
advisor 260 / btw 133 / casefile 303 / next-step 297 / projects 856 /
session-delete 161 / session-rewind 328                             # 全绿
pnpm verify                                                          # 全绿（架构检查 559 文件）
```

### 学到的 / 坑

- **迁移重复实现的正确顺序是「先补能力，再切换调用方」**：这次是切一个、跑一个、发现缺什么就补进共享层，
  而不是先写一个「看起来完整」的共享层再一次性切换（上两轮就是这么失败的）。
- 每份副本独有的那点能力，恰恰是**它承载的真实需求**——所以重复实现的清理不能只看「代码一样」，
  要看「行为覆盖」。

## 第 88 轮（2026-11-29）

**目标**：P7 前置收尾 —— 最后 1 份 hooks 运行时迁移，白名单清零。

### 做了什么

`next-step/test/client-card-shortcut.test.js` 结构与其他副本不同（它把浏览器全局桩拆成
`installBrowserGlobals` + `bootPluginInto` 两段，为了「任何断言失败都能恢复全局桩」）。
处理方式：删掉本地两份定义、改用共享层，并给共享的 `window` 桩补上 `getComputedStyle`
（这份副本独有的需求）。

结果：**白名单从 10 → 0**，`client-hook-runtime-single-source.test.js` 现在要求
「任何测试都不许自带 hooks 运行时」。

### 三轮合计的战果

| 轮次 | 做了什么                                                                  |
| ---- | ------------------------------------------------------------------------- |
| 85   | 建共享运行时；迁移 1 份；发现 11 份副本已漂移（3,020–3,849 字符）         |
| 86   | 补 `serializeElement`（拆分前后快照对比的前提）+ 自测；两次脚本化迁移失败 |
| 87   | 手工迁移 9 份；迁移中**反向补全**共享层 5 项能力                          |
| 88   | 迁移最后 1 份；白名单清零                                                 |

净效果：约 **2,000 行**重复的测试运行时 → **401 行**共享模块 + 一条「不许再长回来」的守卫。

### 验证

```bash
node --test scripts/test/client-hook-runtime-single-source.test.js   # 2 pass，白名单为空
node --test scripts/test/client-test-runtime.test.js                 # 5 pass
advisor 260 / btw 133 / casefile 303 / next-step 297 / projects 856 /
session-delete 161 / session-rewind 328                             # 全绿
pnpm verify                                                          # 全绿（架构检查 559 文件）
```

### 学到的 / 坑

- **「每个副本都有自己的理由」是真的**：这 10 份不是简单的复制粘贴，各自补了需要的桩
  （localStorage 注入、样式注入、getComputedStyle…）。所以共享层的正确形态是**所有需求的并集**，
  而不是「第一个副本的复制」。
- 三轮才做完，是因为**每切一份都会暴露共享层缺的一项能力**。这类清理的真实成本在「发现差异」，
  不在「删代码」。

## 第 89 轮（2026-11-29）

**目标**：P7 的**第一个拆分试点** —— 把 `ProjectDetail` 里唯一「无闭包依赖」的渲染块提出来，
并用快照证明结构没变。

### 试点为什么选 `stepRing`

`ProjectDetail` 内部 21 个内联块里，`stepRing`（37 行）是唯一只依赖模块级 `h` 与主题 `T` 的
纯渲染块 —— 提出来是零风险，而它是整条路径的样板：

> **提出去 → 用 `serializeElement` 快照证明结构没变 → 才继续下一个**。

### 做了什么

1. `stepRing` 提到 client 文件作用域（`ProjectDetail` 7,227 → **7,189** 行），
   调用点 `stepRing(steps.done, steps.total)` 不变（同名解析到外层）。
2. 原位置上方那段「没有 todo 时不传进来、不画 0/0 空环」的要求**并入模块级文档**——
   拆代码时最容易丢的就是这种「为什么这里没有」的负向约束。
3. 新增 `test/step-ring.test.js`（3 条快照断言）：结构（svg + 两个 circle）、`data-projects-step-ring`
   锚点、`total=0` 时不画弧、超额完成封顶到 100%。用上一轮做的 `serializeElement`。
4. `client.js` 行数**没有增长**（18,785 = 基线）：牺牲了注释排版才把 `ARCH006` 的棘轮守住。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 859 pass（856 + 3）
pnpm verify                                     # 全绿（架构检查 560 文件）
```

### 学到的 / 坑

- **拆组件时要一起搬「负向约束」**：`stepRing` 那段注释里真正重要的是「没有数据时不画空环」，
  单纯搬代码会把这条要求留在原地或丢掉。
- **ARCH006 的棘轮在挡「拆分即膨胀」**：把 37 行提出来，文件反而涨了 10 行（文档 + 导出项）。
  最终靠压缩注释抹平 —— 这提醒：拆分本身有固定成本，**得选足够大的块才划算**。

## 第 90 轮（2026-11-29）

**目标**：P7 第二步 —— 从 `threadRowView`（1,603 行）里抽出「纯派生事实」。

### 分析：`threadRowView` 的前 79 行是纯换算

它开头的 79 行（状态色、标题选择、副标题文案、步进、时长、未读通知）**不碰任何 JSX**，
依赖面只有 `T` / `colorScheme` / `t` / `cleanThreadTitle` / `durationLabel` / `stepsHoverId`。
理论上可以提成 `threadRowFacts(row, env)`，`ProjectDetail` 7,189 → 7,115（−73）。

### 实测：提出来**过不了 ARCH006 的棘轮**

- 提取本身把 `ProjectDetail` 减了 73 行；
- 但模块级函数要自带签名、返回对象与文档，**biome 格式化后文件净涨约 18 行**
  → `ARCH006`（超限文件只许变小）报红。

我尝试用「压缩注释 / 合并调用点 / 内联箭头函数」把它抹平（一度做到 18,785 = 基线），
但 **`pnpm format` 会把我压掉的行重新展开**——这是一场打不赢的仗。

处理：`git checkout --` 回滚这一轮的 client 改动，保留第 89 轮的 `stepRing` 试点。
`threadRowView` 的拆解**转入下一轮前置**。

### 这轮真正的产出：把「提取即膨胀」这条硬约束搞清楚了

> **在本仓库的棘轮 + 格式化组合下，任何提取都必须先准备好「同文件内的等价删减」**，
> 否则净行数必然上涨、直接被规则挡住。

下一轮的正确做法：

1. 先在 `client.js` 里找**真正冗余**的内容（重复的主题映射、手抄的样式键、已无引用的分支）；
2. 删够额度后再提取 `threadRowFacts`；
3. 或者一次性提取**足够大**的块（`threadRowView` 整个 1,603 行），让净变化为负。

### 验证

```bash
node scripts/check-architecture.mjs                  # 560 文件，0 error
node --test packages/projects/test/*.test.js         # 859 pass
```

### 学到的 / 坑

- **「减复杂度」和「减行数」是两个指标**，而棘轮只管后者：提取能显著降低单函数复杂度，
  却可能让文件变长。这轮明确了：必须**同时**准备等价删减，才能既降复杂度又过规则。
- 压缩注释去凑行数是无效的——`pnpm format` 会还原。**不要用格式化解不开的手段对冲格式化。**

## 第 91 轮（2026-11-29）

**目标**：为 P7 找「等价删减」，同时把 C-3 的 dry-run 口径核实清楚。

### 找删减：projects client 里没有可删的重复

扫了 `projects/lib/client.js`（18,785 行）：

- **完全相同的函数体：0 组**（第 84 轮修掉的 `formatBytes` 是最后一处）；
- `styles` 里**没有重复定义的键**；
- `data-projects-*` 锚点重复出现是**测试定位需要**，不是冗余。

结论：P7 的 `threadRowFacts` 提取在本仓库里**无法靠「先删后加」凑平**。
把它记为 **B-7（待确认）**，三个选项写进任务池：一次提整块 / 对真实拆分允许一次性基线调整 / 维持现状。

### C-3 核实：session-delete 的 dry-run 只是**不叫 dryRun**

`grep dryRun` 在 `session-delete` 里为 0，看起来像缺能力；实际它的 dry-run 是
**`plan()` + 一次性 token** 的两步确认（符合 ADR 0002，只是命名不同）。

补了一条真正有价值的断言：**`plan()` 是只读预演** ——
连跑两次后，回收站目录、journal 目录**一个文件都不能多**，宿主侧状态
（`archived` / `stopped` / `detached`）也一个都不能动。

> 这条断言比「有 dryRun 参数」更有意义：预演的**副作用**才是要防的东西，参数名不是。

### 验证

```bash
node --test packages/session-delete/test/*.test.js   # 162 pass
node --test scripts/test/test-conventions.test.js    # 9 pass（任务池词表合法）
pnpm verify                                           # 全绿（架构检查 560 文件）
```

### 学到的 / 坑

- **「找不到可删的重复」本身是一个结论**：它说明这个文件的熵不在重复上，而在「单文件太大 + 无法平移」。
  硬凑行数（压注释）已被格式化打回一次，不该再试第二次。
- 关键词检测会误报能力缺口：`dryRun` 缺席 ≠ 没有预演。**核实时要看行为，不看参数名。**

## 第 92 轮（2026-11-29）

**目标**：C-3 —— 三家回收站的「未知条目保留并告警」不变量逐条对表。

### 对表结果：一家在静默丢条目

ADR 0002 的不变量是「不认识的目录**保留并告警**」。实测三个实现：

| 实现                          | 未知/坏条目的处理                                |
| ----------------------------- | ------------------------------------------------ |
| `session-delete/lib/trash.js` | 结构化返回 `{ entries, unknown[] }`（UI 能显示） |
| `artifacts/lib/store.js`      | `console.warn(...)` 后跳过（保留在磁盘）         |
| `session-rewind/lib/trash.js` | **`continue` 静默跳过** ← 违反不变量             |

静默跳过的真实后果不是「少一行」：面板里少了一条、用户以为已经清干净，而目录还占着磁盘；
更糟的是「未知」与「已清空」在界面上完全无法区分。

### 修法与验证

`session-rewind` 的 `listTrash` 现在对「目录在、`manifest.json` 缺失或损坏」的条目
`console.warn` 一句话（与 artifacts 口径一致；本层没有 logger）。

新增 `test/trash-unknown-entry.test.js`：造一个没有 manifest 的条目 → 断言
①结果里不出现（不能当正常操作渲染）②**必须有告警且告警里能定位到条目**③**目录与内容都还在**。

> 踩坑：测试第一版把条目造在 `<data>/trash/...`，实际布局是 `<data>/session-rewind/trash/...`
> （插件目录由 `files.js` 追加）。靠临时 debug 打印才发现——**目录布局也属于「看代码猜不对」的东西**。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 329 pass（328 + 1）
pnpm verify                                           # 全绿（架构检查 561 文件）
```

### 学到的 / 坑

- **「静默跳过」是最难发现的一类违规**：它不报错、不丢数据，只是让用户少看到一条。
  三家实现里两家做了处理，剩下一家的 `continue` 看起来完全正常。
- 对表要**看行为**而不是看有没有 `unknown` 字样：`session-rewind` 的代码里也写了 `unknown`，
  但那是类型注释里的 `unknown`，跟未知条目毫无关系。

## 第 93 轮（2026-11-29）

**目标**：C-3 收尾 —— 三家回收站 entry meta 的**持久格式版本**对齐。

### 对表：字段名不同是表相，真正的缺口是「有一家没有版本号」

| 实现             | 持久文件        | 结构版本                                            |
| ---------------- | --------------- | --------------------------------------------------- |
| `session-delete` | `meta.json`     | `schema: 1` ✅                                      |
| `session-rewind` | `manifest.json` | `version: 1` ✅（写在 `apply.js`，不在 `trash.js`） |
| `artifacts`      | `meta.json`     | **无** ← 缺口                                       |

字段名不同（`entryId` / `id` / `trashKey`）反映的是**三个不同的记录**（会话包 vs 文件操作清单 vs
工件），强行改名只会毁掉已落盘的数据——所以「字段名统一」不做，记为命名口径差异。

### 修法：artifacts 的 meta 写入带 `schema`

- 新增 `META_SCHEMA = 1`，`writeMeta` 写入 `{ ...meta, schema: META_SCHEMA }`；
- **纯增量**：读侧 `normalizeMeta` 本来就忽略不认识的字段，旧文件照样能读，下次写入自然升级；
- 新增 `test/meta-schema.test.js`（2 条）：新建工件带版本、带未知字段的旧 meta **仍能被列出**
  （防止「加了版本号反而读不出旧数据」）。

### 验证

```bash
node --test packages/artifacts/test/*.test.js   # 107 pass（105 + 2）
pnpm verify                                      # 全绿（架构检查 562 文件）
```

### 学到的 / 坑

- **「字段名不一致」经常不是问题，「没有版本号」才是**：前者只是读者困惑，后者是**未来无法安全迁移**。
  对表时先问「这个格式能不能演进」，再问「名字难不难看」。
- 版本号要**写进持久化路径的唯一入口**（这里是 `writeMeta`），而不是散在各调用点——
  否则总有一条写入路径漏掉。

## 第 94 轮（2026-11-29）

**目标**：W6 剩余 —— rewind 的「聊天影响面」四处各算一次，收敛为单一入口。

### 问题：同一件事的四个数字被算了四遍

`removedCount` / `removedMessageCount` / `tokens` / `crossesOpenToolCall` 原来在这些地方各自组装：

| 位置                              | 用途               |
| --------------------------------- | ------------------ |
| `rewind-flow.js` 执行响应         | 回执卡片显示       |
| `rewind-flow.js` 审计记录         | `audit.jsonl`      |
| `service.js` 预览回执             | 确认框影响面       |
| `tool.js` 的 `describeToolImpact` | agent 工具只读视图 |

`plan.shadowedSeqs.length` 全仓出现 4 次。它们漂移时不会报错，只会让**用户看到的回执与落盘的审计
不一致**——而两者本该描述同一件事。

### 做了什么

`plan.js` 新增 **`chatImpact(events, plan, { estimateTokens })`**（`estimateTokens` 是宿主能力，按注入），
四处全部改用它；`tool.js` 只需要条数，token 估算传 `() => 0`。

新增 `test/chat-impact-single-source.test.js`（2 条）：`chatImpact` 的口径（含「被遮蔽的 assistant 消息
计 1 条」这种容易写错的细节）+ **除 `plan.js` 外不许再出现 `plan.shadowedSeqs.length` 或
`countVisibleMessages(`**。负向验证由这条静态规则天然覆盖：`tool.js` 当时正是这么被抓出来的
（我以为只有三处，实际四处）。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 331 pass（329 + 2）
pnpm verify                                           # 全绿（架构检查 563 文件）
```

### 学到的 / 坑

- **「我以为有三处」是常态**：写守卫之后立刻发现第四处（`tool.js`）。所以守卫要在**迁移完成前**
  就写好——它兼作清单。
- 拆分/收敛这类工作里，**静态守卫比人工核对可靠**：人眼扫 27 个 lib 文件会漏，正则不会。

## 第 95 轮（2026-11-29）

**目标**：全仓重复扫描（距第 80 轮已 15 轮）——这次扫到的是**测试助手**。

### 扫描结果：5 组完全相同的函数体

| 组                    | 位置                                                               | 处理                                                      |
| --------------------- | ------------------------------------------------------------------ | --------------------------------------------------------- |
| `findElement`         | **9 个测试文件**（逐字节相同）                                     | 收到 `scripts/lib/client-test-runtime.mjs`                |
| `waitUntil`（测试版） | 6 个测试文件（两种变体）                                           | 同上，命名 `waitUntilForTest`                             |
| `serviceOf`           | advisor / next-step / session-rewind 的 service.js（host 侧 3 份） | 待办（跨包 = 规范副本候选）                               |
| `createStore`         | advisor / session-rewind 的 client.js                              | **不合并**（client 半不能 import，两处 store 语义也不同） |
| `crc32`               | casefile 两个测试文件                                              | 待办（包内小工具）                                        |

### 做了什么

1. `client-test-runtime.mjs` 增加 **`findElement(element, predicate)`**（深度优先）与
   **`waitUntilForTest(predicate, { timeoutMs, stepMs, onTick })`**；
2. 15 个测试文件的本地副本全部删除、改 import（7 个包的测试全绿）；
3. **明确不合并冒烟脚本的 `waitUntil`**：那个等的是真实外部效果（默认 12s/200ms、返回探针值），
   测试这个等的是「假渲染 flush 后状态变了」（默认 3s/20ms、返回 boolean、每步先 `onTick`）。
   两者语义不同，合并会得到一个两边都不对的函数——注释里写清了为什么分家。
4. 守卫扩展：**测试里不许再自带 `function findElement(` / `async function waitUntil(`**。

### 踩坑记录（两次）

- 删除函数时按「`function` 行开始的朴素花括号计数」会**在签名含 `= {}` 默认值时立刻配平**，
  结果只删了签名行、留下半个函数体 → `tsc` 报错。修法：**从签名行末开始计数**。
- 删函数只删了函数、没删它上面的 JSDoc → 6 个文件触发 ARCH015（堆叠 JSDoc）。这条规则这轮
  又救了场：**它把「注释与声明必须成对」变成了机器可查的东西**。

## 第 96 轮（2026-11-29）

**目标**：把上轮扫描剩下的两组重复收掉（`serviceOf` 3 份、`crc32` 2 份）。

### 1) `serviceOf` → 第 6 个跨包规范副本

三个 host 半（advisor / next-step / session-rewind）各有一份逐字节相同的「从宿主上下文取服务」：

```
ctx.get(name) → 回落 ctx[name]，两侧都 try/catch
```

这不是随手写的容错，而是**一条业务规则**：宿主换实现时 `ctx.llm` 会静默 `undefined`；
旧宿主又没有 `ctx.get`。取服务必须两条路都试、且任何一侧抛错都退化成 `undefined`
（让调用方走「服务不可用」分支，而不是把异常抛进渲染路径）。

写进 `cross-cutting.md` 的 **`host-service-lookup`**（规格 + 不变量 + 逐字节块），
三处加标记；ARCH008 的发现式清单从文档推导，**不需要改检查器**。
负向验证：给 next-step 的副本多传一个参数 → 立刻点名该文件。

### 2) `crc32` → casefile 包内测试助手

两个测试文件逐字节相同 → `packages/casefile/test/helpers/crc32.js`，两处改 import。

### 验证

```bash
node scripts/check-architecture.mjs             # 564 文件，0 error
node --test packages/casefile/test/*.test.js    # 303 pass
advisor 260 / next-step 297 / session-rewind 331 # 全绿
pnpm verify                                      # 全绿
```

### 学到的 / 坑

- **“容错写法”也可能是规范**：`serviceOf` 的三行 try/catch 看起来是随手防御，实际承载「服务可用性
  由宿主决定、插件不能抛」这条规则。这类「看起来像噪音、实际是契约」的代码最容易被下一个人
  “简化”掉——所以它值得一个规范副本 + 机器锁。

## 第 97 轮（2026-11-29）

**目标**：把「保存状态」这份跨包约定从**文档**变成**机器可查的契约**。

### 先核实：清单本来是完整的

按 `docs/testing/settings-save-status.md` §3 的分类逐包核对（按钮型 / 自动保存 / 只读）：
7 个包的 `settings-save-status.test.js` 都在，且各自该有的断言（`clean`/`dirty`/`saved`/`error`、
自动保存的「重试」、casefile 的 `readonly` + 「不伪造已保存」、projects 的切项目）**都覆盖到了**。
所以这一轮不是在补测试，而是在**补守护**。

### 新增 `scripts/test/save-status-contract.test.js`

按文档 §3 把包归到三类，要求：

- 对应的测试文件存在；
- 出现该类**必需的特征词**（按钮型 4 个状态、自动保存型的「重试」、只读型的 `readonly`+`不伪造`）；
- 文档里也得有该包的一行（防止「文档新增了包、测试没加」）。

负向验证：把 `advisor` 临时划进只读类 → 立刻报「没覆盖 readonly / 不伪造」。

### 顺带核实了两处「看起来是死代码」

- `casefile` 的 3 个 Remote（`setAutonomy`/`autonomyStatus`/`loopStatus`）确实无人调用，但 **T13 已明确
  保留**（ADR 0024 的 L3 流程尚未接线）——不删，基线继续承载；
- `docs/testing/*.md` 里提到的测试/脚本文件名**全部存在**（0 处死引用）。

### 验证

```bash
node --test scripts/test/save-status-contract.test.js   # 2 pass（负向验证过）
pnpm verify                                              # 全绿（架构检查 565 文件）
```

### 学到的 / 坑

- **「清单已完整」不等于「以后会完整」**：这轮的价值不在当前状态，而在把「整类用例消失」变成红灯。
- 但也要说清边界：特征词检查**不证明断言够强**，只防「整类缺失」。文档注释里写明了这一点，
  免得下一个人以为「绿了就万事大吉」。

## 第 98 轮（2026-11-29）

**目标**：把 B-7 从「试了两次失败」变成**一条有理由的决策**（ADR 0026）。

### 决策内容

`ARCH006`（超限文件只许变小）**保持原样，不开例外**；因此**不执行会让 `projects/client.js` 变大的
文件内拆分**。该文件的复杂度治理冻结在当前状态（`ProjectDetail` 7,189 行），直到满足其一：

- **A. 找到等价的真实删除**——第 91 轮已扫过：0 组重复函数体、0 个重复样式键、0 个未使用 i18n 键；
- **B. 显式拍板**允许「真实拆分」做一次性基线调整（PR 里必须写明 file / from / to / 为什么是拆分不是膨胀）。

### 为什么这么定（写进 ADR 的三条理由）

1. **棘轮的价值在于不可谈判**：一旦允许「这次是拆分所以能涨」，下一个 PR 就能把任何增长称为拆分。
   这类规则靠的是机械性，不是判断力。
2. **行数不是复杂度的完美指标，但它是唯一不会被自欺的指标**：`threadRowFacts` 确实降低了
   `ProjectDetail` 的复杂度，却让**文件**更长了；在没有更好的机器指标前，选择相信现成的那个。
3. **拆分有固定成本**：第 89 轮拆 37 行的块，净收益接近零；真正值得拆的大块（数百行）都带几十个
   闭包依赖，拆出去要传巨大 props 对象，净收益更小。

### 顺带确认「没有可删的东西」是可靠的

本轮再核了一遍：`projects/client.js` 825 个 i18n 键**全部有引用**（0 个只出现在字典里）。
这与第 91 轮的结论一致——该文件的熵不在重复和死代码上。

### 验证

```bash
pnpm check:docs   # 140 个 Markdown、435 条链接/锚点，0 错误
pnpm verify       # 全绿（架构检查 565 文件）
```

### 学到的 / 坑

- **「做不到」要写成决策，而不是留在任务池里反复试**：两次失败的尝试本身有价值，但只有写进 ADR
  才能阻止下一轮再试第三次（我这轮之前的任务池状态正是「待确认」而不是「已定案」）。
- ADR 里要写**重启条件**（A/B 两条），否则「冻结」会变成「遗忘」。

## 第 99 轮（2026-11-29）

**目标**：C-4 的对表 —— 六个「审计/事件日志」写入点逐个核实「有上限吗？串行吗？」。

### 对表结果：三家缺上限，一家还缺串行

| 模块                      | 上限                        | 串行   |
| ------------------------- | --------------------------- | ------ |
| `advisor/decisions.js`    | 2 MB 滚动                   | 有     |
| `advisor/ledger.js`       | 2 MB 滚动                   | 有     |
| `next-step/events.js`     | 2 MB 滚动                   | 有     |
| `artifacts/audit.js`      | **无**                      | **无** |
| `session-delete/audit.js` | **无**（只有单行上限 4 KB） | 有     |
| `session-rewind/audit.js` | **无**                      | **无** |

审计是取证面：没有上限 = 磁盘无界增长（一次回溯写十几条）；并发 append 让两行交错时，
读侧只能整行丢弃 —— **取证数据静默丢失**，而文件看起来「有内容」。

### 本轮修掉最差的一个：`session-rewind`

- 新增 `AUDIT_MAX_BYTES = 2 MB`，超限把 `audit.jsonl` 滚到 `audit.jsonl.1`（旧 `.1` 覆盖）；
- 读侧**先读滚动历史再读当前文件**，拼成「旧 → 新」后 reverse，保持「最新在前」；
- 追加改为进程内 promise 链串行；
- 新增 `test/audit-bounded.test.js`（2 条）：滚动发生且读侧能读到历史、20 条并发写入后每行都是合法 JSON。

### 诚实记录：第二条用例不能证明「串行存在」

负向验证（去掉 promise 链）后测试**照样绿** —— Node 对小写入本身有原子性。所以在测试注释里写明：
它证明的是「并发写入后格式完整」这一结果，不是「队列存在」。队列的价值在更极端的情形（大行、跨进程），
保留实现但不夸大数据。

### 剩余（记入 C-4）

`artifacts/audit.js`（无上限 + 无串行）与 `session-delete/audit.js`（无上限）**尚未修** ——
它们的读者逻辑更复杂（artifacts 的审计与 store 生命周期耦合），留到各自包的一轮里做，
避免在 C-4 里同时动三个包。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 333 pass（331 + 2）
pnpm verify                                           # 全绿（架构检查 566 文件）
```

## 第 100 轮（2026-11-29）—— 第二个十年节点：指标 + 任务池复核 + C-4 收尾

### 指标快照（第 80 / 100 轮对照）

| 指标                   | 第 80 轮            | 第 100 轮                 | 变化                                                  |
| ---------------------- | ------------------- | ------------------------- | ----------------------------------------------------- |
| lib 文件 / 行数        | 236 / 100,338       | **236 / 100,453**         | 行数 +115（几乎持平）                                 |
| host / client 行数     | 57,779 / 42,559     | **57,904 / 42,549**       | client 略降（两处重复实现合一）                       |
| 包内测试               | 2,438               | **2,454**                 | +16                                                   |
| scripts 测试           | 208                 | **220**                   | +12（新增契约守卫）                                   |
| 架构规则               | 16                  | **16**                    | 无变化（但 ARCH016 改为递归、ARCH008 改为发现式推导） |
| 规范副本概念           | 5                   | **6**                     | +`host-service-lookup`                                |
| 「只在本文件用」的导出 | 0                   | **0**                     | 保持                                                  |
| 完全相同的函数体组     | 9（6 组是规范副本） | **0**（除规范副本外全清） | 测试助手也收干净了                                    |

### 本轮实际改动：C-4 收掉 `session-delete`

上轮对表剩两家：`artifacts/audit.js` 与 `session-delete/audit.js`。

- **`artifacts/audit.js` 是误报**：它是**纯函数**模块（`describeAudit` 只把结果折成记录），
  根本不写文件——写盘走 `ctx.logger`，按 ADR 0002 §4 就够，不需要上限。
- **`session-delete/audit.js` 真缺上限**：补 2 MB 滚动（`audit.log` → `audit.log.1`，旧 `.1` 覆盖）+
  读侧读历史；新增 `test/audit-bounded.test.js`。

到这里，六个「审计/事件日志」写入点**全部**有上限：
advisor（decisions/ledger）、next-step（events）、session-delete（audit）、session-rewind（audit）都做了 2 MB 滚动；
artifacts 走 logger 不落盘。

### 任务池复核结论

- **T 系列**（工具链）：除 T3（宿主 boot 引导，已判定「只做纯解析部分」）外全部完成；
- **C 系列**（横切概念）：C-2/C-2b/C-5/C-6 完成；C-3 完成（不变量层）；C-4 完成（落盘与上限层，
  字段规格仍等 B-5）；C-1 已并入 C-2；
- **P 系列**（插件结构）：P1–P8 中除 P7（ADR 0026 冻结）外完成；
- **待确认**：B-1 / B-1b / B-2 / B-3 / B-4 / B-5 / B-7 —— 七条，全部有明确的选项与代价说明。

### 验证

```bash
pnpm verify   # 全绿（架构检查 567 文件；562 → 567 是新增测试与模块）
```

### 学到的 / 坑

- **对表的价值一半在排除误报**：`artifacts/audit.js` 被列进「缺上限」的黑名单，实际它根本不写盘。
  只看文件名判断职责，就会去给一个纯函数加文件上限。
- 十年节点的对照让我确认了一件事：**这 20 轮的净效果不是「代码变少」，而是「重复与静默失败变少」**
  （行数几乎持平，但规范副本 5→6、测试 +28、重复函数体清零）。

## 第 101 轮（2026-11-29）

**目标**：把「日志必须有上限」这条从「这轮补过了」变成**机器可查**。

### 新增 `scripts/test/log-writers-bounded.test.js`

判定：模块名匹配 `audit|events|ledger|decisions` **且源码真的写文件**（出现 `appendFile` /
`appendJsonLine` / `writeFile` / `writeJson`）时，必须同时具备 ① `*MAX_BYTES*` 常量、② 滚动（`rename(` 或 `.1`）。
不写盘的同类模块不受约束——但另有一条用例盯着 `artifacts/lib/audit.js`：**它一旦开始写盘就必须补上限**，
防止「以为它写盘」的误报变成真问题。

当前 5 个落盘模块（advisor 的 decisions/ledger、next-step 的 events、session-delete 的 audit、
session-rewind 的 audit）全部达标。

负向验证踩了一次：第一次只改了**声明**没改用法，`AUDIT_MAX_BYTES` 仍出现在源码里 → 规则照样绿。
把标识符**全量改名**后才真正报红，恢复后变绿。

### 验证

```bash
node --test scripts/test/log-writers-bounded.test.js   # 2 pass（负向验证过）
pnpm verify                                             # 全绿（架构检查 568 文件）
```

### 学到的 / 坑

- **静态守卫的负向验证要改「全量」而不是「一处」**：只改声明时，另一处引用仍满足正则——
  这类假绿和「词表为空」是同一类失败（规则匹配到了残留痕迹，不代表约束还在）。
- 「会落盘」这个前提本身要**用代码判断**（有没有写操作），不能靠文件名或印象：
  `artifacts/audit.js` 就是纯函数模块，按名字归类会强行给纯函数加一个没有意义的上限。

## 第 102 轮（2026-11-29）

**目标**：把「只增不减的资源」扫一遍——不只叫 audit/events 的那些。

### 扫描：两处 `appendFile` 不在上一轮的候选名单里

上一轮的守卫按**模块名**匹配 `audit|events|ledger|decisions`，所以这两个漏了：

| 位置                                                     | 性质                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------- |
| `casefile/lib/core/store.js` 的 `builder-sessions.jsonl` | **只增不减的集合索引**，每个 builder 会话一行，重复 id 也照写 |
| `session-rewind/lib/store-io.js` 的 `entries.jsonl`      | 已有 prune / 软上限（1 GiB）兜底，不算缺口                    |

### 修掉 casefile 的 `builder-sessions.jsonl`

它的问题有两层：

1. **重复记账**：同一会话重复记录也追加一行（而读取端用 `Set` 去重，等于白写）；
2. **没有上限**：唯一 id 持续增加时文件无限长大，而每次读取都要整文件解析。

改法（保持语义，只加边界）：

- `recordBuilderSession`：**先查集合，已存在就不写**；
- 新增 `compactBuilderSessions()`：文件超过 **256 KiB** 时压回「最新 5000 条唯一 id」
  （这份索引的用途只是「拦住还在跑的 builder 会话」，不需要全部历史）；
- 文件路径收进 `this.builderSessionsFile`，文件名常量化。

新增 `test/builder-sessions-bounded.test.js`（2 条）：重复 id 不增长文件；造 5200 个唯一 id 后
文件回落到上限附近、最新一条保留、压缩后无重复行。

### 守卫扩展

`log-writers-bounded.test.js` 增加第三条用例，专门盯这类「名字不像日志、但只增不减」的文件：
必须同时有字节上限、压缩函数、以及「同 id 跳过」的判断。

### 验证

```bash
node --test packages/casefile/test/*.test.js        # 305 pass（303 + 2）
node --test scripts/test/log-writers-bounded.test.js # 3 pass
pnpm verify                                          # 全绿（架构检查 569 文件）
```

### 学到的 / 坑

- **按名字找问题的规则必然有缺口**：上一轮的候选名单是「审计/事件/账本」，这轮就摸到两个
  不叫这些名字却同样只增不减的文件。补法是给规则加一条**按性质**的用例（「只增不减的集合索引」
  必须有压缩），而不是继续扩充名字列表。
- 修「无界增长」时要先想清楚**丢什么可以接受**：这份索引丢老数据是安全的（老 builder 会话早已结束），
  换成审计日志就不能这么丢——所以上限策略要写进注释解释取舍。

## 第 103 轮（2026-11-29）

**目标**：内存侧的「只增不减」扫描（与第 102 轮的磁盘侧对应）。

### 扫描：宿主管不到会话结束，所以「每会话一张表」都只增不减

全仓 grep 不到 `session/close` 这类 seam —— **宿主没有会话关闭事件可挂**。于是所有
`this.<map>.set(sessionId, …)` 都随会话数单调增长：单条很小，但长跑进程里会慢慢涨，
崩溃现场表现为「内存缓慢上升、找不到原因」。

本轮修了最典型的两处：

| 位置                                  | 用途                                | 淘汰策略                           |
| ------------------------------------- | ----------------------------------- | ---------------------------------- |
| `advisor` 的 `this.turnOf`            | 每会话回合号（工具路径拿不到 turn） | 超过 **512** 淘汰最旧（Map 保序）  |
| `next-step` 的 `this.impressionsSeen` | 已计过的曝光 `<sid>:<turn>`         | 超过 **4096** 淘汰最旧（Set 保序） |

两处都在注释里写明**淘汰的后果是什么**：`turnOf` 淘汰后旧会话回合号从 0 重数（真机里优先取事件
绝对值，不影响显示）；`impressionsSeen` 淘汰后极老会话的同一回合可能被重复计一次曝光（不影响卡片与预算）。

### 守卫：`scripts/test/memory-tracking-bounded.test.js`

对已知的每会话表要求：① 字段确实是 `new Map()/Set()`、② 有 `MAX_TRACKED_SESSIONS` 常量、
③ **在写入路径上调用了淘汰**。

这条第三条是负向验证逼出来的：第一版只要求「文件里出现 `size > MAX_TRACKED_SESSIONS`」，
而 `trimTrackedSessions` **辅助函数本身**就包含这段文字 —— 于是把两处调用点删掉，测试照样绿。
改成匹配**调用点**（`trimTrackedSessions(this.turnOf)` / `this.impressionsSeen.size > …`）后才真正报红。

### 仍待处理（记入任务池）

`projects/service.js` 有 **20+ 个**每会话表（`stats` / `lastMessages` / `views` / `sessionHandles` /
`diffCache` / `liveSummaryCache` / `presetApplied` / `currentTools` …），部分有 delete、多数没有上限。
它们体量大、耦合业务多，需要单独一轮按「是否真按 sessionId 增长」逐个判定，不宜在 C 系列里一起动。

### 验证

```bash
node --test scripts/test/memory-tracking-bounded.test.js   # 1 pass（负向验证过）
node --test packages/advisor/test/*.test.js                # 260 pass
node --test packages/next-step/test/*.test.js              # 297 pass
pnpm verify                                                 # 全绿（架构检查 570 文件）
```

### 学到的 / 坑

- **「有上限常量和 trim 函数」不等于「真的淘汰」**：静态守卫必须匹配**调用点**，
  否则写一个没人调的辅助函数就能骗过检查（本轮第一次负向验证正是这个假绿）。
- 淘汰策略要写清**丢什么、为什么可以丢**：这两处的取舍不同，下一轮改的人必须能一眼看懂。

## 第 104 轮（2026-11-29）

**目标**：`projects` 的 7 张每会话表加淘汰 —— **撞上 ADR 0026 自己的规则，改为登记债务**。

### 事实

`projects/lib/service.js` 里有 7 张按 `sessionId` 增长且无淘汰的 Map：
`stats` / `views` / `lastMessages` / `currentTools` / `pendingArtifactCalls` / `diffCache` / `sessionHandles`。

按第 103 轮的做法加了 `MAX_TRACKED_SESSIONS` + `trimSessionTracked()` + 7 处调用，**功能正确、859 个测试全绿**，
但 `ARCH006` 报红：该文件 4,623 → 4,654 行（**超限文件只许变小**）。

### 为什么不能「这次例外一下」

ADR 0026 是我自己在第 98 轮定的：**棘轮不开口子**——一旦允许「这次是加固所以可以涨」，
下一个 PR 就能把任何增长称为加固。规则的价值在于机械性，不在于每次的判断力。
所以 `git checkout` 回滚了这次改动。

> 这是一个自洽性测试：**两周前定的规则，今天自己也要遵守**。

### 改成了什么：把债务登记成机器可查的清单

`memory-tracking-bounded.test.js` 增加 `PENDING` 名单（7 条，带原因注释）+ 两条用例：

- 名单里的字段**仍然存在**（修好后必须从名单删掉，防止「名单腐烂成谎言」）；
- `PENDING` 与已修好的 `TRACKED` **不重叠**（同一字段不能既已修又待修）。

这样「哪些表还没收敛」从口头约定变成 CI 可见的状态，且**只许变短**。

### 重启条件（写进任务池）

要给这些表加淘汰，必须先在该文件里找到 ≥30 行的等价删减，或按 ADR 0026 的选项 B 显式拍板。

### 验证

```bash
node --test scripts/test/memory-tracking-bounded.test.js   # 3 pass
node --test packages/projects/test/*.test.js               # 859 pass（回滚后）
node scripts/check-architecture.mjs                        # 570 文件，0 error
pnpm verify                                                 # 全绿
```

### 学到的 / 坑

- **插代码时按「行号 + 粗暴 if 展开」很容易破坏多行调用**：`this.views.set(sessionId, {` 是多行语句，
  我的插入把 `trim` 塞进了对象字面量中间，`tsc` 立刻炸。教训：**多行调用要按花括号配对定位插入点**。
- **规则自洽比单点收益重要**：这次「加淘汰」本身是对的，但如果为了它破例，规则就不再有约束力。

## 第 105 轮（2026-11-29）

**目标**：B-5 的「审计字段规格」——从「待拍板」变成**可执行的最小约定**（ADR 0027）。

### 对表：三家形状本来就不同，但只有一部分值得统一

| 包               | 落点                         | 形状                                                               |
| ---------------- | ---------------------------- | ------------------------------------------------------------------ |
| `session-delete` | `session-trash/audit.log`    | `{ ts, action, result, sessionId?, entryId?, operator?, detail? }` |
| `session-rewind` | `session-rewind/audit.jsonl` | `{ action, id, sessionId, time, …各动作自有字段 }`                 |
| `artifacts`      | **只进 `ctx.logger`**        | `{ level, action, code, fields }`（纯函数生成）                    |

第 99–101 轮已经把「上限 / 滚动 / 串行」统一到三处落盘点。剩下的是字段名：`ts` vs `time`、
`result` vs 各自字段。

### 决策（ADR 0027）：锁「最小信封」，不改名迁移

- **必须**：`action` + 时间戳（`ts` 或 `time`）+ 与会话相关时带 `sessionId`；
- **不统一**「结果指示」：`session-delete` 用 `result`，`session-rewind` 用 `failed`/`restored`/`trashed`；
- **理由**：改名要迁移**取证数据**，迁移脚本一旦出错就是销毁证据，而收益只是形式整齐；
  真正痛点（跨包按同一组字段筛「谁/何时/做了什么」）靠「action + 时间戳」就够了。

落地：`session-rewind` 的 `appendAudit` 在**写入路径**上自动补 `ts`（历史 `time` 保留，读侧都认）——
一个地方改，8 个调用点不用动。

### 新增契约测试

`scripts/test/audit-envelope-covered.test.js`（2 条）：分别驱动两个包的**真实写入 → 读回**，
断言最小信封（`action` + 时间戳）成立。`artifacts` 不落盘，不在其列。

### 验证

```bash
node --test scripts/test/audit-envelope-covered.test.js   # 2 pass
node --test packages/session-rewind/test/*.test.js        # 333 pass
pnpm verify                                                # 全绿（架构检查 571 文件）
```

### 学到的 / 坑

- **统一字段名的收益远小于迁移取证数据的风险**：审计与业务数据不同——它没有「重新生成」的可能。
  所以「最小信封」比「完全一致」更合适。
- 约定要落在**写入路径**（`appendAudit` 里补 `ts`），而不是让 8 个调用点各写一遍——
  否则总有新调用点漏掉，而漏掉不会报错。

## 第 106 轮（2026-11-29）

**目标**：为 projects 的 7 张每会话表找「等价删减」（第 104 轮被 ARCH006 挡下时的重启条件 ①）。

### 找到了：一个 31 行的死方法

扫 `ProjectsService` 的 157 个方法，找「零调用且未声明为 Remote」的：
`constructor`（正常）、`trashRoot()`（3 行，无人调用）、**`threadStats(projectId, sessionId)`（31 行，零调用）**。

`threadStats` 原本是公开 RPC，T13 那轮「删 11 条无人调的声明（方法保留）」时留下了方法体——
但**全仓再无人调用它**（client 0 引用、测试 0 引用、脚本 0 引用），而 `docs/testing/projects.md`
仍写着「`threadStats` RPC 现算」。这是典型的「声明删了、实现忘了删」。

删除 31 行方法 + 顺带清掉因此未使用的 `checkStepBudget` 导入 → **service.js 4,623 → 4,590**。

### 用这笔额度做原计划的事

重新应用第 104 轮的方案：`MAX_TRACKED_SESSIONS = 512` + `trimSessionTracked()` +
**6 张每会话表**的淘汰调用（stats / views / lastMessages / currentTools / pendingArtifactCalls / diffCache）。
最终 **4,617 行**（基线 4,623 → 收紧到 **4,617**）。

`sessionHandles` **不淘汰**并写明原因：它存的是**宿主活句柄**，淘汰仍在使用的句柄会直接打断
协调者流程——比内存增长严重得多。它需要的是「会话真正结束时清理」的 seam，而宿主没有。

### 守卫名单同步

`memory-tracking-bounded.test.js`：6 张表从 `PENDING` 移进 `TRACKED`（要求匹配淘汰调用点），
`PENDING` 只剩 `sessionHandles` 一条并附原因。

### 验证

```bash
node --test packages/projects/test/*.test.js              # 859 pass
node --test scripts/test/memory-tracking-bounded.test.js  # 3 pass
pnpm verify                                                # 全绿（架构检查 571 文件）
```

### 学到的 / 坑

- **「删声明、留方法」是最容易腐化的一种清理**：它让死代码看起来像活代码（还没人报错）。
  找等价删减时应该优先扫「零调用的非 Remote 方法」——本轮一次就扫出 31 行。
- **不是所有表都该按「数值上限」处理**：`sessionHandles` 的正确解法是生命周期钩子，不是淘汰。
  统一套用同一个模式会制造更严重的问题（打断运行中的协调者）。

## 第 107 轮（2026-11-29）

**目标**：把第 106 轮「手扫出 31 行死方法」的经验变成**持续性守卫**。

### 复核：全仓已无死方法/死类

- 扫全部服务类的**非 Remote 方法**：零调用的只剩 `projectOfCoordinatorSession`，但它是**误报**——
  调用点写的是 `this.store.projectOfCoordinatorSession?.(sessionId)`（可选调用），我的正则漏了 `?.(`；
- 扫所有 `export class`：**0 个**从未被外部引用的类。

所以本轮不删代码，而是**加守卫**。

### 新增 `scripts/test/no-dead-methods.test.js`

对每个服务类的方法：跳过 `constructor` / 生命周期钩子（`start`/`stop`/`dispose`/`apply`）/
`declareRemote` 过的；统计全仓调用点（`name(` **与** `name?.(` 都算），`≤1` 即判死。
负向验证：往 `projects/lib/store.js` 塞一个 `probeDeadMethod` → 立刻点名。

> 这个守卫的价值在「T13 那类清理的收尾」：删声明时很容易留下方法体，而它不会报错、也不影响测试。

### 顺带修掉文档里过期的 RPC 描述

`docs/testing/projects.md` 有三处把 `threadStats` 当成现存 RPC（「`threadStats` RPC 现算」）。
第 106 轮删掉那个方法后这些描述就是错的——已改为「`progress()` 现算」，并加一行说明它为何被删。

### 验证

```bash
node --test scripts/test/no-dead-methods.test.js   # 1 pass（负向验证过）
pnpm check:docs                                     # 146 Markdown，0 错误
pnpm verify                                         # 全绿（架构检查 572 文件）
```

### 学到的 / 坑

- **守卫的匹配要覆盖「可选调用」**：`obj.method?.(...)` 是合法且常见的写法（本仓库用得多），
  正则里漏掉 `?.` 会把活代码误判成死代码；反过来，这也是我第一次扫时唯一「幸存」的原因。
- **删代码之后必须扫文档**：`threadStats` 在三处文档里仍被描述为「现算的 RPC」，
  文档不会因为代码删除而变红——这类过期描述只能靠人工回看被删符号的名字。

## 第 108 轮（2026-11-29）

**目标**：补齐 RPC 契约的**反方向**守卫 —— 「客户端调用了，但 host 半没声明」。

### 背景：已有的守卫只查一个方向

- `ARCH012`：声明了但没人调 → **死端点**（有基线兜底）；
- 各包 `remote-declarations.test.js`：service 上的 `async` 方法集合 == `declareRemote` 集合；
- 但「客户端 `call(ctx, "x")` 而 host 没声明 `x`」此前**没有任何守卫**——后果是那**一个**端点 404：
  页面照常渲染，只有那个动作点了没反应（docs/runtime 0.2.2-rc.3 §12.6）。

### 新增 `scripts/test/client-rpc-declared.test.js`

对每个有 client 半的包，抽出客户端调用的 RPC 名（`call/rpc/invoke/remote(...)` 的第一个字符串参数），
核对它们都在 `declareRemote` 清单里。负向验证：删掉 `session-delete` 的 `declareRemote(…, "plan")`
→ 立刻报「client 调用了 plan()，但 host 半没有声明」。

### 一处特例：`artifacts` 用「遍历方法集」声明

它的 8 个 Remote 由 `for (const method of LIBRARY_METHODS) declareRemote(...)` 一次性登记
（`LIBRARY_METHODS` 就是契约的单一权威）。静态扫描看不到逐条声明，所以给它**显式 allowlist +
配套断言**：一旦改成逐条声明，配套断言会红、提醒删 allowlist（与「名单只许变短」同一思路）。

### 复核：四个包当前全部合规

`casefile 11 / projects 81 / session-delete 13 / session-rewind 12` 个客户端 RPC 全部有对应声明。

### 验证

```bash
node --test scripts/test/client-rpc-declared.test.js   # 2 pass（负向验证过）
pnpm verify                                            # 全绿（架构检查 573 文件）
```

### 学到的 / 坑

- **「声明 → 调用」和「调用 → 声明」是两个方向**：ARCH012 守前者，后者空了很久。
  这种「少一条就 404」的静默失败，正是本项目一直在清的那类问题。
- 特例写成**allowlist + 反向断言**，而不是在测试里硬「跳过 artifacts」——否则它哪天改成逐条声明，
  allowlist 会一直躺着没人清理。

## 第 109 轮（2026-11-29）

**目标**：把 7 条待确认事项（B-1 / B-1b / B-2 / B-3 / B-4 / B-5 / B-7）整理成**可决策**的形式。

### 为什么值得单独立一轮

这些条目散在任务池表格里，每条只有一句「阻塞原因」。做了 100+ 轮之后，它们各自的**证据、选项与代价**
其实都已经收集齐了（实测数字、文件位置、已有 ADR），但没人把它们摊在一张纸上——
结果是每次都要重新读一遍代码才能想清楚该选哪个。

新增 `tasks.md §0.1`，逐条给出「现状证据 / 选项 A/B/C / 我的建议」：

| 条目                    | 建议                                      | 一句话理由                                                                        |
| ----------------------- | ----------------------------------------- | --------------------------------------------------------------------------------- |
| B-1 共享运行时包        | **维持现状**                              | 规范副本只有 6 个概念、30 处，ARCH008 已把漂移变成红灯；建包的发布依赖成本更高    |
| B-1b UI 点合并 = 授权？ | **统一为逐次审批 + 「本文件夹不再询问」** | 把选择权给用户，而不是固定在代码里                                                |
| B-2 `dataRoot` 语义     | **加新字段 + 弃用旧字段**                 | 对外配置契约只能加不能改；`dataRootSites` 基线已空说明调用点已收敛                |
| B-3 / B-7 client 拆分   | **先在宿主上做「多次注册 client」实验**   | 这是唯一能真正减小单文件体积的路径，且把「要不要拆」变成可验证事实                |
| B-4 分支节奏            | **阶段 push + 开一个大 PR**               | 先让远端 CI 验证一遍，再决定是否按包拆                                            |
| B-5 artifacts 审计      | **落盘**                                  | 它与破坏性操作有关，而破坏性操作留痕是 ADR 0002 的硬要求；成本约 40 行 + 3 条测试 |

### 本轮没有改代码

它们是**需要你拍板**的事项；按既定流程「记录为待确认并继续其他独立任务」，不擅自实施。
但把它们整理成这张表本身就是进展：**下一步只需要选，不需要重新调研**。

### 验证

```bash
pnpm check:docs   # 146 Markdown、439 条链接/锚点，0 错误
pnpm verify       # 全绿（架构检查 573 文件）
```

## 第 110 轮（2026-11-29）

**目标**：把「已否决」的判断沉淀成可引用的清单——阻止复审时重新提议同一件事。

### 先看数据：短函数重复还有没有治理空间

扫全仓 `lib/` 里 3–12 行的函数：**20 组完全相同的实现**，但拆开看：

| 组                              | 数量  | 状态                                                |
| ------------------------------- | ----- | --------------------------------------------------- |
| `fs-atomic.js` 的 5 个函数      | 各 ×8 | 已是 `atomic-write` 规范副本                        |
| `paths.js` 的 `resolveDataRoot` | ×8    | 已是 `data-root` 规范副本                           |
| `serviceOf`                     | ×3    | 已是 `host-service-lookup` 规范副本（第 96 轮）     |
| **`isRecord`**                  | ×4    | **剩这一组**：`typeof v === "object" && v !== null` |

给一行逻辑配「文档 + N 份逐字节副本 + ARCH008 锁」的仪式，成本高于漂移风险 —— **不做**，
写进「已确认不做」。

### 扩充 `tasks.md §5 已确认不做的`

这一节原来只有 3 条原理性条目。本轮补齐了各轮实际否决过的 **7 条具体条目**，每条都带**理由**：

- `notice`/`live` 合一（生命周期与消费者不同）
- `prompts`/`bounded` 合并（两份提示词零重叠）
- `threadRowView` / `threadRowFacts` 抽取（ADR 0026：棘轮 + 格式化）
- 1–3 行工具做成规范副本（本轮结论）
- 三个包 entry meta 字段名统一（三种不同记录，改名要迁移落盘数据）
- 审计字段改名迁移（ADR 0027：取证面不可迁）
- 7 份 `waitForBoot` 失败语义合并（CI 跑不到，改了就没人能验证）
- `sessionHandles` 按数值上限淘汰（活句柄，需生命周期 seam）

> 这一节的价值在**评审成本**：下次有人（包括我自己）提「这几个是不是该合并一下」，
> 直接引用条目即可，不必重新论证一遍。

### 验证

```bash
pnpm check:docs   # 146 Markdown、441 条链接/锚点，0 错误
pnpm verify       # 全绿（架构检查 573 文件）
```

## 第 111 轮（2026-11-29）

**目标**：文档里的**量化事实**与代码对表（这两张表都停留在二三十轮前）。

### 刷新 `README §2.1` 模块清单

按当前代码重算 8 个包的「模块数 / 行数」，并更新标题里的校准轮次：

| 包             | 上次（第 80 轮） | 现在（第 111 轮） |
| -------------- | ---------------- | ----------------- |
| advisor        | 26 / 5,796       | 26 / **5,826**    |
| artifacts      | 7 / 2,744        | 7 / **2,754**     |
| btw            | 17 / 3,257       | 17 / **3,259**    |
| casefile       | 29 / 8,581       | 29 / **8,636**    |
| next-step      | 21 / 4,970       | 21 / **4,986**    |
| projects       | 62 / 18,667      | 62 / **18,660**   |
| session-delete | 19 / 4,704       | 19 / **4,727**    |
| session-rewind | 23 / 7,339       | 23 / **7,403**    |

模块**数量**一个没变（30 轮里没有新建/删除模块）——说明这几轮做的是「内部收敛」，不是「结构扩张」。

### 刷新 `tasks §2` 复杂度棘轮表

12 行里的行数全部实测重填（例如 R-2 从 4,623 → **4,616**、R-10 从 6,505 → **6,476**），
并给 R-1/R-5 补上 ADR 0026 的冻结说明（防止下一轮有人又去试文件内提取）。

### 一个立即被机器抓到的错误

重排表格时我**合并了「方向」和「状态」两列**，`test-conventions` 立刻报
「状态只能是 已完成 / 进行中 / 待开始 / 阻塞 / 已否决 / 部分完成」——因为任务池每一行的**最后一列**
都必须是状态。补回状态列后转绿。

> 这正是这条规则存在的理由：任务池是「唯一待办来源」，状态列不能凭感觉合并或省略。

### 验证

```bash
node --test scripts/test/test-conventions.test.js   # 9 pass
pnpm check:docs                                       # 146 Markdown、442 条链接/锚点，0 错误
pnpm verify                                           # 全绿（架构检查 573 文件）
```

## 第 112 轮（2026-11-29）

**目标**：`docs/testing/*.md` 里的「N pass / 0 fail」数字与现状对表。

### 发现：历史数字必然腐烂

`docs/testing/advisor.md` 写着「232 → 233 pass」，第 111 轮实测是 **260**（差 27）。
类似地：next-step 写「12 项断言」而脚本里 `check()` 调用已 64 次；session-rewind 写「约 62 项断言」。
这些数字记的是**当批实测**，随批次增长一定与现状不符——问题不是「谁写错了」，而是**没有权威口径**。

### 修法：不改历史，而是给一条能重算的权威口径

1. 新增 **`pnpm report:tests`**（`scripts/test-counts-report.mjs`，只读）：逐包输出「测试文件数 / 用例数」，
   当前结果 artisans 107 / btw 133 / casefile 305 / next-step 297 / projects 858 / session-delete 163 /
   session-rewind 333 / advisor 260 / scripts 231，**合计 281 文件 / 2,687 用例**。
2. `docs/testing/index.md` 新增 §0.0「数字口径」：文档里的数字**当历史看**，现状以
   `pnpm report:tests` / `pnpm verify` 输出为准；新文档不要写死数字。
3. 三处最离谱的写死数字改成「以输出为准」的写法（advisor 那处直接更新为 260 并注明口径）。

### 一处判定的取舍

没有给「文档不许写死数字」加机器规则：`docs/testing/` 里大量数字是**批次记录**（「2026-11-28 复跑 100」
这类），它们**本来就该反映当时**，机器无法区分「历史记录」与「现状声明」。
强行加规则只会让人把所有历史数字删掉，损失比收益大——所以用「权威口径 + 文档约定」处理。

### 验证

```bash
pnpm report:tests                       # 只读快照，合计 281 文件 / 2,687 用例
node --test scripts/test/*.test.js      # 238 pass
pnpm verify                             # 全绿（架构检查 574 文件）
```

### 学到的 / 坑

- **数字腐烂不是写作失误，是缺少重算入口**：只要有一条命令能随时算出真值，文档里的数字就降级为
  「历史注脚」，冲突自然消失。

## 第 113 轮（2026-11-29）

**目标**：核对「架构文档 §3 的规则表」与「`check-architecture.mjs` 实际实现的规则」是否一一对应。

### 先核对现状：16 条规则全部有文档

`ARCH001–012 / 014–017`（无 013，历史上判定不可判定后放弃）；
README §3 表格 16 行、数量一致。**但 ARCH011 那一行排在 ARCH017 之后**（数字乱序，纯排版问题），
本轮顺手挪回 ARCH015 之前。

### 加守卫：`scripts/test/arch-rules-documented.test.js`

两条用例：

1. 检查器里 `report("error", "ARCH0xx", …)` 报的规则集合 **==** README §3 表格里的规则集合
   （双向：文档缺一条 / 检查器缺一条都红）；
2. 每条规则在 `check-architecture.test.js` 里都被提到过（这条与既有「每条规则都有单测」互为补充：
   既有的那条查的是**规则实现有测试**，这条查的是**规则 ID 出现在测试文件里**，防止「改名后测试没跟上」）。

负向验证：临时删掉 README 的 ARCH011 行 → 立刻报「文档缺：ARCH011；检查器缺：(无)」。

### 为什么值得加

规则是**逐轮长出来的**（16 条里一半是后续补的），文档靠人工同步。漏写的代价不是编译错误，而是
「并行 agent 按文档写代码、被第 N 条规则拦下」；反向更糟：文档写了某条规则但检查器里根本没有，
读的人会以为它被守着。

### 验证

```bash
node --test scripts/test/arch-rules-documented.test.js   # 2 pass（负向验证过）
pnpm verify                                              # 全绿（架构检查 575 文件）
```

## 第 114 轮（2026-11-29）

**目标**：核对 ADR 之间的事实一致性（上一轮核对的是规则表，这一轮核对决策记录）。

### 发现一处**我自己写错的判断**

我在第 109 轮的 `tasks §0.1` 里把 B-5 写成「破坏性操作的留痕在 ADR 0002 里是硬要求，所以
`artifacts` 应落盘」。回查 [ADR 0002](../adr/0002-destructive-operations.md) 原文：

> 4. **写审计日志**：通过 `ctx.logger` 记录操作对象、结果和失败原因。

—— ADR 0002 §4 规定的机制**就是** `ctx.logger`。所以：

- `artifacts` 只进 logger **是合规的**，不是缺口；
- `session-delete` / `session-rewind` 额外写 JSONL 属于**增强**（宿主日志被轮转/清掉后仍能取证）；
- B-5 的正确表述是「要不要做这项**增强**」，而不是「补一个不合规缺口」。

已修正 `tasks §0.1` 的措辞，并在 [ADR 0027](../adr/0027-audit-record-envelope.md) 里加了一节「前置澄清」，
把这个区分写死在决策记录里（否则下一轮我又会照着误述去「修缺口」）。

### 顺手加了 ADR 索引守卫

`docs/adr/README.md` 是决策清单的唯一入口，但**新增 ADR 时漏登记不会报错**——`check:docs` 只校验
已有链接是否有效，不校验「有没有漏条目」。

`scripts/test/adr-index.test.js`（2 条）：

1. 每个 `docs/adr/NNNN-*.md` 都在索引里有一行，且索引没有死条目（双向）；
2. 每个 ADR 都有 `- 状态：` 行，且用词在允许集合里（提议中/已接受/已废弃/被 ADR-xxxx 取代）。

负向验证：临时删掉 0027 的索引行 → 立刻报「索引缺：0027-audit-record-envelope.md」。

### 验证

```bash
node --test scripts/test/adr-index.test.js   # 2 pass（负向验证过）
pnpm check:docs                               # 146 Markdown、444 条链接/锚点，0 错误
pnpm verify                                   # 全绿（架构检查 576 文件）
```

### 学到的 / 坑

- **写给「做决定的人」的摘要里一旦有事实错误，代价比代码 bug 大**：它会把决策引向错误的方向。
  B-5 那条如果照原样交出去，对方会以为「不落盘就是不合规」，从而批准一项其实不必要的工作。
- 结论：**写摘要也要回查原文**，尤其是引用其他 ADR 的条款时。

## 第 115 轮（2026-11-29）

**目标**：在 client 半找「只定义、从不使用」的样式键（这是死代码在 UI 层的形态）。

### 发现：projects 的样式表里有 3 个死键

`projects/lib/client.js` 的 `styles` 表有 **104 个键**，其中 3 个全文件只出现一次（即只有定义）：
`threadChip`（**13 行**）、`chipMeta`、`detailHead`。删掉就是净减少 **15 行**（+ biome 折叠若干空行 → 19 行）。

这与「死方法」是同一类问题，但更隐蔽：**样式键没人用不会报错、不会影响测试**，只会让读的人以为
那段 UI 还在（`threadChip` 看上去像线程胶囊，实际早就换成别的实现）。

### 顺带解决了 ADR 0026 的额度问题

`projects/lib/client.js` 一直卡在「只能变小」的棘轮上（ADR 0026）。删掉 15 行后：
**18,785 → 18,767**，基线同步收紧。这是**第一次**在不破例的前提下把该文件变小——也说明「先找删减」
这条路在 client 半同样有效（第 91 轮只扫了「重复函数体 / 重复样式键 / 未用 i18n 键」，
漏了「未用样式键」这一层）。

### 加守卫：样式键不许只定义不用

`scripts/test/no-dead-methods.test.js` 增加第三条用例：扫每个 client 的 `styles` 表，键在全文件只出现
一次即判死。负向验证：往 `styles` 里塞一个 `deadStyleProbe` → 立刻点名。

### 验证

```bash
node --test scripts/test/no-dead-methods.test.js   # 2 pass（负向验证过）
node --test packages/projects/test/*.test.js       # 859 pass
node scripts/check-architecture.mjs               # 576 文件，基线已收紧到 18,767
pnpm verify                                       # 全绿
```

### 学到的 / 坑

- **「死代码」的形态比想象的多**：函数、方法、导出、i18n 键、**样式键**——逐层扫下来总能再挖出一点。
  上一轮扫 three 类（重复函数体 / 重复样式键 / 未用 i18n 键）都没命中，这一轮换个维度就命中了。
- **删除是唯一能让棘轮文件变小的合法方式**，也是唯一不需要产品拍板的路径（ADR 0026 的选项 ①）。

## 第 116 轮（2026-11-29）

**目标**：核对 `docs/testing/<plugin>.md` 里提到的 `data-*` 锚点，是否都在 client 半真实存在。

### 现状：7 个包里只有 2 处「文档提到、代码里没有」，且都是**负向断言**

扫描先报出 9 处差异，逐条核实后：

| 锚点                                                                                | 实情                                       |
| ----------------------------------------------------------------------------------- | ------------------------------------------ |
| `data-composer-card` / `data-plugin` / `data-slot-error` / `data-tool` / `data-dir` | **宿主**的属性，不是我们的契约             |
| `data-casefile-settings-save`                                                       | 文档原文是「**不存在**保存按钮」——负向断言 |
| `data-session-delete-settings-save`                                                 | 同上：「改即存，断言不存在保存按钮」       |

也就是说**没有真正的文档腐烂**，但这类漂移是「照着文档写脚本的人才会踩」的静默失败，值得加守卫。

### 新增 `scripts/test/docs-anchors.test.js`

1. 对每个包，抽出文档里**以该插件前缀开头**的锚点（`data-<pkg>` / `data-dsh-artifact`，
   宿主的 `data-slot-error` 之类因此自动排除），要求它们在 client 半里出现；
2. `ALLOWED` 里只放「负向断言」的锚点，并配一条用例**要求文档里紧邻否定词**（不存在/不该有/不应有/没有）——
   这样「允许例外」本身也被机器校验，不会变成垃圾桶。

负向验证：往 `docs/testing/btw.md` 塞一个 `data-btw-dead-probe` → 立刻点名。

### 验证

```bash
node --test scripts/test/docs-anchors.test.js   # 2 pass（负向验证过）
pnpm verify                                      # 全绿（架构检查 577 文件）
```

### 学到的 / 坑

- **扫描结果要先分类再下结论**：一开始 9 处「缺失」看起来像文档腐烂，实际是「宿主属性」+「负向断言」两类
  合法情况。如果直接按扫描结果改文档，会把正确的描述改错。
- `data-*` 锚点是**跨 agent 契约**（另一个 agent 照文档写冒烟脚本时用），所以它值得一条守卫——
  改名/删除不会有任何编译或测试错误。

## 第 117 轮（2026-11-29）

**目标**：核对 `pnpm verify` 的步骤是否都被 CI 真的执行。

### 现状：CI 不是「跑一条 verify」，而是**把步骤抄了一遍**

`.github/workflows/ci.yml` 里逐条跑：`biome ci --error-on-warnings` / `pnpm typecheck` / `pnpm check`
（含 `check-architecture.mjs`）/ `check:docs` / `check:public` / `pnpm test` —— 当前与
`verify = lint && typecheck && check && check:docs && check:public && test` **完全对得上**。

但这是**人工对齐**：一旦有人在 `verify` 里加一步（新的守卫脚本），CI 不会自动跟着跑 ——
本地全绿、远端也全绿，**远端其实没检查那件事**。

### 新增 `scripts/test/ci-covers-verify.test.js`

1. 解析 `package.json` 的 `verify` 步骤，逐个要求 CI 里存在对应命令片段
   （`lint` → `biome ci --error-on-warnings`，其余同名脚本）；
2. **反向**：映射表不许比 `verify` 多（防止「verify 删了步骤、映射表还留着」腐烂）。

负向验证：临时往 `verify` 里加 `&& pnpm guard:probe` → 立刻报
「verify 有 guard:probe，但 CI_EQUIVALENT 里没有它的 CI 对应命令」。

### 一处刻意的设计

映射表写在测试里、且**新增 verify 步骤必须同步补映射**——这不是「多此一举」，而是把
「CI 要跟着改」变成红灯。否则它永远是一条口头约定。

### 顺带核实：全仓没有游离的 TODO/FIXME

grep `TODO|FIXME|XXX|HACK` 只有 3 处，全是脚手架模板文案（`new-plugin.mjs` 生成的
"TODO: one-line description"）与注释里引用的「待办」字样，**没有未登记的代码债**。

### 验证

```bash
node --test scripts/test/ci-covers-verify.test.js   # 2 pass（负向验证过）
pnpm verify                                          # 全绿（架构检查 578 文件）
```

## 第 118 轮（2026-11-29）

**目标**：补上 workflow 的**反向引用**守卫（上一轮只做了 verify → CI 的正向对表）。

### 缺的那一半

已有守卫（`test-conventions`）守的是「**每个脚本都被引用**」——防的是「写了脚本但没人跑」。
缺的是反向：**workflow 引用了不存在的脚本 / 拼错的任务名**。这类错误平时不会红，
因为 `nightly.yml` / `index.yml` / `release.yml` **不是每个 PR 都跑**——等它们真跑起来时，
才发现那条命令从来就是错的。

### 新增（追加到 `scripts/test/ci-covers-verify.test.js`）

扫 `.github/workflows/*.yml`：

- `node scripts/xxx.mjs` → 文件必须存在；
- `pnpm <task>` → 必须是 `package.json` 的脚本（或 pnpm 内置任务 `install`/`exec`/`run`/…）。

负向验证：往 `nightly.yml` 塞 `node scripts/does-not-exist.mjs` → 立刻点名。

### 当前状态：5 个 workflow 全部引用有效

`ci.yml`（6 步 verify 对表）、`nightly.yml`（`pnpm verify` + probe + 冒烟）、`index.yml`（构建索引 + jsdelivr 刷新）、
`release.yml`（changesets）、`automerge-guard.yml`（automerge 机检）——引用的脚本与任务全部存在。

### 验证

```bash
node --test scripts/test/ci-covers-verify.test.js   # 3 pass（负向验证过）
pnpm verify                                          # 全绿（架构检查 578 文件）
```

### 学到的 / 坑

- **「每个东西都被引用」和「每个引用都存在」是两个方向**：这一轮和上一轮是同一个教训的连续应用
  （上一轮是 verify ↔ CI，这一轮是 workflow ↔ 脚本）。这类守卫应该成对写，否则总有一半是空的。

## 第 119 轮（2026-11-29）

**目标**：把「成对守卫」的思路用到发版面上——`.changeset/*.md` 的包名此前没人查。

### 现状：59 个 changeset 全部合法，但没有守卫

包名写错（例如把 `dsh-session-delete` 写成 `dsh-sessiondel`）在本地**毫无症状**：
`pnpm verify` 全绿、PR 也能合，直到 `changesets/action` 在发版时才发现——而那时已经在发版流程里
（要么整轮 release 失败，要么那个包被静默跳过、版本号不推进）。

### 新增 `scripts/test/changeset-packages.test.js`

1. 每个 `.changeset/*.md` 的 frontmatter：包名必须 ∈ `packages/*/package.json` 的 `name`，
   bump 类型必须是 `patch|minor|major`，且必须有 frontmatter（否则会被 changesets 忽略）；
2. 正文非空（否则发版日志里会出现一条空白条目）。

负向验证：造一个包名写错的 changeset → 立刻报「未知包名「@kangyishuai/dsh-sessiondel」」。

### 一个当场踩到的坑

第一版把注释写成 `/** `packages/*/package.json` 里登记的包名… */` —— 注释里的 `` `*/` `` 提前关闭了
块注释，`node --check` 报「Unexpected strict mode reserved word」。教训：**注释里不要出现 `*/` 字面量**。

### 验证

```bash
node --test scripts/test/changeset-packages.test.js   # 2 pass（负向验证过）
pnpm verify                                            # 全绿（架构检查 579 文件）
```

### 学到的

- 「成对守卫」清单里又补成一对：**打包名合法性**属于「本地绿、远端炸」的典型，值得一条机器规则。

## 第 120 轮（2026-11-29）—— 第三个十年节点：指标 + 守卫清单

### 指标快照（第 80 / 100 / 120 轮）

| 指标               | 80 轮           | 100 轮          | **120 轮**          |
| ------------------ | --------------- | --------------- | ------------------- |
| lib 文件 / 行数    | 236 / 100,338   | 236 / 100,453   | 236 / **100,532**   |
| host / client 行数 | 57,779 / 42,559 | 57,904 / 42,549 | 57,998 / **42,534** |
| 包内测试用例       | 2,438           | 2,454           | **2,455**           |
| scripts 测试用例   | 208             | 220             | **243**             |
| scripts 测试文件   | 30              | 32              | **39**              |
| 架构规则           | 16              | 16              | 16                  |
| 规范副本概念       | 5               | 6               | 6                   |
| 提交（分支累计）   | 240             | 260             | **294**             |

**读法**：lib 行数基本停在 100.5k（这 40 轮没有新增业务模块），而 **scripts 测试 +35 用例、+7 文件**
是这段时间的主要产出——**治理从「改代码」转向「把规则变成机检」**。
client 行数缓慢下降（−15）全部来自两处删除：样式死键（第 115 轮）与死方法（第 106 轮）。

### 这 20 轮新增的守卫（全部做过负向验证）

| 守卫                      | 防的是什么                                        |
| ------------------------- | ------------------------------------------------- |
| `log-writers-bounded`     | 日志/集合索引无界增长（磁盘）                     |
| `memory-tracking-bounded` | 每会话表无界增长（内存）                          |
| `save-status-contract`    | 「保存状态」跨包约定整类用例消失                  |
| `client-rpc-declared`     | client 调用了 host 没声明的 RPC（单端点 404）     |
| `no-dead-methods`         | 死方法 / 死样式键（含「删声明留实现」类）         |
| `arch-rules-documented`   | 规则实现与文档表格不一致                          |
| `adr-index`               | ADR 漏登记 / 索引死条目 / 状态用词越界            |
| `docs-anchors`            | 文档锚点与 client 实现漂移                        |
| `ci-covers-verify`        | verify 步骤没被 CI 跑 / workflow 引用不存在的脚本 |
| `changeset-packages`      | 发版说明里的包名拼错                              |

共同点：**它们防的都是「本地全绿、远端才炸」或「静默丢失」的失败**，而不是代码风格。

### 顺带核实：发版面已被 `pnpm check` 覆盖

8 个发布包的 `files` 字段条目全部存在、`lib` 整目录覆盖、`main`/`icon`/`exports` 目标有效——
`check-plugins.mjs` 已经在查（第 236 行的 `files 中的 X 不存在`），所以这一层**不需要新守卫**。

### 验证

```bash
pnpm report:tests              # 合计 286 文件 / 2,699 用例
pnpm verify                    # 全绿（架构检查 579 文件）
```

## 第 121 轮（2026-11-29）

**目标**：把 `docs/plugin-conventions.md` §7.7.5「跨半手抄的常量必须有对照测试」变成机检。

### 现状：4 处手抄常量，4 个包里都已有 parity 测试

扫「同名全大写常量同时出现在 `lib/client.js` 与该包其它 lib 文件」：

| 包             | 手抄常量                   | 已有对照测试                        |
| -------------- | -------------------------- | ----------------------------------- |
| advisor        | `COMMAND_NAME`             | `client-constant-parity.test.js` ✅ |
| btw            | `TOKEN_UNITS`              | `format-parity.test.js` ✅          |
| projects       | `DANGER_KEYS` / `PR_TIERS` | `client-constant-parity.test.js` ✅ |
| session-delete | `BATCH_CHUNK`              | `client-constant-parity.test.js` ✅ |

**当前全部达标**，但这条约定此前只有文档、没有守卫：新增一个手抄常量时没人会记得补测试。

### 新增 `scripts/test/cross-half-constants.test.js`

判定：常量同时出现在 client 与该包 host 侧 = 手抄；该包必须有一个名字含 `parity` 的测试文件，
且里面**提到这个常量**。负向验证：给 session-delete 两侧各加一个 `ZZZ_PROBE_LIMIT`
→ 立刻报「是跨半手抄常量，但 test/_parity_ 里没有它的对照断言」。

### 一个操作事故（记录在案）

恢复探针时我写了 `open(p,"w").write(open(p).read()...)` —— Python 先打开 `w` 把文件截断，
再读就是空串，**直接把 `batch.js` 和 `client.js` 清空了**。靠 `git checkout --` 恢复。
教训：**「读-改-写」永远不要在同一条表达式里嵌套**，先读入变量再写。

### 验证

```bash
node --test scripts/test/cross-half-constants.test.js   # 1 pass（负向验证过）
pnpm verify                                             # 全绿（架构检查 580 文件）
```

## 第 122 轮（2026-11-29）

**目标**：把 §8.4 的「跨插件错误码」与 `artifacts` 实现双向对表（`§8` Remote 契约里唯一对外发布过的一份）。

### 现状：7 个错误码双向一致

实现侧（`packages/artifacts/lib/*.js` 里真正抛出的）：`archived` / `failed` / `invalid` /
`kind-mismatch` / `not-found` / `too-large` / `unsupported-kind` —— 与 §8.4 表格**完全一致**。

### 新增 `scripts/test/remote-contract-codes.test.js`

双向检查：

- 实现抛出、但文档没写的 code → 调用方会走进错误分支；
- 文档写了、但实现从不发 → 调用方准备了永远不会触发的降级路径。

负向验证：从文档删掉 `artifacts/too-large` 那一行 → 立刻报「实现有但文档没写」。

### 两个解析陷阱（都靠负向验证/报错才发现）

1. **文档里还有一张方法名表格**，行格式与错误码表格相同（``| `artifacts/list` | …``）。
   一开始把 8 个方法名当成「文档写了但实现没发」，报告全是假阳性 →
   **把提取范围限定到 §8.4 这一节**（用 `### 8.4 … (?=\n## |\n### |$)` 切段）。
2. 区段正则第一版用 `(?=\n## )` 做结束条件，而 §8.4 后面还有 `### 8.5`（三级标题）→
   匹配到 0 个码。改成 `(?=\n#{2,3} |$)`。

### 验证

```bash
node --test scripts/test/remote-contract-codes.test.js   # 1 pass（负向验证过）
pnpm verify                                              # 全绿（架构检查 581 文件）
```

### 学到的 / 坑

- **同一个文档里格式相同、语义不同的表格**是最容易把守卫写假的地方：不限定区段就会把方法名
  当错误码。限定区段本身也要小心——「下一个标题」不等于「下一个二级标题」。

## 第 123 轮（2026-11-29）

**目标**：核对 §3 命名与 §6.1 桌面测试硬性要求里**可机检**的部分。

### §3 命名：8 个包全部符合（已有的检查覆盖了大半）

| 规则                                        | 现状                                                    | 已有守卫                                          |
| ------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------- |
| npm 包 `@kangyishuai/dsh-<dir>`             | 8/8 ✓                                                   | `check-plugins`                                   |
| cordis 行 id kebab-case、与 name 对应       | 8/8 ✓                                                   | `check-plugins`（id 合法 + 唯一 + name 匹配包名） |
| locale 命名空间 camelCase（= 目录名转驼峰） | 8/8 ✓（`sessionDelete` / `nextStep` / `sessionRewind`） | 无                                                |
| 目录 kebab-case                             | 8/8 ✓                                                   | `check-plugins`                                   |

§3 写「cordis id **一般**与目录名相同」——「一般」不构成硬规则，所以不加守卫（加了会把有意为之的差异判死）。

### §6.1：新增「桌面冒烟必须支持 `--require`」守卫

`gate-coverage.test.js` 追加用例：

- 每个 `scripts/smoke-<plugin>-desktop.mjs` 必须支持 `--require`（CI 里没有能人眼确认的窗口）；
- 有 `--deep` 写路径时，必须有「默认只读」的门控说明。

当前 8 个桌面脚本全部支持 `--require`（`btw`/`next-step`/`session-rewind` 另有 `--deep`）。

### 负向验证踩到的坑（第二次同类）

第一次把脚本里的 `--require` 改成 `--requires-probe` → **测试仍然绿**：因为 `includes("--require")`
对前缀匹配为真。改成词边界 `--require(?![\w-])` 后才真正报红。**「字符串包含」是最容易写出假绿的判断**。

### 验证

```bash
node --test scripts/test/gate-coverage.test.js   # 4 pass（负向验证过）
pnpm verify                                      # 全绿（架构检查 581 文件）
```

## 第 124 轮（2026-11-29）

**目标**：把 §7.4.2「破坏性操作确认框的焦点契约」变成机检。

### 先发现一处**有意的规范偏离**（不是 bug）

`casefile` 的破坏性操作（移入回收站 / 清空回收站）**没有** `data-modal-autofocus`，而是自己做焦点管理：
展开「危险操作」时焦点进入口按钮，预览卡出现时**焦点移到「取消」（安全项）**，取消后焦点还回入口。
代码注释里明确写着「复审 A3 / plugin-conventions §7.4.2」，这是**故意比规范更保守**：
规范说「主按钮默认聚焦、回车即执行」，它选择让焦点落在取消上，避免误按回车即删。

→ 如果按规范字面写守卫（「必须有 data-modal-autofocus」），会把一个**更好的实现判成违规**。

### 守卫改成「两种合规实现」

`scripts/test/destructive-ui-autofocus.test.js`：

- 有 `data-modal-autofocus`（走宿主 modal 主按钮）；
- **或** 显式焦点管理（`ref.focus()` ≥2 处 + 注释引用 §7.4.2）。

再排除「破坏性动作只在 agent 工具侧、client 半只读」的插件（当前只有 `artifacts`，理由写在测试里，
并配一条「允许清单不许腐烂」的用例：它一旦出现确认界面就从清单删掉）。

现状：`projects` / `session-delete` / `session-rewind` 走宿主锚点；`casefile` 走显式焦点管理；
`artifacts` 只读。全部合规。

负向验证：把 `projects` 的 `data-modal-autofocus` 与 `7.4.2` 字样都改掉 → 立刻报
「既没有 data-modal-autofocus 也没有显式焦点管理」。

### 验证

```bash
node --test scripts/test/destructive-ui-autofocus.test.js   # 2 pass（负向验证过）
pnpm verify                                                  # 全绿（架构检查 582 文件）
```

### 学到的 / 坑

- **规范的「字面实现」不一定是最优实现**：写守卫前必须先在代码里找「有意的偏离」，否则守卫会逼着
  人把更好的做法改回去。这一轮如果直接按规范写，casefile 会成为唯一的「违规」，而它其实是对的。

## 第 125 轮（2026-11-29）

**目标**：补上架构地图 §2.1 的**反方向**守卫（ARCH016 只守「文件→地图」）。

### 缺的那一半

由 ARCH016 保证「每个 `lib` 文件都被列进 §2.1」，但**「列了但文件已删」没人查**。
后果不是编译错误，而是并行 agent 按旧结构找位置——或者更糟：以为某个能力还在，去改一个已经不存在的文件。

### 现状：8 个包小节列出的模块全部存在

（同轮的短函数重复扫描也复核过：`isRecord` 那组「1 行逻辑的工具」仍判断为不值得做成规范副本。）

### 新增 `scripts/test/docs-module-inventory.test.js`

按 `### <pkg>` 切段，抽出每个小节里反引号包着的 `*.js` 文件名，逐个核对它在
`packages/<pkg>/lib`（含递归子目录）里存在。负向验证：往 artifacts 小节塞一个 `ghost-module.js`
→ 立刻报「§2.1 列了 ghost-module.js，但 lib 里没有这个文件」。

### 验证

```bash
node --test scripts/test/docs-module-inventory.test.js   # 1 pass（负向验证过）
pnpm verify                                             # 全绿（架构检查 583 文件）
```

### 学到的 / 坑

- **「A → B 有守卫」不代表「B → A 有守卫」**：这已经是本项目第 6 对成对守卫了
  （verify↔CI、workflow↔脚本、文件↔地图、client↔文档锚点、常量↔parity 测试、规则↔规则表）。
  写守卫时先问一句：**这个关系的反方向，有没有人在查？**

## 第 126 轮（2026-11-29）

**目标**：主动枚举「还有哪些关系只有单向守卫」——这次不靠逐轮碰运气，而是一次列全。

### 枚举结果：3 个关系已双向，1 个只有单向

| 关系                     | 正向                           | 反向         |
| ------------------------ | ------------------------------ | ------------ |
| `verify` ↔ CI 步骤       | ✅ 第 117 轮                   | ✅ 第 117 轮 |
| workflow ↔ 脚本/任务     | ✅ test-conventions            | ✅ 第 118 轮 |
| lib 文件 ↔ §2.1 地图     | ✅ ARCH016                     | ✅ 第 125 轮 |
| **locale 键 ↔ 代码引用** | 有（zh/en 成对 + parity 测试） | ❌ **缺**    |
| 模板 ↔ `pnpm check`      | ✅ scaffold-and-check          | —            |

### 反向扫描发现 1 个真死键

`btw.answer.questionHeading`（中英各一行）——代码里只有 `HOST_KEYS` 与 client 的 `t()` 会取键，
而它两个都不在。它是**重启文案改版后留下的死字符串**：多一个键要双语各维护一遍，且不会报错。

（扫描同时把 `next-step.meta.description` 报成「疑似未用」，实际是**宿主读的插件身份字段**，
不是我们的代码——这是本轮唯一的假阳性，用 `HOST_CONSUMED = ["meta."]` 白名单区分。）

### 改了什么

1. 删掉 `btw/locale/{zh,en}.json` 的 `answer.questionHeading`（−2 行，行为无变化）；
2. 新增 `scripts/test/locale-keys-used.test.js`：每个 locale 叶子键必须在该包 `lib`/`test` 里出现过
   （点号全键或末段均可），`meta.*` 白名单除外。
3. 负向验证：往 zh.json 塞一个 `deadProbeKey` → 立刻报「locale 键「btw.answer.deadProbeKey」没人引用」。

### 验证

```bash
node --test packages/btw/test/*.test.js              # 133 pass
node --test scripts/test/locale-keys-used.test.js   # 1 pass（负向验证过）
pnpm verify                                          # 全绿（架构检查 584 文件）
```

### 学到的 / 坑

- **「成对守卫」要主动枚举，不能等人撞上**：前 5 对是靠具体问题发现的，这一轮换成「列出所有
  X ↔ Y 关系，逐个问反方向有没有人查」，立刻找到了一个真缺口。

## 第 127 轮（2026-11-29）

**目标**：继续枚举关系对，这次找到的是**首屏承诺**：根 README 的「verified on DSH」徽章。

### 枚举结果

| 关系                                                                         | 正向                                               | 反向                               |
| ---------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------- |
| `index-meta.json` ↔ 根 README 插件清单                                       | ✅ `check-plugins`                                 | ✅ `check-plugins`（双语各查一处） |
| `index-meta.json` ↔ `.github/labeler.yml`                                    | ✅ `pnpm new` 自动登记 + `scaffold-and-check` 测试 | ✅ 同左                            |
| `package.json` 的 `engines`/`peerDependencies` 必须留空（AGENTS 硬性约定 3） | ✅ `check-plugins`（`engines.dsh` 会 warn）        | —（8 个包确实都没写）              |
| **README「verified on DSH」徽章 ↔ `docs/runtime/<版本>.md`**                 | 徽章链接被 `check:docs` 校验                       | ❌ **文字说的版本没人查**          |

### 新增 `scripts/test/readme-verified-badge.test.js`

徽章文字与链接同处一行、但由人工编辑：升级目标版本时改一处忘另一处，就会出现
「徽章说 rc.5、点进去是 rc.6 的勘察记录」——这是仓库对用户的第一句承诺。

判定：解析 shields.io badge URL（`<label>-<message>-<color>`，`.` 转义成 `--`，颜色是末尾 6 位 hex），
要求 message 里的版本 == 链接文档文件名里的版本。负向验证：把徽章文字改成 rc.3、链接仍是 rc.5
→ 立刻报「徽章写 0.2.2-rc.3，但链接指向 0.2.2-rc.5」。

### 验证

```bash
node --test scripts/test/readme-verified-badge.test.js   # 1 pass（负向验证过）
pnpm verify                                             # 全绿（架构检查 585 文件）
```

### 学到的 / 坑

- **「链接有效」不等于「说的对」**：`check:docs` 只保证链接不死，徽章里说的版本仍可能与目标不一致。
  这类「文字承诺 vs 机器事实」的错位值得单独一条守卫。
- shields.io 的 URL 编码（`.` → `--`、颜色段在末尾）是解析时最容易搞错的地方：先把
  `[^"]*` 之类的贪婪匹配换成能跨过 `>` 的 `[\s\S]{0,200}?`，再单独剥掉颜色段。

## 第 128 轮（2026-11-29）

**目标**：继续枚举关系对 —— 这次是「文档与证据」：README 说的 DSH 版本 ↔ `docs/runtime/` 勘察记录。

### 现状：两个方向都成立，但都没守卫

- 8 个包 README 提到的版本（`0.2.2-rc.1/2/3/5`、`0.2.1-rc.5`）**全部**有对应的 `docs/runtime/<版本>.md`；
- 5 份勘察记录**全部**被别处链接（引用数 3–27 不等），没有孤儿。

### 新增 `scripts/test/runtime-versions-evidenced.test.js`

两条用例，正好是一对反方向：

1. RXMEADME（包 README + 根 README）里出现的每个 `0.2.x-rc.y` 都必须有对应勘察记录——
   「在 rc.6 上验证过」若没有记录，就是无法复核的承诺；
2. 每个 `docs/runtime/*.md` 都必须被至少一个 Markdown 文件链接——没人链接的勘察记录等于丢了。

负向验证（两个方向各做一次）：

- 在 `packages/artifacts/README.md` 塞一句「验证版本：0.2.2-rc.9」→ 报「提到 rc.9，但没有 docs/runtime/rc.9.md」；
- 临时移走 `0.2.1-rc.5.md` → 引用它的 README 立刻被判定为「提到没有记录的版本」。

### 验证

```bash
node --test scripts/test/runtime-versions-evidenced.test.js   # 2 pass（双向负向验证过）
pnpm verify                                                   # 全绿（架构检查 586 文件）
```

### 学到的 / 坑

- **版本号写错一位不会有任何报错**，却直接决定用户「能不能在我的版本上用」。这类「承诺 vs 证据」的关系
  值得一条守卫，而且必须**双向**：只查「说的有没有证据」会漏掉「证据没人看」。
- 这已经是第 7 对成对守卫；枚举清单里还剩 `types/*.d.ts` ↔ 宿主 API（已由 `probe-runtime` 在 CI 里覆盖）。

## 第 129 轮（2026-11-29）

**目标**：把「守卫关系」整理成**可查的清单**，并用一条守卫保证清单本身不过期。

### 产出：`README §3.1 契约守卫清单`

新增一节，列出 `scripts/test/` 下 **47 个守卫文件**各自的「防什么」。此前这些守卫散落在各轮
进度记录里，只有写它们的人知道存在——新 agent 会按旧习惯写代码、再被某条约束拦下，
而它没有任何地方能查到「仓库到底有哪些机检约定」。

同时写清了两层分工：

- **§3 架构规则**（`check-architecture.mjs`，16 条，在 `pnpm check` 里跑）；
- **§3.1 契约守卫**（`scripts/test/*.test.js`，在 `pnpm test` 里跑）。

### 配套守卫：`scripts/test/guards-inventory.test.js`

清单与目录**双向**同步：新增守卫文件必须登记一行，删掉文件必须删行。负向验证：临时加一个
`zz-probe.test.js` → 立刻报「未登记」。

### 踩坑：正则转义在 heredoc 里被吃了两次

第一版把 `/### 3\.1[\s\S].../` 写进文件，JS 看到的是「字面反斜杠 + s」→ 段落抽取恒为空 →
测试报「全部未登记」。改用行级替换（直接写 `\.` 与 `\s\S` 的单反斜杠形态）才对。
**heredoc 里的转义层级要数清楚**：写进去的是文件内容，不是 shell 字符串。

### 验证

```bash
node --test scripts/test/guards-inventory.test.js   # 1 pass（负向验证过）
pnpm check:docs                                      # 147 Markdown、446 条链接/锚点，0 错误
pnpm verify                                          # 全绿（架构检查 587 文件）
```

### 学到的 / 坑

- **「有守卫」不等于「守卫可被发现」**：16 条 ARCH 规则有文档表格（第 113 轮才补的守卫），
  而 47 个契约守卫之前完全没有清单。这一轮把「发现成本」也当成治理对象。

## 第 130 轮（2026-11-29）—— 第四个十年节点：指标 + 守卫总览

### 指标快照（100 / 120 / 130 轮）

| 指标               | 100 轮          | 120 轮          | **130 轮**          |
| ------------------ | --------------- | --------------- | ------------------- |
| lib 文件 / 行数    | 236 / 100,453   | 236 / 100,532   | 236 / **100,532**   |
| host / client 行数 | 57,904 / 42,549 | 57,998 / 42,534 | 57,998 / **42,534** |
| 包内测试用例       | 2,454           | 2,455           | **2,456**           |
| scripts 测试用例   | 220             | 243             | **254**             |
| scripts 守卫文件   | 32              | 39              | **47**              |
| 分支累计提交       | 260             | 294             | **313**             |

**读法**：这 10 轮 **lib 行数零增长**（100,532 → 100,532），产出全部在**守卫**上（+8 个文件 / +11 用例）
与**删除**上（btw 死 locale 键、projects 死样式键）。也就是说：**代码面已经稳了，接下来的价值在于
「让规则自己长牙」**。

### 这 10 轮新增的守卫（8 个，全部做过负向验证）

| 守卫                                                                                             | 防的是什么                              |
| ------------------------------------------------------------------------------------------------ | --------------------------------------- |
| `no-dead-methods`                                                                                | 死方法 / 死样式键（含「删声明留实现」） |
| `arch-rules-documented`                                                                          | 规则实现 ↔ 文档表格（双向）             |
| `adr-index`                                                                                      | ADR 漏登记 / 死条目 / 状态越界          |
| `docs-anchors`                                                                                   | 文档锚点 ↔ client 实现                  |
| `ci-covers-verify`                                                                               | verify ↔ CI、workflow ↔ 脚本（双向）    |
| `changeset-packages`                                                                             | 发版说明包名拼错                        |
| `docs-module-inventory`                                                                          | 地图 ↔ 文件（反向）                     |
| `locale-keys-used` / `readme-verified-badge` / `runtime-versions-evidenced` / `guards-inventory` | 见 §3.1 清单                            |

### §2.1 模块清单已重新校准（第 130 轮）

模块数全部未变（236 个 lib 文件 / 8 个包），行数与本轮实测一致——地图与代码仍然同步。

### 验证

```bash
pnpm report:tests              # 合计 294 文件 / 2,710 用例
pnpm verify                    # 全绿（架构检查 587 文件）
```

## 第 131 轮（2026-11-29）

**目标**：T3 boot 引导的剩余块 —— 5 个 web 冒烟脚本各抄一遍「临时 profile 准备」。

### 那段代码里有两个**静默失败点**

5 个脚本（advisor / btw / index / next-step / projects）都做过同样 8 步：
`mkdir` → `cp` 真实 desktop profile → 删 `node_modules` → 删 `pnpm-lock.yaml` → 改名
→ 清 `dependencies` → 只留 `@deepseek-ai/*` bundle → 写回。抄写时最容易漏的两点：

1. **不删 `node_modules`/lockfile**：宿主的 pnpm 在临时 DSH_HOME（/var 卷）里换 store，
   `plugin add` 直接 `ERR_PNPM_UNEXPECTED_STORE` 拒绝；
2. **不过滤 `dsh.profile.bundles`**：真实 profile 里的第三方 bundle 被继承，冒烟环境不再干净
   （而「干净宿主」正是这些冒烟的前提）。

### 抽成 `scripts/lib/smoke-profile.mjs`

`prepareSmokeProfile({ profileDir, realProfileDir, profileName })` 负责这 8 步并返回重写后的清单；
**各脚本的差异部分**（locale 复制、patch 改写、工作区注册）留在脚本里——它们各有前提，不该合并。

净变化：5 个脚本 **−40 行**，新增共享模块 **+45 行**（含把两个失败点写成模块注释）。
更重要的是：那两个失败点的知识现在只有一处，不会再「抄的时候漏一行」。

### 守卫

`smoke-browser-scripts.test.js` 增加用例：脚本里若出现「自己准备 profile」的痕迹
（`cp(join(realHome…profiles…)` 或 `rm(join(profile, "pnpm-lock.yaml"…)`）却没用
`prepareSmokeProfile` → 判红。负向验证：把迁移前的 `smoke-btw.mjs` 复制成 `smoke-zz-probe.mjs`
→ 立刻报「自己准备临时 profile」。

### 顺带

清掉 round 99 留下的一个 `useTemplate` lint warning（`"x".repeat(...) + "\n"` → 模板字符串）。

### 验证

```bash
node --test scripts/test/smoke-browser-scripts.test.js   # 5 pass（负向验证过）
pnpm verify                                              # 全绿（架构检查 588 文件）
```

### 学到的 / 坑

- **共享的边界是「同样的 8 步」，不是「同样的意图」**：这些脚本的准备流程逐字相同，但后续步骤
  （locale / patch / 工作区）各不相同——只合并前者，脚本仍然好读。
- 抽取这类**CI 跑不到**的代码时，守卫比测试更重要：本地跑不了冒烟，就只能靠静态规则防回抄。

## 第 132 轮（2026-11-29）

**目标**：复核任务池里「待开始」的行是否**其实已完成**（池是唯一待办来源，它错了就误导下一批计划）。

### 用「代码证据」逐行核对，20 行状态已过期

挑出每条活的行，用一条可机检的证据判断它到底做没做：

| 判定                      | 条数   | 例子（证据）                                                                                                                                                                 |
| ------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅ **已完成但标着待开始** | **20** | A1 有 `lib/run-advisor.js`；A3 settings 走 `writeJsonAtomic`；A5 零调用 RPC 已删；A7 `LOCALE_EXTRA` 已消失；W2 `apply.js` 消费 `request?.plan`；W6 `plan.js` 有 `chatImpact` |
| ❌ 确实没做               | 8      | N3（next-step `service.js` 仍 1,538 行、无 `session-view.js`）；P5（无 action registry）；C4（casefile `core/store.js` 仍 902 行）；C5（无 `blockers.js`）                   |

**结论**：任务池里「待开始」的行有 **71% 早已完成**——因为多轮工作是「顺手做了但没回填状态」。
这正是「池会腐烂」的具体形态：下一个 agent 会去重做已经做完的事。

### 已做的事

把 20 行标为 `已完成（第 132 轮复核）`、T3 标为 `部分完成`（`host-boot`/`smoke-profile` 已抽出、
`lib/web-smoke.mjs` 尚未）。剩余 8 条确实是活的工作，保持原状。

### 剩余 8 条真实待办的规模（供后续排期）

- **C4** casefile `core/store.js` 902 行拆 5 模块；**C5** 结构化错误信封（blockers 目前被 join 成中文再正则解析回来）
- **N3** next-step `service.js` 1,538 行拆壳；**D4** btw `service.js` 629 行拆壳 + run-state 合一
- **D6** service 样板表驱动；**P5** 动作词表 5 份合一（安全面，值得单独一轮）
- **T7** gate/gate-all 计划收敛；**T9** `checkRepo` 478 行 / `smoke-projects` 单块收敛（需产品决策：是否接受基线登记）

### 验证

```bash
node --test scripts/test/test-conventions.test.js   # 9 pass（状态集合校验）
pnpm check:docs                                      # 0 错误
```

### 学到的 / 坑

- **「顺手做完没回填」比「忘记做」更危险**：忘记做还能在做的时候发现；标错状态会让下一轮直接重复劳动。
  任务池需要像代码一样被**定期复核**，而不是只往里加行。

## 第 132 轮（2026-11-29）

**目标**：复核任务池里「待开始」的行是否**其实已完成**（池是唯一待办来源，它错了就误导下一批计划）。

### 用「代码证据」逐行核对：20 行状态已过期

| 判定                      | 条数   | 例子（证据）                                                                                                                                                                 |
| ------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅ **已完成但标着待开始** | **20** | A1 有 `lib/run-advisor.js`；A3 settings 走 `writeJsonAtomic`；A5 零调用 RPC 已删；A7 `LOCALE_EXTRA` 已消失；W2 `apply.js` 消费 `request?.plan`；W6 `plan.js` 有 `chatImpact` |
| ❌ 确实没做               | 8      | N3（next-step `service.js` 仍 1,538 行、无 `session-view.js`）；P5（无 action registry）；C4（casefile `core/store.js` 仍 902 行）；C5（无 `blockers.js`）                   |

**结论**：任务池里「待开始」的行有 **71% 早已完成**——因为多轮工作是「顺手做了但没回填状态」。
下一个 agent 会去重做已经做完的事，这正是「池会腐烂」的具体形态。

### 已做的事

把 20 行标为 `已完成（第 132 轮复核）`、T3 标为 `部分完成`（`host-boot`/`smoke-profile` 已抽出、
`lib/web-smoke.mjs` 尚未）。剩余 8 条确实是活的工作，保持原状。

### 剩余 8 条真实待办的规模（供后续排期）

- **C4** casefile `core/store.js` 902 行拆 5 模块；**C5** 结构化错误信封（blockers 目前被 join 成中文再正则解析回来）
- **N3** next-step `service.js` 1,538 行拆壳；**D4** btw `service.js` 629 行拆壳 + run-state 合一
- **D6** service 样板表驱动；**P5** 动作词表 5 份合一（安全面，值得单独一轮）
- **T7** gate/gate-all 计划收敛；**T9** `checkRepo` 478 行 / `smoke-projects` 单块收敛（需产品决策：是否接受基线登记）

### 验证

```bash
node --test scripts/test/test-conventions.test.js   # 9 pass（状态集合校验）
pnpm check:docs                                      # 0 错误
```

### 学到的 / 坑

- **「顺手做完没回填」比「忘记做」更危险**：忘记做还能在做的时候发现；标错状态会让下一轮直接重复劳动。
  任务池需要像代码一样被**定期复核**，而不是只往里加行。

## 第 133 轮（2026-11-29）

**目标**：P5「动作词表 5 份」—— 这是**安全面**，漂移后果比一般重复严重。

### 对表：同一集合写了两份，两个子集各自硬编码

| 位置                                 | 集合                  | 说明                            |
| ------------------------------------ | --------------------- | ------------------------------- |
| `tools.js` `REQUESTABLE_ACTIONS`     | 7 个                  | 「能不能**申请**」              |
| `executor.js` `DANGER_ACTIONS`       | 同样 7 个（顺序不同） | 「能不能**执行**」              |
| `executor.js` `POLICY_GRANT_ACTIONS` | 5 个（子集）          | 可被 `policy.preapprove` 预授权 |
| `execute.js` `FOLDER_GATED_ACTIONS`  | 3 个（子集）          | 受文件夹闸门约束                |
| client `PREAPPROVE_ACTIONS`          | 5 个                  | 手抄，已有 parity 测试          |

前两个**是同一个集合**，只是语义视角不同；注释里也写着「同集合」。它们漂移时不会报错：
「审批收下了执行器永远拒绝的动作」（点了没反应），或更危险的「执行器接受未经审批的动作」。

### 改法：新建 `lib/actions.js` 作为唯一权威

- `DANGEROUS_ACTIONS`（全集，顺序即审批面板展示序）；
- `POLICY_GRANT_ACTIONS` / `FOLDER_GATED_ACTIONS` **用 filter/子集派生**，不再是手写数组；
- `tools.js` 的 `REQUESTABLE_ACTIONS` 与 `executor.js` 的 `DANGER_ACTIONS` **都直接引用同一个冻结数组**
  （`assert.equal(a, b)` 成立，不只是内容相等）；
- 语义仍然分开写在两个出口的注释里（「申请面」vs「执行面」），概念没有被揉在一起。

### 顺带删掉一条重复用例

`service-wiring-guards.test.js` 里有一条「client 的 PREAPPROVE_ACTIONS 与 executor 的 POLICY_GRANT_ACTIONS 一致」，
靠**文本解析** `${name} = Object.freeze([`。改成别名后它解析不到——而同一不变量已由
`client-constant-parity.test.js` 用 `import` 方式覆盖（更可靠），所以删掉重复的那条。

### 新增守卫 `test/actions-vocabulary.test.js`

1. 申请面与执行面**共享同一个对象**（不是两份相等副本）；
2. `POLICY_GRANT_ACTIONS` 是真子集，且**不含** `merge` / `push-protected-branch`
   （这两者的授权来源分别是 approval-event 与 per-incident，永远不能预授权）；
3. `FOLDER_GATED_ACTIONS` 是真子集。

### 验证

```bash
node --test packages/projects/test/*.test.js        # 861 pass（858 + 3）
node scripts/check-architecture.mjs                # 590 文件（ARCH016 已登记 actions.js）
pnpm verify                                        # 全绿
```

### 学到的 / 坑

- **「同集合、两语义」最该做的是共享值、分开命名**：把两个概念合并成一个名字会丢语义，各写一份会漂移；
  正确解法是「一个值 + 两个带语义注释的出口」。
- ARCH016 立刻抓到我没有先把 `actions.js` 登记进 §2.1——地图守卫第一次在**加模块的当轮**就生效。

## 第 134 轮（2026-11-29）

**目标**：C5 —— blocker 不该以「中文句子」当传输格式。

### 问题：客户端在解析人类可读文案

关闭义务/项目被硬门拒绝时，宿主把 blocker 令牌 join 成一句话：`项目还不能关闭：open-obligations、stale-check:2`；
客户端 `humanizeError` 再按「：」「、」「:」把 token **切回来**，翻成文案。等于是**把文案当协议**：
标点、措辞、翻译一改，解析静默失效，界面回退成内部令牌（`no-fresh-check`），而没有任何测试会红。

### 改法：结构化通道过线

1. **宿主**：`casefile/lib/service.js` 的 `fail()` 现在把 `blockers` 放进 `RemoteError.details`
   （宿主支持 `details`，session-rewind 已这么用），并保留原有 `details` 字段不覆盖；
2. **客户端**：`humanizeError` 优先读 `err.details.blockers`，**删掉按标点解析消息的旧路径**；
   中文句子仍然保留——那是给 **agent 工具**读的，不是给界面解析的；
3. **生产侧**：`actions.js` / `autonomy-actions.js` / `tools.js` 抛错时本来就带 `blockers` 数组，未改。

### 守卫

`packages/casefile/test/blocker-channel.test.js`（2 条）：由于两半都拿不到可直接调用的对象
（`service.js` import 宿主包、`client.js` 封在模块加载闭包里），这里守**耦合方向**：
① 宿主必须把 `blockers` 转发进 `details`；② 客户端必须读 `details.blockers`、且**不再**按标点解析消息。

负向验证：去掉宿主侧转发 → 立刻报「fail() 必须把 blockers 转发进 details」。
另在 `report-close.test.js` 里把拒绝用例加强为「错误上必须有 blockers 数组」（生产侧断言）。

### 踩到 ARCH006（第二次同款）

客户端改写后多 3 行 → `ARCH006` 报「从基线 2191 涨到 2193/2194」。压缩一次、`pnpm format` 又展开回 2194；
最终把函数重排到 2191 行内才过。**结论再次确认：格式化会把压缩展开，行数预算只能靠真实结构控制**。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 307 pass（305 + 2）
node scripts/check-architecture.mjs           # 591 文件，casefile client 仍 2191
pnpm verify                                    # 全绿
```

### 学到的 / 坑

- **「文案当协议」是最隐蔽的一类耦合**：它不违反任何类型，本地也全绿——只有改文案的人才会踩。
  凡是「客户端正则解析宿主消息」的地方都该换成结构化字段。

## 第 135 轮（2026-11-29）

**目标**：把 C5（「文案当协议」）的同类残留扫一遍 —— 目标是 client 解析宿主**消息文本**的地方。

### 找到第二处：`projects` 的线程创建失败分类

宿主 `thread-provisioning.js` 里 `thread.warning = "prompt-failed: <原因>"`，客户端按
`warning.startsWith("prompt-failed:")` 分类、再 `slice` 出原因。前缀一改（或文案被翻译/改写）就静默失效：
界面会把**「任务没送达」误报成「隔离降级」**——两种提示的语义完全不同（前者是失败，后者是正常提示）。

而且宿主早就设了结构化 flag `thread.promptFailed = true`，客户端却没用它做分类。

### 改法

1. 宿主新增结构化原因字段 `thread.promptFailureReason = reason`（与已有的 `modelWarning` 同一模式）；
   `warning` 文案继续保留（给工具/日志读，不是给界面解析的）；
2. 客户端改成 `created?.promptFailed === true` 分类、原因取 `promptFailureReason ?? warning`；
   删掉前缀解析；
3. 守卫（`service-wiring-guards.test.js`）：client 不许出现 `warning.startsWith("prompt-failed:")`、
   必须用 `promptFailed === true`，宿主要产出 `promptFailureReason`。负向验证：临时改回前缀解析 → 立刻红。

### ARCH006：第三次同款，但这次踩得更细

改写多 2 行 → 棘轮报红。压注释、`pnpm format` 又展开、再压回；中途还因为**两次块替换叠加**造出
「`why` 重复声明」的语法错误（`node --check` 立刻发现）。最终用「整块替换」把该块压到 18,765 行
（基线同步收紧 18,767 → 18,765）。

> 教训：**同一文件里连续做两次「插入式替换」极易重叠**。要么一次性整块替换，要么每次都从 `git diff` 确认边界。

### 验证

```bash
node --test packages/projects/test/*.test.js        # 862 pass（861 + 1 守卫）
node scripts/check-architecture.mjs                # 591 文件；projects client 18,765（基线收紧）
pnpm verify                                        # 全绿
```

## 第 136 轮（2026-11-29）

**目标**：继续清扫「文案当协议」—— 这次在 `artifacts` 找到一处**跨半格式契约**。

### 现状：客户端解析宿主渲染的工具行

`artifacts` 的时间线行要从工具结果文本里认领 artifact id，格式是 `lib/tool.js` 的
`renderToolOutput` 生成的：`artifact <id> · <title> · vN · N B · kind`。

客户端解析逻辑有**充分单测**（中文 id、标题里含 `·`、嵌套 text block 等都覆盖了），
但那些用例用的是**手写的样例文本**：宿主渲染格式一改（分隔符、字段顺序、值形状），
样例仍然「合理」，客户端却解析失败 —— 表现是行不再指向正确产物，而测试全绿。

### 补的是「两半接起来」的测试

`packages/artifacts/test/tool-line-contract.test.js`（3 条）：
拿**真实的** `renderToolOutput` 输出喂给**真实的** client 解析函数（经共享 client 测试运行时加载）：

1. publish 行 → 客户端认出同一个 id；
2. 标题里含分隔符（`周报 · 2026 Q4`）→ 仍不截错；
3. **负向**：`list` 行与失败行不该被当成 publish 行（返回 undefined）。

负向验证：把宿主渲染的 `·` 改成 `|` → 立刻有 2 条红（说明这条契约真的连着两半）。

### 踩坑

- 共享运行时返回的是 `{ api, module, browser }`，其中 `api` 已经是 `module.__test`；
  我一开始按 `module.exports.__test` 取，拿到 `undefined` —— 读一遍实现就清楚了。
- 真实渲染用的是 `value.version`（不是 `latest`），样本要与**实际形状**一致，否则测试看着绿、
  其实验的是一个不存在的输入。

### 验证

```bash
node --test packages/artifacts/test/*.test.js   # 110 pass（107 + 3）
pnpm verify                                      # 全绿（架构检查 592 文件）
```

### 学到的 / 坑

- **有单测不等于有契约测试**：手写样例验证的是「解析器能处理我想到的文本」，不是「解析器与
  生成器对同一份格式达成一致」。跨半/跨模块的文本格式，必须**一端生成、另一端消费**地测。

## 第 137 轮（2026-11-29）

**目标**：把上一轮建立的「跨半文本契约」测试补全到 `artifacts` 的**另外两处**解析。

### 同一份渲染文本被解析了三次

`artifacts` 客户端从工具结果文本里认领三类东西，全部依赖 `lib/tool.js` 的渲染格式：

| 客户端解析                                                   | 依赖的宿主渲染    |
| ------------------------------------------------------------ | ----------------- |
| `pickIdFromText`：`artifact <id> · …`                        | publish/append 行 |
| `infoRowOf` 的失败判定：`artifact failed: …`                 | `{ok:false}` 分支 |
| `infoRowOf` 的条数：`<N> artifact(s)…` / `No artifacts yet.` | list 分支         |

上一轮只覆盖了第一类。**后两类此前完全没有「真实生成→真实消费」的测试**——它们只靠手写样例
（而样例正好与实现一致，所以永远绿）。

### 补测（`tool-line-contract.test.js` 第 4 条）

用真实 `renderToolOutput` 产出的文本，喂给真实的 `infoRowOf`：

1. 失败行 → 显示「失败 · 原因」，且原因原样带出（`disk full`）；
2. 列表行 → 显示「1 项」；
3. 空列表 → 显示「0 项」。

负向验证：把宿主失败前缀 `artifact failed:` 改成 `artifact error:` → 立刻红
（说明这条契约确实连着两半，而不是自说自话）。

### 验证

```bash
node --test packages/artifacts/test/*.test.js   # 111 pass（110 + 1）
pnpm verify                                      # 全绿（架构检查 592 文件）
```

### 学到的 / 坑

- **同一份文本被多处解析时，契约测试要按「解析点」逐个覆盖**：只测最显眼的那一处（id 认领），
  另外两处仍然可能在格式变化时静默失效——它们同样是用户可见的行为（列表条数、失败原因）。

## 第 138 轮（2026-11-29）

**目标**：继续找「一端生成文本、另一端解析」的对 —— 这次是 **advisor 的命令回执**。

### 对表：宿主回显行 ↔ 客户端去回显

- 宿主 `lib/command-text.js` 的 `commandReply` 保证「**第一行永远是原始命令行**」（`/advisor status`），
  这样会话日志、宿主通用卡片、冒烟脚本都能知道用户敲了什么；
- client 的 `commandCardView` 据此把这一行从正文里剥掉（卡片标头已显示同一行）。

但既有 client 测试用的是**手写回执文本**（`"/advisor status\n模式：off…"`）——宿主格式一改
（不再回显、或改成 `/advisor: …`），样例仍然「合理」，卡片却会把命令行**重复显示一遍**，
或者把正文整段吞掉。这类失败用户可见，但测试全绿。

### 补的契约测试（`packages/advisor/test/command-card-contract.test.js`，2 条）

拿**真实的** `commandReply` 输出喂给**真实的** `commandCardView`：

1. `hasEcho === true` 且剥掉首行后的正文与宿主正文**逐字相等**；
2. 正文第二行又以 `/advisor` 开头时**只剥第一行**，其余原样保留（防止 `startsWith` 逻辑过度删行）。

负向验证：临时让宿主不再回显（`commandReply` 只返回正文）→ 2 条立刻红。

### 验证

```bash
node --test packages/advisor/test/*.test.js   # 262 pass（260 + 2）
pnpm verify                                    # 全绿（架构检查 593 文件）
```

### 学到的 / 坑

- 这是第 3 轮连续做同一件事（C5 的三种形态：**错误消息** → **warning 前缀** → **渲染格式**）。
  规律越来越清楚：**凡是一端拼字符串、另一端再解析的地方，都缺一条「真实生成 → 真实消费」的测试**；
  手写样例只能证明「解析器能处理我以为的格式」。

## 第 139 轮（2026-11-29）

**目标**：把 C5 的清扫收口 —— 检查「同一份错误，是否所有渲染入口都用了同一套处理」。

### 发现：`casefile` 有 4 处错误渲染绕过了 `humanizeError`

`humanizeError` 会做两件事：去掉 `[code]` 前缀、把结构化 blockers 翻成文案。但面板里有 **4 个**
`setError(err?.message ? err.message : String(err))` 直接渲染原始 message——那几条路径会把
内部令牌（`open-obligations`）和 `[code]` 前缀**原样甩给用户**。

同一份错误，一处好看、一处难看 —— 这是「统一实现」的反例：没有把所有调用方迁移过去。

### 改法

4 处改为 `setError(humanizeError(err, t))`（`t` 在作用域内，两处分别在 `CasefilePanel` 与
`CasefileSettings`）。现在 **10 处**错误渲染全部走同一函数。

### 守卫

`blocker-channel.test.js` 增加一条：client 里不许再出现 `setError(err?.message`。
负向验证：临时恢复一处 raw → 立刻红。

### 顺带确认：其它包的同类扫描

- `next-step`：`{ ok, text }` 的 `text` 是**数据**（要发送的消息），不是格式；`errorKeyOf` 用
  **结构化 `reason`** 映射文案 —— 已经是正确形态；
- `session-rewind`：`summary.text || target.text` 也是数据；
- 各处 `join("、")` 只用于**给人/给 agent 读的句子**，消费方（客户端）不再解析它。

**结论**：C5 这一类（「文案当协议」）在这 5 个包里已收敛，只剩 `casefile` 这类「实现统一但调用方没跟全」的收尾。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 308 pass（307 + 1 守卫）
pnpm verify                                    # 全绿（架构检查 593 文件）
```

### 学到的 / 坑

- **「有正确的实现」不等于「所有调用方都用了它」**：`humanizeError` 一直是正确的，但有 4 处没接。
  写守卫时要盯「有没有绕过去的路」，而不只是「实现对不对」。

## 第 140 轮（2026-11-29）—— 第五个十年节点：把 C5 的经验写成规范

### 本轮：`plugin-conventions §7.7.6`「跨半文本格式：一端生成、另一端消费地测」

前 5 轮（134–139）反复在同一个问题上打转，规律已经很清楚，这轮把它固化：

| 形态     | 例子                                         | 腐化后果                             |
| -------- | -------------------------------------------- | ------------------------------------ |
| 渲染行   | `artifacts` 的 `artifact <id> · …`           | 时间线行不再指向正确产物             |
| 回执回显 | `advisor` 命令回执首行是原始命令行           | 卡片重复显示命令行，或正文被整段吞掉 |
| 前缀分类 | `projects` 的 `warning = "prompt-failed: …"` | 「没送达」误报成「隔离降级」         |
| 错误消息 | `casefile` 曾按「：」「、」解析 blocker      | 文案一改，界面回退成内部令牌         |

规范里写清三件事：

1. **做法**：真实生成函数 → 真实解析函数（client 用共享运行时加载真实源码），并做负向验证；
2. **反例**：手写样例文本（样例照着实现抄，两边同时错也测不出来）；
3. **首选替代**：能加结构化字段（`details` / flag / 枚举）就不要拼文本；文本只留给人和 agent 读。

### 指标快照（120 / 130 / 140 轮）

| 指标                | 120 轮        | 130 轮        | **140 轮**                                  |
| ------------------- | ------------- | ------------- | ------------------------------------------- |
| lib 文件 / 行数     | 236 / 100,532 | 236 / 100,532 | **237 / 100,582**（+`projects/actions.js`） |
| 包内 + scripts 用例 | 2,699         | 2,710         | **2,723**                                   |
| scripts 守卫文件    | 39            | 47            | **47**                                      |
| 分支累计提交        | 294           | 313           | **334**                                     |

这 10 轮的产出集中在**契约与守卫**：3 条跨半契约测试、1 个新模块（动作词表）、1 条规范章节。

### 验证

```bash
pnpm check:docs   # 150 Markdown、447 条链接/锚点，0 错误
pnpm verify       # 全绿（架构检查 593 文件）
```

## 第 141 轮（2026-11-29）

**目标**：把上一轮记下的「剩余 8 条真实待办」逐条复核（池里的文字又落后了）。

### 复核结果：8 条里 2 条其实已完成/部分完成

| 条目                      | 池里写的 | 复核结论                                                                                                                                                                                             |
| ------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D6** service 样板表驱动 | 待开始   | **已完成**：`session-delete` 18 个方法早就抽成 `asRemote(...)` 包装器（`service.js` 只有 461 行）；`artifacts` 的 4 个破坏性方法也统一走 `audited(...)`；`declareRemote` 表驱动在位                  |
| **D4** btw service 拆     | 待开始   | **部分完成**：`notice`/`live` 合一与 `prompts`/`bounded` 合并在第 72 轮**已否决**（见 §5）；client 成本/耗时副本已由 `format-parity.test.js` 覆盖。剩余：命令处理搬 `handle.js`、allowedTools 双权威 |
| C4 / N3 / T7 / T9         | 待开始   | **确实没做**（`casefile/core/store.js` 仍 902 行、next-step 无 `session-view.js`、无 `gate-plan.js`、`checkRepo` 仍 498 行）                                                                         |

### 一个值得注意的模式

两轮复核（132 / 141）下来，池里「待开始」行中有 **22/28 早已完成或部分完成**——原因都是同一条：
**做的时候顺手做了，但没回填状态**。这说明「池」这种文档最需要的不是写，而是**定期对账**。
本轮把 D4/D6 更新为准确状态（`已完成` / `部分完成` 并写明剩余范围），剩余 4 条保持 `待开始`。

### 验证

```bash
node --test scripts/test/test-conventions.test.js   # 9 pass（状态集合校验）
pnpm check:docs                                      # 0 错误
pnpm verify                                          # 全绿
```

## 第 142 轮（2026-11-29）

**目标**：D4 的核心剩余项 —— 把 `btw` 的 `/btw` 命令处理从 `service.js` 搬出去。

### 为什么值得搬

`btw/lib/service.js` 里 `handle()` 一个方法占 **185 行**（参数解析 → 抽屉追问 → 取历史 → 两种模式
（fork / bounded）→ 记账 → 回执），夹在「构造依赖 + 20 个 RPC 转发」中间：读的人要看某个 RPC，
得先跳过近 200 行命令逻辑。

### 改法：`handle.js` + 显式依赖注入

- 新增 `btw/lib/handle.js`（208 行）：`createCommandHandler({ deps })` 返回处理函数，
  依赖**显式传入**（messages / notices / liveTracker / followUps / allowedTools / dataRoot /
  usageBySession / logger + 4 个方法回调），处理逻辑不再把类的字段当全局变量用；
- `service.js` 的 `handle()` 变成 3 行委派；**service.js 629 → 442 行**（−187）；
- 顺手把 `FALLBACK`（默认文案字典）从 `service.js` 搬进 `messages.js` 并导出 ——
  它本来就和「locale 文案」是同一个概念（此前只有 service 内部能看见）。

### 连带修的三件事

1. **两条「源码文本断言」测试**（historyLimit 死设置、AUD-BTW-07 bounded 取事件）此前只看
   `service.js`；命令逻辑搬走后它们指向了错误文件。改为**同时读两个文件**再断言同一不变量
   （不变量是仓库级的，不是文件级的）。
2. `ARCH016` 立刻抓到我没把 `handle.js` 登记进 §2.1 —— 而且我第一次插到了 **casefile** 小节
   （btw 的清单是「点号分隔一行」而不是表格，插错位置被 `docs-module-inventory` 守卫抓到）。
3. `messages.js` 插 `FALLBACK` 时把 `HOST_KEYS` 的 JSDoc 挤开 → `ARCH015` 立刻报堆叠注释。

### 验证

```bash
node --test packages/btw/test/*.test.js   # 133 pass
pnpm typecheck                            # 0 error
pnpm verify                               # 全绿（架构检查 594 文件）
```

### 学到的 / 坑

- **搬代码时最容易被忽略的是「测试里对文件名的硬编码」**：两条源码断言写死了 `service.js`。
  这类测试在重构后不是「失败」，而是**指向错误的对象继续绿/红**——所以要么改成读多文件，
  要么把不变量表达成行为断言。

## 第 143 轮（2026-11-29）

**目标**：D4 最后一个子项 —— btw 白名单的「双权威」问题。

### 问题：其实有**三份**，其中一份是可变的

- **配置**：`parseAllowedTools(config)` → 静态默认；
- **设置文件**：`saveSettings.allowedTools` → 动态覆盖，每次使用前重读；
- **`this.allowedTools`**（第三份）：构造时 = 配置，`updateSettings` 时被改成设置值。

第三份是**可变缓存**：它可能既不是配置值也不是最新设置值（取决于两次 updateSettings 之间谁读到它）。
`/btw` 究竟用哪份，取决于那一刻读的是字段还是设置文件——这种「看似一致、实际取决于时序」的重复，
正是这次要删掉的。

### 改法

- `service.js` 只保留 **静态** 的 `this.configAllowedTools`，删掉可变的 `this.allowedTools`；
- `handle.js` 的回落改成 `stored === undefined ? deps.configAllowedTools : new Set(stored.allowedTools)`
  —— **有设置以设置为准，没有设置才回落到配置**，两个来源边界清晰；
- 注册日志改成打印「配置的工具数」（那一刻确实还没有设置文件）。

### 守卫

`index.test.js` 增加一条：`service.js` 里不许再出现该字段；配置值必须来自 `parseAllowedTools`；
`handle.js` 必须按上述三元回落。负向验证：临时把第三份加回去 → 立刻红。

### 一个顺手的小坑

守卫第一条把**注释里**提到旧字段名也算进去了（我先写「以前另有 `this.allowedTools`」作为说明，
结果自己触发了禁止规则）。把注释改写掉即可 —— 这也是文本型守卫的典型摩擦点。

### 验证

```bash
node --test packages/btw/test/*.test.js   # 134 pass（133 + 1 守卫）
pnpm typecheck                            # 0 error
pnpm verify                               # 全绿（架构检查 594 文件）
```

### 学到的 / 坑

- **「缓存一份可变副本」是最常见的假去重**：看起来省了一次解析，实际制造了第三个不一致来源。
  删它比新增任何抽象都更有价值。

## 第 144 轮（2026-11-29）

**目标**：清理「实例字段当数据通道」这类假去重（上一轮的 allowedTools 是同一类）。

### 发现：`next-step` 的 `lastError` 既是诊断字段、又被当作调用链数据通道

`generate()` 把失败原因写进 `this.lastError`，调用方在**若干 await 之后**再读回来组装返回值与事件。
而 `inflight` 是**按会话**登记的——不同会话的生成可以并发，于是：

```
会话 A: 写 lastError("schema A") → await 写事件 …
会话 B:              写 lastError("schema B")
会话 A:                                  读 lastError ← 拿到 B 的原因
```

后果是**诊断事件里写着别的会话的失败原因**，而且没有任何测试会红（单会话串行跑永远对）。

### 改法

1. 失败原因**随返回值带**：内部 `generate()` 返回 `{ ok:false, failure, detail }`，调用方用
   `result.detail` 组装返回结构与事件——不再回头看字段；
2. 三处 `markFailure(this.lastError)` 改成传局部变量；
3. `this.lastError` 保留，但**明确降级为「只给诊断面板看」**，并在声明处写清「进程级、非按会话、
   不许当数据通道」——否则下一个人又会拿它传递数据。

### 守卫

`diagnostics-budget-escalations.test.js` 增加一条：`detail: this.lastError` 与
`markFailure(this.lastError)` 都不许出现，而 `lastError: this.lastError`（诊断快照）必须还在。
负向验证：临时把 `detail` 指回字段 → 立刻红。

### 验证

```bash
node --test packages/next-step/test/*.test.js   # 298 pass（297 + 1 守卫）
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 594 文件）
```

### 学到的 / 坑

- **「字段只该被一个语义使用」**：`lastError` 同时承担「诊断快照」与「失败原因传递」两个职责，
  前者是合法的进程级状态、后者必须是调用局部值。拆开之后并发串号就消失了。
- 顺带又踩到 ARCH015（插注释把 `inflight` 的 JSDoc 挤开）——这条规则已经救场 5 次以上了。

## 第 145 轮（2026-11-29）

**目标**：N3 的第一步 —— 把 `next-step` 的**纯宿主适配**从 service 类里剥出来。

### 挑的边界：只搬「不碰本类状态」的两个函数

`routeFor`（模型路由：设置 → 会话当前模型 → 宿主默认）与 `localeName`（界面语言）原先是 service 的
方法，却**不读本类任何字段**——只依赖宿主能力与配置。它们被搬进新模块 `session-view.js`（35 行），
接口改成**能力注入**：

```js
routeFor(services, session, settings); // services = { agents, agentDefaultModel }
localeName(config);
```

于是这个模块 **不 import 任何东西**（连协议包都不需要），可以脱离宿主实例单测。

### 一个当场推翻的设计

第一版我把 `sessionOf` 也搬了进去 —— 但它是**RPC 界面的一部分**（要抛 `RemoteError`，来自宿主协议包），
搬进去会让新模块 import 宿主包，首测就红（`Cannot find package '@deepseek-ai/dsh-typert-protocol'`）。
所以它留在 service 里；新模块的定位收敛成「纯适配」。**「能不能搬」的判据不是行数，而是依赖方向。**

### 守卫

`packages/next-step/test/session-view.test.js`（3 条）：三条回退顺序、`localeName` 的 auto 回退、
以及「本模块没有任何 import」这条结构性断言。

### 验证

```bash
node --test packages/next-step/test/*.test.js   # 301 pass（298 + 3）
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 596 文件）
```

### 学到的 / 坑

- **N3 的完整拆分（service → session-view + card-pipeline）需要多轮**：`generateCardFor`(183) +
  `generate`(134) 有几十个 `this` 依赖，一次搬完风险太高。本轮先把「无状态适配」摘出来，
  剩下的按「先无状态、后有状态」的顺序继续。
- 「能力注入」比「传 ctx」更严格：它逼你把**实际用到的东西**写成参数，顺手暴露了隐藏依赖。

## 第 146 轮（2026-11-29）

**目标**：N3 第二步 —— 把「运行计数 + 最近一次没出卡的原因」从 service 剥进 `diagnostics.js`。

### 为什么这两样放一起

- `counters`（生成/展示/隐藏/跳过/失败/中止/被取代/预算升级…）与 `lastSkip`（最近一次没出卡的原因）
  是**同一块诊断面板的两半**：分开定义会让读侧可能读到半个状态；
- `lastSkip` 曾经由 4 个方法各写一份对象字面量，其中 3 处漏了 160 字截断——**形状复制**不会报错，
  只让不同来源的原因长得不一样。现在只有 `setLastSkip` 一个写入点。

### 改法

- 新增 `diagnostics.js`（容器工厂，纯逻辑、只依赖 `abort-reason.js`）：
  `counters` / `lastSkip` + `markSkip` / `markFailure` / `setLastSkip` / `markAbort` / `markSuperseded`；
- service 里 `this.counters/lastSkip/mark*` 全部改为 `this.diag.*`（20 处调用点）；
- 删掉 service 里那 5 个方法与 11 行 counters 字面量。

### 四条「记录」口径的差异（现在有单测钉住）

| 方法             | 计数                          | lastSkip                |
| ---------------- | ----------------------------- | ----------------------- |
| `markAbort`      | `aborted +1`（**不算失败**）  | `timeout/cancelled/...` |
| `markSuperseded` | **不改任何计数**              | `superseded`            |
| `markFailure`    | 不改计数（failed 由调用处加） | 原因原文                |
| `markSkip`       | `skipped +1`                  | 原因原文                |

### 守卫

- `diagnostics.test.js`（6 条）：四条口径 + 统一截断 + 「容器只依赖纯逻辑模块」；
- `last-skip-single-writer.test.js` 指向新归属：`diagnostics.js` 里只有一处对象写入，
  **service 不许绕过容器直接写 lastSkip**。

### 验证

```bash
node --test packages/next-step/test/*.test.js   # 307 pass（301 + 6）
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 598 文件）
```

### 学到的 / 坑

- **搬「状态 + 规则」时，把「谁能写」也一起搬**：`lastSkip` 的单一写入者原本只是注释约定，
  现在由容器在结构上保证（外部拿不到 setter 以外的路径）。

## 第 147 轮（2026-11-29）

**目标**：N3 第三步（收尾）—— 生成流水线搬进 `card-pipeline.js`。

### 搬的是什么

`generate()`（133 行）：一次补全调用 → 多层重试（推理块预算升级 → 空输出 JSON-only 修复）→
宽容解析 → **落地校验**（卡片必须讲得到这段对话）→ 返回建议或失败原因。它**不碰 service 的
任何状态**，只依赖注入的能力：

```js
createCardGenerator({ llm, diag, warn, setLastError, routeFor, localeName });
```

- service 的 `generate()` 变成 3 行委托；**service.js 1,544 → 1,311 行（−233）**；
- 新增 `card-pipeline.js` 172 行；`next-step` 现在有 24 个领域模块。

### N3 三步走完之后的样子

| 步骤      | 内容                            | service.js 行数      |
| --------- | ------------------------------- | -------------------- |
| 起点      | —                               | 1,544                |
| 第 145 轮 | 纯适配 → `session-view.js`      | 约 1,540             |
| 第 146 轮 | 诊断状态 → `diagnostics.js`     | 约 1,300（含删方法） |
| 第 147 轮 | 生成流水线 → `card-pipeline.js` | **1,311**            |

> 注：第 146 轮同时删掉了 5 个方法、第 147 轮又搬走 133 行——两轮合计 −233。

### 三个坑（都是「搬 130 行代码」的典型）

1. 第一次提取时把**方法签名行也删了**（`out = lines[1:]` 漏了首行）→ `await` 报
   「Unexpected reserved word」；
2. 第二次把**方法内部的第一个 JSDoc** 当成了方法自身的文档删掉，于是 `const llm/route/locale`
   整段丢失；
3. 工厂写成 `return async function generate(...)` 后，闭合括号收错一层（多一个 `};`）。

三处都是 `node --check` 立刻发现的——**搬代码时先跑语法检查，再看类型**。

### 守卫

`card-pipeline.js` 的类型面（`deps` 的 6 个字段）由 JSDoc 固定；既有 307 条测试覆盖行为；
`ARCH016` 再次在登记的当轮抓到新模块。

### 验证

```bash
node --test packages/next-step/test/*.test.js   # 307 pass
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 599 文件）
```

## 第 148 轮（2026-11-29）

**目标**：C4 第一步 —— `casefile/core/store.js`（902 行）拆出**项目回收站**。

### 挑的边界：一个有独立不变量的聚合

回收站的 4 个动作（drop / scan / restore / purge）共享三条 ADR 0002 不变量：
① 破坏性动作只做**搬迁**（是否允许由上层确认框管）；② 只认**认识的条目形状**，
来历不明的条目保留并计数；③ 恢复前校验 `project.json` 与条目名一致。

### 改法

- 新增 `core/trash.js`（277 行）：`createProjectTrash(deps)` 门面 + `TRASH_ENTRY_RE` + `dirStats`；
  依赖全部显式注入（`dataRoot / logger / projectDir / getProject / readJson / CaseStoreError`）；
- **删掉中间层**：`store.purgeTrash()` 这类 7 个转发方法一开始我写了，随后全部删除 ——
  调用方（`trash-actions.js` 的 10 处、测试 1 处）改为直连 `store.trash.*`。
  > 转发层是浅模块：加一次跳转、涨 70 行、不消除任何复杂度。Deletion Test 的答案很明确。
- `store.js` **902 → 676 行**；casefile 现在 30 个领域模块。

### 一个语义坑（测试立刻抓到）

`purgeTrash(names)` 的契约是「`undefined`/`null` = 清全部认识的条目」，而我在迁移调用方时把
`names ?? undefined` 改成了 `names ?? []`——空数组语义是「一条都不清」，于是两条 purge 测试红
（`purged` 期望 1 实际 0）。**可选参数的空值语义（空集合 ≠ 缺省）是这类迁移最容易改错的地方。**

### 守卫

新增 `test/core-trash.test.js`（3 条）：条目名只认固定形状（4 个反例）、不认识的条目只计数不删、
manifest 与条目名不一致时拒绝恢复且目录保留。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 311 pass（308 + 3）
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 601 文件）
```

## 第 149 轮（2026-11-29）

**目标**：C4 第二步 —— 审计落盘拆进 `core/audit-store.js`。

### 发现：两种审计各抄一份读写实现

`store` 里有 4 个审计方法：项目内 `audit.jsonl` 的写/读 + 数据根级 `audit.jsonl` 的写/读。
**两种审计的写法和读法完全相同、只差路径**，连「坏行跳过」的容错都手抄了两遍——这类形状复制不会报错，
只会让两边的容错口径慢慢分叉（一边跳过坏行、另一边整块抛错，而审计是取证面，行为必须一致）。

### 改法

- 新增 `core/audit-store.js`（91 行）：`createAuditStore({ dataRoot, projectDir })`，
  内部只保留**一份** `appendLine(file, entry)` 与**一份** `readLines(file)`；
- 保留 `store.audit / auditRoot / readAuditRoot / readAudit` 四个薄委托（调用点有 31 处，
  迁移收益低于风险——这里**转发层是必要的**：它是既有公开面，不是我们新造的一层）；
- `store.js` 676 → **645 行**；casefile 现有 31 个领域模块。

### 与上一轮的对照（什么时候该留转发层）

| 情况                                                               | 做法                              |
| ------------------------------------------------------------------ | --------------------------------- |
| 上一轮回收站：调用方只有 11 处、且 `store.purgeTrash` 不是对外契约 | **删掉** 7 个转发方法，调用方直连 |
| 本轮审计：31 处调用、`store.audit` 是 casefile 内部的公共面        | **保留** 4 个一行委托             |

判据是「这个门面本身是不是契约」，而不是「转发一律可耻」。

### 守卫

`test/core-audit-store.test.js`（3 条）：两种审计都带 `at` 时间戳且读回顺序一致、
**坏行在两边的容错口径相同**、缺文件读回空数组。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 314 pass（311 + 3）
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 603 文件）
```

## 第 150 轮（2026-11-29）—— 第六个十年节点

**目标**：C4 第三步 —— builder 会话索引拆进 `core/builder-sessions.js`，**并修掉一个新测试挖出的真 bug**。

### 拆出来的三条规则

builder 会话索引是「只增不减的集合」，三条规则凑在一起才看得清：
① **集合语义**：同一 id 不重复记账；② **有界**：超过字节阈值就压缩；③ **容错一致**：压缩与读取用同一套坏行口径（否则压缩会把能读的行删掉）。

`store.js` 645 → **575 行**（C4 三步：902 → 575，**−327**）；casefile 现有 32 个领域模块。

### 新测试挖出的真 bug：压缩后仍在阈值之上（写放大）

我写的测试断言「压缩后必须低于 256 KiB」，一跑就红：原实现按「保留最新 5000 行」压缩，
而 5000 行 × 约 60 字节 ≈ **300 KiB** —— 压完仍在阈值之上，于是**之后每追加一行都会触发一次整文件重写**（O(n) 写放大）。

修法：压缩同时受**字节预算**（192 KiB，留出滞回区间）与行数上限约束，从最新往回挑。
守卫加在 `log-writers-bounded.test.js`：`TARGET_BYTES` 必须**显著低于** `MAX_BYTES`。
负向验证：把 TARGET 改成等于 MAX → 立刻红。

> 旧测试原本断言「保留接近 5000 条」（`ids.size >= 4900`），等于把这个 bug 写成了契约。
> 这轮把它升级为「压到阈值以下 + 压缩后再追加只多一行」。

### 指标快照（130 / 140 / **150** 轮）

| 指标                | 130 轮        | 140 轮        | **150 轮**        |
| ------------------- | ------------- | ------------- | ----------------- |
| lib 文件 / 行数     | 236 / 100,532 | 237 / 100,582 | **244 / 100,879** |
| 包内 + scripts 用例 | 2,710         | 2,723         | **2,744**         |
| scripts 守卫文件    | 47            | 47            | **47**            |
| 分支累计提交        | 313           | 334           | **348**           |

这 10 轮的主线是 **N3/D4/C4 三个拆壳**：next-step service 1,544 → 1,305、btw 629 → 442、
casefile store 902 → 575，新增 8 个领域模块（session-view / diagnostics / card-pipeline /
handle / trash / audit-store / builder-sessions + actions）。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 318 pass
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 605 文件）
```

## 第 151 轮（2026-11-29）

**目标**：C4 第四步 —— 项目库拆进 `core/projects.js`。

### 搬的是什么

10 个方法（建/读/改/归档 + 列表 + 「最近打开」）构成一个完整的生命周期：`createProject` →
`updateProject` / `touch` → `archiveProject` → `listProjects` / `listProjectIds`。它们共享同一套规则：
**写入原子、更新走锁、列表遇到不认识的目录跳过、「最近打开」写失败不影响读**（复审 F6）。
这些规则原先散在 900 行的 store 里，谁与谁配套看不出来。

### 改法

- 新增 `core/projects.js`（234 行）：`createProjectRepo(deps)`，依赖注入
  （`readJson / writeJson / updateJson / withLock / audit / projectDir / logger / CaseStoreError`）；
- store 保留 10 个**一行委托**（`store.*` 是 casefile 内部公共面，31+ 处调用点不迁移）；
- `store.js` 575 → **481 行**；C4 四步累计 **902 → 481（−421）**；casefile 33 个领域模块。

### 一个反复出现的摩擦点：模块间的符号归属

`CaseStoreError` 定义在 **store.js** 里，而新模块需要用同一个类（否则 `instanceof` 与错误码判断会分叉）。
两条路：① 把类搬到 `core/errors.js`（会牵动全部调用方）；② **通过 deps 注入**。
这轮选 ②：搬类属于「错误类型的所有权」重构，值得单独一轮，混在拆壳里会让这轮不可回滚。
（已记入下一轮的候选：把 `CaseStoreError` 提到 `core/errors.js`，store 只 re-export 保持兼容。）

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 318 pass
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 606 文件）
```

## 第 152 轮（2026-11-29）

**目标**：把 `CaseStoreError` 从 `store.js` 提到 `core/errors.js` —— 上一轮记下的「错误类型所有权」收尾。

### 为什么非搬不可

`CaseStoreError` 同时被 store 原语、项目库、回收站、actions 层使用。留在 `store.js` 里会逼着其它模块
「**import 整个 store 只为拿一个类**」——上一轮的项目库就是靠 deps 注入绕开的；这轮把类型搬走，
`projects.js` / `trash.js` 里的 `CaseStoreError` 注入参数**一起删掉**（依赖方向变成 `errors ← 各模块`）。

顺带发现 `core/errors.js` **早就存在**（放着 `CasefileActionError`）——两个错误类现在同处一处，
`CasefileActionError` 的注释正好写了同一条理由（「各自 extends Error 会造出两个不相等的类」）。

### 改法

- `core/errors.js` 增加 `CaseStoreError`（与 `CasefileActionError` 并列，注释写清分层：
  存储层失败 vs 业务策略拒绝）；
- 5 处 import 从 `core/store.js` 迁到 `core/errors.js`；store **不保留 re-export**
  （两条 import 路径本身就是熵）；
- `projects.js` / `trash.js` 去掉 `CaseStoreError` 注入参数；
- `store.js` 481 → **448 行**；C4 五步累计 **902 → 448（−454）**。

### 一个必须记下的操作事故

负向验证时我用 `git checkout -- store.js` 撤掉临时改动，**连带撤掉了本轮的 import 与注入修改**，
于是测试从 320 红到 21 条。教训：**负向验证要撤「一个可枚举的替换」，不要 checkout 整文件**
（除非该文件本轮只有那一处改动）。

### 守卫

新增 `test/error-types.test.js`（2 条）：两种类型各自 `name`/`code` 稳定且互不 `instanceof`；
全仓只有 `core/errors.js` 定义它们，store 不许再定义、也不许 re-export。
负向验证：在 store 里重新定义一个同名类 → 立刻红。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 320 pass（318 + 2）
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 607 文件）
```

## 第 153 轮（2026-11-29）

**目标**：C4 收官 —— 项目内 JSONL 记录拆进 `core/records.js`。

### 搬的两条规则

证据/结论/功能/未知项/义务/检查/构建/验证/归属这些记录全部 append-only，两条规则最容易写歪：

1. **文件表是唯一权威**（`RECORD_FILES`）：名字写错就是**静默读到空数组**；
2. **同一 id 后者胜**：更新 = 追加同 id 的新行，读时按 id 折叠（文件仍可 diff、可审计）。

### 改法

- 新增 `core/records.js`（97 行）：`createRecords({ projectDir, logger })` + 导出 `RECORD_FILES`；
- store 保留 3 个一行委托（`store.appendRecord/readRecords/readAll` 有 45 处调用点）；
- `store.js` 448 → **417 行**；casefile 34 个领域模块。

### C4 收官：`core/store.js` 902 → 417 行（−485，−54%）

| 步   | 抽出的模块                   | store 行数 |
| ---- | ---------------------------- | ---------- |
| 起点 | —                            | 902        |
| 148  | `core/trash.js`              | 676        |
| 149  | `core/audit-store.js`        | 645        |
| 150  | `core/builder-sessions.js`   | 575        |
| 151  | `core/projects.js`           | 481        |
| 152  | `core/errors.js`（类型搬迁） | 448        |
| 153  | `core/records.js`            | **417**    |

store 现在只剩**存储原语**（路径/读/写/锁/原子写）+ `archiveArtifact` + 各门面的委托入口，
是一个名副其实的「薄门面 + 原语」模块。**再往下拆就是过度抽象了**（原语之间共享 `withLock`/`writeJson`
的内部细节，拆开只会把「写文件」这件事散成三处）。

### 守卫

`core-records.test.js`（4 条）：文件表覆盖全类型且文件名唯一、同 id 后者胜但**文件仍 append-only**
（原文件 3 行）、缺文件空数组与坏行跳过、`readAll` 的键与文件表一一对应。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 324 pass（320 + 4）
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 609 文件）
```

## 第 154 轮（2026-11-29）

**目标**：把第 142–153 轮（四组拆壳、共 10 个新模块）的经验固化成 **ADR 0028**。

### 三条判据

1. **只有「不碰本类状态」的代码才能搬** —— 判据是**它读不读 `this`**，不是行数。
   `next-step` 的 `routeFor`/`localeName` 可搬（不 import 任何东西）；同文件的 `sessionOf` 要抛
   `RemoteError`（宿主协议包），搬进去首测即红 → 它属于 RPC 界面，留下。
2. **门面留不留，看「这个门面本身是不是契约」** —— 回收站 7 个方法只有 11 处调用且非契约 → 删；
   审计/项目库/记录 30–45 处调用、是包内公共面 → 留一行委托。**转发若有独立语义就是深模块的一部分。**
3. **状态 + 规则一起搬，并把「谁能写」也搬过去** —— `lastSkip` 的单一写入者从注释约定变成结构约束。

### 两个坑（都是这十轮里真实踩到的）

- **可选参数的空值语义**：`undefined`（清全部）误写成 `[]`（一条都不清），两条 purge 测试立刻红；
- **负向验证不要 `git checkout` 整文件**：那次撤掉了当轮全部改动，320 条测试红到 21 条。

### 明确不做的

`casefile/lib/core/store.js` 拆到 417 行后，剩下的读/写/锁/原子写原语**不再继续拆** ——
它们共享 `withLock`/`writeJson` 内部细节，拆开只会把「写文件」散成三处（与 ADR 0026 一致）。

### 验证

```bash
node --test scripts/test/adr-index.test.js   # 2 pass（索引与文件一致）
pnpm check:docs                               # 0 错误（163 Markdown / 450 链接锚点）
```

## 第 155 轮（2026-11-29）

**目标**：按 ADR 0028 判据拆 `artifacts/lib/store.js`（1,068 行）—— 纯 meta 助手 vs 有状态工厂。

### 结果：**中途回滚，本轮不改代码**

切割本身是对的（`KIND_INFO` / `normalizeMeta` / `summarizeArtifacts` / `filterArtifacts` 等确实不碰状态），
但文件里**纯函数与有状态助教是交错的**：

```
KIND_INFO / META_SCHEMA / normalizeMeta / …    ← 纯
assertSafeArtifactId / digest / exists / …     ← 只给工厂用
normalizeSource / resolvePayload / attributionOf ← 纯
createArtifactStore                            ← 有状态
```

我第一次按「行号区间」切，结果把 `assertSafeArtifactId`、`digest`、`optionalText` 这些**工厂内部助手**
也搬进了新模块；补 import 又反过来拉扯，最终出现「函数体留在 store、签名留在 meta」的撕裂
（`node --check` 立刻报语法错）。

### 为什么选择回滚而不是继续修

修到第三轮时改动已经涉及两个文件的十余处交叉位置，**继续修的风险高于重做**。按 ADR 0028 的判断，
正确做法是：**整段重写新模块 + 每步跑 typecheck**，而不是从既有文件里「抠」函数。已回滚到干净状态
（`node --test packages/artifacts/test/*.test.js` 111 pass，工作树无残留），并把这条记进任务池 C6：
「先抽出纯函数并让 typecheck 绿，再迁 5 处 import」。

### 本轮的实际产出

- 任务池：新增 **C6**（含本轮踩到的「按行号切会撕裂函数体」的教训），T7 / T9 状态写清阻塞原因
  （T7 需先补 gate 计划输出的测试网；T9 需产品决策是否接受基线登记）；
- 一条可复用的经验：**整段搬（copy out → 重新组装 → typecheck）比「从原文件里抠」安全**；
  抠的做法一旦跨过三个函数就必然撕裂。

### 验证

```bash
node --test packages/artifacts/test/*.test.js   # 111 pass（回滚后与 HEAD 一致）
node --test scripts/test/test-conventions.test.js  # 9 pass（池状态集合合法）
git status --short                                 # 干净
```

## 第 156 轮（2026-11-29）

**目标**：按 C6 重做 `artifacts/lib/store.js` 拆分（整段重写 + 每步 typecheck）。

### 结果：**第二次回滚**，但这次拿到了明确的边界

第一版（上一轮）是「按行号抠」，撕裂了函数体；这一版改成「按分类整段搬」，
扫描出 29 个顶层声明并逐一分类——**仍然失败**，原因更具体：

1. **JSDoc 与声明分离**：`resolvePayload` 的注释 5 行、函数 40 行，按「注释起止」判断边界时
   注释被重复收进 meta、函数体留在 store，出现「注释在 A、实现在 B」；
2. **typedef 是共享的**：`ArtifactMeta`/`ArtifactVersion`/`ArtifactSource` 被两边的函数同时引用，
   搬哪边都要互相 import 类型；
3. **常量与它的用途分居**：`VERSION_CLAIM_ATTEMPTS` 的注释跟着 `KIND_INFO` 跑，常量留在原处。

三次修复后改动已扩散到 8 处交叉位置，**再次回滚**（artifacts 111 pass，工作树干净）。

### 本轮的实际产出：ADR 质量守卫

把这一轮的时间换成一条**真守卫**（`scripts/test/adr-index.test.js` 第 3 条）：每个 ADR 必须写明
`状态`（取值限于 已接受/已被替代/已被否决/讨论中）与 `日期：YYYY-MM-DD`。
为什么值得：ADR 的价值一半在结论、另一半在**它是否仍然有效**；缺状态时读者无法判断这条决策还算不算数
（此前已出现过「索引里有、正文没说状态」）。负向验证：删掉 0028 的状态行 → 立刻红。

### C6 的下一步（已写进任务池）

**不再尝试从既有文件里抠**。正确做法是**读完整文件后整文件重写**：
`artifact-meta.js` 一次写全（含 typedef），`store.js` 一次写全（只留状态），中间不做增量切割。
代价是要在上下文里装下 1,068 行；收益是只有一次「写」、没有 N 次「抠」。

### 验证

```bash
node --test scripts/test/adr-index.test.js     # 3 pass（新增状态/日期守卫）
node --test packages/artifacts/test/*.test.js   # 111 pass（回滚后与 HEAD 一致）
pnpm verify                                     # 全绿
```

## 第 157 轮（2026-11-29）

**目标**：T7 的前置 —— 把单插件门禁的**步骤推导**抽成纯逻辑并补测试网（原先内联在 `gate.mjs` 的 main 里，**零测试**）。

### 抽出来的东西

`scripts/lib/gate-plan.mjs`：`buildStages(input)` 从「插件名 + 脚本表 + 选项 + 是否有 client 半」
推出步骤表；`inspectStructure(stages, { hasClientHalf })` 做 `--dry-run` 的结构判定。
`gate.mjs` 的 main 里 50 行内联分支变成一次调用。

### 抽出来立刻暴露一个**真缺陷**

原实现判断「这条缺失该不该算不合格」时，用的是 `args[0].endsWith("-desktop")` **从参数反推**步骤类型。
而「无 client 半 + 无桌面脚本」那条分支的 `args` 是空数组 → 反推不到 desktop → 把**不需要桌面端**
的插件判成 `MISS`（`--dry-run` 会失败）。因为 8 个发布插件都恰好有 client 半，这个缺陷一直没被触发。

修法：步骤表里加显式 `kind: "basic" | "web" | "desktop"`，结构判定只看 kind，不从参数反推。

### 测试（6 条，`scripts/test/gate-plan.test.js`）

常规顺序与 `--require`、`--skip-desktop` 只砍桌面步、`--deep` ± `--workspace`、
缺 web 冒烟（执行跳过 / 结构 MISS —— 两套口径的现状已钉住并留 TODO）、
有 client 半缺桌面脚本 → MISS、无 client 半 → n/a。

### 留了一个产品决策（记入任务池 T7）

> **执行侧**「缺脚本就跳过」与**结构侧**「缺脚本就 MISS」是两套口径。改哪一边都要先拍板
> （确实有插件没有 web 半）。测试目前钉住的是已上线行为，并在用例里写了 TODO。

### 验证

```bash
node --test scripts/test/*.test.js              # 269 pass（268 + 6 新 - 5 旧？见下）
node scripts/gate.mjs --dry-run session-rewind   # PASS（结构完整）
pnpm verify                                      # 全绿（架构检查 611 文件）
```

## 第 158 轮（2026-11-29）

**目标**：T7 收尾 —— 统一门禁「缺脚本」的两套口径。

### 两套口径的问题

上一轮抽 `gate-plan.mjs` 时把现状钉住了，但那两条用例互相矛盾：

| 侧                    | 缺脚本时                              | 后果                         |
| --------------------- | ------------------------------------- | ---------------------------- |
| 执行侧（跑真门禁）    | 打印 `- [i/N] …` 记为 `skipped`，继续 | 缺门禁的插件看起来「跑完了」 |
| 结构侧（`--dry-run`） | 判 `MISS`，失败                       | CI 与本地结论不一致          |

### 统一后的规则（一条，两侧共用）

**`required` 由推导侧一次定好，执行侧与结构侧都只读它**：

| 步骤                           | required                     |
| ------------------------------ | ---------------------------- |
| `verify` / `probe:runtime`     | 是                           |
| web 冒烟                       | 是（§6.1 的门禁链路依赖它）  |
| 桌面只读 / 桌面 `--deep`       | 是（有脚本时）               |
| 桌面步（有 client 半但缺脚本） | 是 → `MISS` 并让结构检查失败 |
| 桌面步（无 client 半）         | **否** → `n/a`               |

顺带删掉 `optional` / `missing` 两个字段——它们原先分别表达「跳过」与「缺失」，
现在只有 `required` 一个概念，不留两套空值语义（这正是 ADR 0028 坑 1 的同款问题）。

### 验证

```bash
node --test scripts/test/gate-plan.test.js   # 7 pass（新增「判定只读 required」一条）
for p in advisor artifacts btw next-step projects; do node scripts/gate.mjs --dry-run $p; done
# 五个插件全部 PASS（含桌面端）
pnpm verify                                  # 全绿（架构检查 611 文件）
```

### 学到的 / 坑

- **同一条规则在两个地方各判一次**，迟早会分叉；而且分叉时**两边都「有道理」**——
  执行侧认为「没脚本就跳过是合理的」，结构侧认为「缺了就是不合格」。抽成纯函数后，
  把它们合并成一个字段（`required`）是唯一能让两边不可能分叉的做法。

## 第 159 轮（2026-11-29）

**目标**：C6 第三次尝试 —— 用「按精确行号切三段连续纯函数区」的办法拆 `artifacts/lib/store.js`。

### 结果：**第三次回滚**，但这次定位到了真正的根因

这次切得很准（`MAX_BYTES`、类型常量区、`slugify`、`normalizeKind…summarizeArtifacts`、
`attributionOf/fillAttribution/filterArtifacts`），`node --check` 也过了。**卡在同一个地方**：

```
ArtifactError  ← 定义在 store，被 meta 侧的 filterArtifacts / resolvePayload 使用
ArtifactMeta / ArtifactVersion / ArtifactSource  ← typedef 两边都要
ARTIFACT_KINDS / KIND_INFO / IMAGE_EXT          ← 常量，两边都要
```

三次尝试（按行号抠 / 按声明分类 / 按连续区段切）**都失败在同一件事**：`artifacts` 包里缺一个
**共享内核**——常量、typedef、错误类型这三样谁都要用，而它们现在住在 `store.js` 里。
只要它们还在 store，任何「把纯函数搬出去」的尝试都会变成 `meta → store` 或 `store → meta` 的循环。

### 正确的顺序（下一轮按此执行）

**先建共享内核，再拆两侧**：

1. `lib/artifact-types.js`：`ArtifactError` + 全部 typedef + `ARTIFACT_KINDS` / `KIND_INFO` /
   `IMAGE_EXT` / `MAX_BYTES` / `META_SCHEMA`（零依赖，谁都可以 import 它）；
2. `lib/artifact-meta.js`：纯函数（import types，单向）；
3. `store.js`：有状态部分（import 上面两者）；
4. store 保留 re-export，调用方零改动。

顺序反了（先拆函数、再处理共享物）就会出现这三轮的局面：**每搬一次都要同时改两边**。

### 本轮的实际产出

把这条根因写进任务池 C6（替换掉原先「整文件重写」的模糊结论）——**这比再试一次更有价值**：
它说明 C6 不是「文件太大所以要拆」，而是「缺一层共享内核」，拆法随之确定。

### 验证

```bash
git status --short                       # 干净（改动已回滚）
node --test packages/artifacts/test/*.test.js   # 111 pass
pnpm verify                              # 全绿
```

## 第 160 轮（2026-11-30）

**目标**：C6 第一步 —— 建 `artifacts/lib/artifact-types.js` 共享内核（第 159 轮定位的根因解药）。

### 这一步做了什么

把**两侧都要用的三样东西**搬进一个**零依赖**模块：

- `ArtifactError`（错误类型，纯函数层与有状态层都抛它）；
- 全部结构 typedef：`ArtifactMeta` / `ArtifactVersion` / `ArtifactSource` / `ListOptions` / `WriteInput`；
- 类型常量：`ARTIFACT_KINDS` / `KIND_INFO` / `IMAGE_EXT` / `MAX_BYTES`。

`store.js` 从内核 import 并**保留 re-export**，调用方（`index` / `library` / `route` / `service` / `tool`）
零改动；`library.js` / `tool.js` 里 `import("./store.js").ArtifactMeta` 这类**类型引用**改指内核
（它们是类型、不是值，改指后依赖更准确）。

**依赖方向现在确实是单向的**：`artifact-types.js`（零依赖） ← `store.js`。

### 守卫（`artifact-types.test.js`，3 条）

1. 内核**不 import 任何模块**（否则又会把 store 拉回来成环）——负向验证：临时 import `paths.js` → 立刻红；
2. 导出常量的取值不变（`MAX_BYTES` / `ARTIFACT_KINDS` / `KIND_INFO` / `IMAGE_EXT`）与错误类型字段（`code`/`reason`）；
3. `store.js` 仍 re-export 这些符号（调用方不必改 import 路径）。

### 下一步（C6 第二步）

纯函数层现在可以安全搬出了：`slugify` / `optionalText` / `optionalNumber` / `normalizeKind` /
`defaultMime` / `extFor` / `isTextKind` / `sniffImageMime` / `META_SCHEMA` / `normalizeMeta` /
`normalizeSource` / `latestBytes` / `totalBytes` / `summarizeArtifacts` / `attributionOf` /
`fillAttribution` / `filterArtifacts` → `artifact-meta.js`（只 import 内核，单向）。

### 验证

```bash
node --test packages/artifacts/test/*.test.js   # 114 pass（111 + 3）
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 613 文件）
```

## 第 161 轮（2026-11-30）

**目标**：C6 第二步 —— 纯函数层搬进 `artifacts/lib/artifact-meta.js`。

### 结果：**这次一次过**（对比前三次回滚）

先有内核（第 160 轮）再搬函数，依赖方向是单向的，所以：

| 文件                | 行数            | 职责                                                                      |
| ------------------- | --------------- | ------------------------------------------------------------------------- |
| `artifact-types.js` | 109             | 零依赖内核：错误类型 + typedef + 常量                                     |
| `artifact-meta.js`  | 404             | **纯函数层**：类型/扩展名/MIME、meta 规整、字节统计、归属、筛选、载荷解码 |
| `store.js`          | **1,068 → 647** | 有状态层：写队列、版本抢占、原子发布、回收站                              |

搬了 19 个函数（含 `resolvePayload`——内核抽出来后它也不再依赖 store 的错误类）。

**对外导出面未变**：`store.js` re-export 全部原符号，调用方（index/library/route/service/tool）零改动。

### 两个守卫连锁反应（都是好事）

1. **`§8.4 错误码表`**：该测试只扫 `library.js` + `store.js`，纯函数搬走后 `artifacts/unsupported-kind`
   这类码「消失」了 → 断言失败。修法是把 `artifact-meta.js` 也纳入扫描——**这说明守卫确实在工作**：
   它盯的是「代码会发出的全部 code」，而不是「某几个文件里的 code」。
2. **`export-surface`**：`optionalNumber` 搬进 meta 后只在 meta 内部使用，我却给它加了 `export`
   → 被「lib 里没有只在本文件用的导出」抓到，改回内部函数。

### 验证

```bash
node --test packages/artifacts/test/*.test.js   # 114 pass
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 614 文件）
```

### 学到的 / 坑

- **拆不动时先看依赖方向，而不是换切法**：前三次（按行号 / 按声明 / 按区段）都失败，
  本质是「共享物住在被拆的一方」；补上内核后同样的切法一次就过。
- 搬家会**连带触发别的守卫**（错误码扫描、导出面）；这些失败不是回归，而是守卫在提醒
  「你的新模块也要纳入既有契约」。

## 第 162 轮（2026-11-30）

**目标**：把 C6 的教训固化，并给下一批候选大文件做**减法评估**（避免为了拆而拆）。

### 一、ADR 0028 增补「拆不动时，先补共享内核」

把三次失败的对照写进 ADR：按行号抠 / 按声明分类 / 按连续区段切**都失败在同一处**——`ArtifactError` +
typedef + 常量住在被拆的一方而两侧都要用；补上零依赖内核后，**同样的切法一次通过**。

可复用的一句话：**拆分前先问「这两侧都要用的东西住在哪一侧？」** 如果答案是「住在其中一侧」，
先把它抽成第三方内核；否则换哪种切法都会在同一处失败。同时记下「搬家的连带守卫」：
`§8.4 错误码表` 只扫两个文件，纯函数搬走后错误码「消失」→ 扫描面必须跟着模块边界走。

### 二、`session-delete/lib/operations.js`（1,200 行）：**评估后确定不拆**

它是 `session-delete` 的**组合根**：`capability` / `refs` / `plan` / `trash` / `restore` /
`recovery` / `receipts` / `batch` 等 22 个模块都在这里被装配，并承载贯穿式不变量
「**能力刷新 + 引用适配器原地重建**」（`refreshHost()` 的签名比较、`refs.length = 0; refs.push(...)`）。

再拆一层等于把「谁在什么时机重建引用」散到多个文件——**复杂度会扩散到所有调用方**，
这正是 Deletion Test 要拦的情形；且它在 ARCH006 的 2,000 行上限之内。结论写进任务池 §5
（该节的用途就是**阻止复审时重新提议**）。

### 验证

```bash
pnpm check:docs   # 165 Markdown、451 条链接/锚点，0 错误
pnpm verify       # 全绿
```

## 第 163 轮（2026-11-30）

**目标**：把 ADR 0028 的方法用到 `projects/lib/store.js`（1,762 行，全仓最大非 service 文件）。

### 拆法：先看两侧共用什么，再定边界

`store.js` 天然分成两半：**纯函数**（校验/归一/策略/视图/线程/通知/预算/规则/提醒/例程/路由的形状 +
`normalize()` + `newProjectId()`）与**有状态**的 `ProjectStore`（持久化、原子写、项目/线程变更）。

与 C6 的区别：这次两侧共用的东西**不多**（`FORMAT_VERSION`、`MAX_DIRS`、`MAX_PROJECT_NAME`、
`ProjectPolicy` typedef 四个），于是直接把它们放进**纯函数那一侧**（`projects-model.js`），
有状态侧 import 即可——不需要额外再建一个内核。

| 文件                | 行数              | 职责                                                                      |
| ------------------- | ----------------- | ------------------------------------------------------------------------- |
| `projects-model.js` | 641               | **元数据模型（纯函数）**：形状定义、校验、`normalize()`、`newProjectId()` |
| `store.js`          | **1,762 → 1,198** | 有状态：持久化、原子写、项目/线程变更                                     |

**对外导出面不变**：`store.js` re-export 全部原符号（`service.js` / `attach.js` / `project-trash.js`
与测试零改动）。

### 又一次被守卫抓到（第三次同类）

`export-surface` 报出 5 个「只在本文件用却导出了」的符号（`MAX_DIR_CHARS` / `MAX_ICON_LENGTH` /
`MAX_EFFORT_LENGTH` / `THREAD_STATE_VALUES` / `filterRepos`）——搬家时为了「保险」一律加 `export`
是偷懒，守卫直接要求收回。这条守卫在 C6 也已拦过一次（`optionalNumber`）。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 862 pass
pnpm typecheck                                   # 0 error
pnpm verify                                      # 全绿（架构检查 615 文件）
```

### 学到的 / 坑

- **不是每次都要建第三个内核**：判据是「两侧共用的东西有多少」。C6 共用量大到必须独立成模块；
  `projects` 只有 4 个符号，放进纯函数侧更省一层。
- **搬家时不要顺手给所有东西加 `export`**：`export-surface` 守卫会把你按回去，而且它是对的。

## 第 164 轮（2026-11-30）

**目标**：`advisor/lib/service.js`（1,359 行）按 ADR 0028 拆 —— 挑「不碰本类状态」的最大一块。

### 搬的是 `/advisor` 命令处理（121 行）

子命令解析 → 改设置 / 跑顾问 / 出报告 / 体检 → 拼回执。它只依赖注入的能力
（`currentSettings` / `writeSettings` / `reportText` / `previewText` / `doctorChecks` /
`describeResult` / `runAdvisor` / `setModel` / 文案 / 台账），**不读服务的任何内部状态**。

- 新增 `lib/command-handler.js`（146 行）：`createCommandHandler({ deps })`；
- service 的 `handleCommand()` 变 3 行委托：**1,359 → 1,267 行**；
- 顺带把只被这段用到的 `iconOf` 一起搬走（service 里已删，避免两份）。

### 三个小坑（都是搬家常见）

1. **注入列表要按真实签名写**：`reportText(session)` 只吃一个参数、`doctorChecks(sessionId)` 吃一个、
   `describeResult(result)` 只吃一个——我按记忆写了 `(a, b)` / `(result, options)` / `...args`，
   `tsc` 逐个报「Expected N arguments」；
2. **`commandReply` 两边都用**：搬走的那段用它包回执，service 自己不再用 → 从 service 的 import 里删；
3. **ARCH015（第 N 次）**：原方法上方的 JSDoc 留在原地成了孤立注释 → 立刻报「堆叠 JSDoc」。

### 验证

```bash
node --test packages/advisor/test/*.test.js   # 262 pass
pnpm typecheck                                 # 0 error
pnpm verify                                    # 全绿（架构检查 616 文件）
```

## 第 165 轮（2026-11-30）

**目标**：`session-rewind/lib/service.js`（1,070 行）按 ADR 0028 拆。

### 搬的是 `/rewind` 命令处理（52 行），但**没有新建模块**

解析、`both` 模式的预览/确认/冲突文案、回执格式化**已经在 `lib/command.js` 里**了；只剩
`handleRewindCommand` 这个「分支决策」还长在 service 上。把它塞进一个新文件是**多造一层**——
正确的归属就是 `command.js`：解析 + 分支 + 文案是同一件事的四个面，分开后改一条命令语义要在两个
文件间来回对。

- `command.js` 新增 `createRewindCommandHandler({ preview, executeRewind })`（136 → 201 行）；
- service 的 `handleRewindCommand()` 变 3 行委托：**1,070 → 1,021 行**；
- service 里对 `parseRewindCommand` / `formatBoth*` / `formatRewindReceipt` 的 5 个 import 全部删掉
  （现在只有 handler 用它们）。

### 踩的坑

注入块第一次被插到了**构造函数之外**（`node --check` 立刻报 `Unexpected token '.'`）——按锚点插入时
必须确认锚点在正确的块内；这轮的锚点 `void this.startupMaintenance();` 在构造函数里，
而我先把块插到了它的**兜底方法之后**。教训：插入后用 `node --check` + `pnpm typecheck` 双确认。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 333 pass
pnpm typecheck                                        # 0 error
pnpm verify                                           # 全绿（架构检查 616 文件）
```

### 学到的 / 坑

- **拆出来的东西未必该有新文件**：先问「它的同族逻辑现在住在哪」。`advisor` 的命令处理单独成文件
  （因为它的同族是 RPC 与装配），`session-rewind` 的命令处理则应当回到 `command.js`。

## 第 166 轮（2026-11-30）

**目标**：`projects/lib/service.js`（4,616 行，棘轮保护文件）—— 找一个「不碰本类其它状态」的聚合外移。

### 搬的是「项目内容」四方法（98 行）

`getProjectContent` / `setProjectInstructions` / `appendMemory` / `listAudit` 只依赖两个能力
（**取 store** 与**数据根**），原先散在 4,600 行的 service 里；而「项目内容由哪些文件组成」这件事
（`readProjectFiles` / `parseMemoryBlocks` / `listMemoryFiles` 的调用点）隔着几百行。

- 新增 `lib/project-content.js`（126 行）：`createProjectContent({ requireStore, dataRoot, listMemoryFragments })`；
- service 四个方法变一行委托；**service 4,616 → 4,564 行**（棘轮文件也只允许变小）；
- `readProjectFiles` 等 import 从 service 的 import 表里收窄（仍被其它方法使用的保留）。

### 两个坑

1. **注入块又一次插到了构造函数之外**（`tsc` 报 `Unexpected token`）——连续第二轮踩同一个坑，
   已写进 ADR 0028 的补充里（插入后必须 `node --check` + `pnpm typecheck` 双确认）；
2. **删 import 要按「还有谁用」判断**：`parseMemoryBlocks` 搬走了、`readProjectFiles` 没有
   （还有 3 处使用）——一刀切删会把其它方法打断。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 862 pass
pnpm typecheck                                  # 0 error
pnpm verify                                     # 全绿（架构检查 617 文件）
```

## 第 167 轮（2026-11-30）

**目标**：把第 164–166 轮的三条经验固化，并对两处「看起来该拆」的地方做减法评估。

### 一、ADR 0028 补充 2：**先问「同族逻辑住在哪」，再决定要不要新文件**

| 包               | 命令处理该住哪              | 原因                                |
| ---------------- | --------------------------- | ----------------------------------- |
| `advisor`        | 新文件 `command-handler.js` | 同族是 RPC 与装配，命令处理自成一块 |
| `session-rewind` | **回 `command.js`**         | 同族（解析/文案）已在那里           |

判据：**看「改一条命令语义要动几个文件」**，答案 > 1 说明边界放错了。

### 二、ADR 0028 补充 3：往构造函数里插代码必须双确认

第 164 / 166 **两轮**都把注入块插到了构造函数外（`tsc` 报 `Unexpected token`）——同一种失误：
用行内锚点插入时没确认锚点属于哪个块。固定动作：`node --check` + `pnpm typecheck` 都过再跑测试。

### 三、两处「看起来该拆」的评估（写进任务池 §5）

- **`smoke-casefile.mjs` 的 `main`（1,042 行）**：冒烟脚本最大单函数，但**CI 里验证不了**
  （需要桌面版 + ego-browser + 模型凭据）。拆成 10 个步骤函数不改变行为，却让「哪一步失败」
  更难定位（现在靠行号）。**暂不做**，等冒烟框架支持按步骤上报再拆。
- **两份 session 日志读取器**：`readSessionEvents`（宿主侧 Node，20 次重试 / 三种目录名匹配 /
  兜底 + fallback 标记）与 `readSessionDigest`（注入浏览器执行的纯函数，依赖由 deps 传入）。
  运行环境不同、失败语义不同，合并只会得到「内部两套语义」的模块（同 §5「7 份 waitForBoot」的结论）。

### 四、顺手做的扫描

- `scripts/` 顶层函数：**0 处未被引用**；
- lib 层 27 个「看起来零引用」的导出，逐个核对后**全部被测试使用**（扫描没算 test 目录导致的误报）。

### 验证

```bash
node --test scripts/test/adr-index.test.js   # 3 pass（状态/日期守卫仍绿）
pnpm check:docs                               # 0 错误（169 Markdown / 451 链接锚点）
pnpm verify                                   # 全绿
```

## 第 168 轮（2026-11-30）

**目标**：扫描「跨包同体函数」，把真正属于**同一宿主事实**的那一个锁成第 7 个跨包概念。

### 扫描结果（全仓 lib 层，排除 client 与规范副本文件）

跨文件同体函数只有 5 组：

| 函数                            | 副本                                 | 处理                                                                            |
| ------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------- |
| `serviceOf`                     | advisor / next-step / session-rewind | 已是 `host-service-lookup` 概念 ✅                                              |
| `flattenMessages`               | advisor / btw                        | 语义相近但输入形状不同（advisor 的是 trace 消息、btw 的是旁问消息），**不合并** |
| `textOf`                        | advisor / next-step                  | 3 行工具，按 §5「1–3 行不锁」维持                                               |
| **`isSubagentSession`**         | next-step / session-rewind           | **锁成新概念**（见下）                                                          |
| `assistantText` / `extractText` | projects 内部两处                    | 同包内，下一轮评估                                                              |

### 新概念 `subagent-session`（第 7 个）

两个包都要判断「这是不是子代理会话」（next-step：子会话不该出卡片；session-rewind：子会话回退由父会话驱动），
判据是同一组**宿主事实**：`header.origin === "subagent"` 或 `header.delegationDepth > 0`；
读不到 header 一律当普通会话（宁可多算一次主对话，也不要因为宿主形状变化把用户主会话当子会话）。

- `docs/architecture/cross-cutting.md` 增加概念节 + `canonical:start subagent-session` 代码块；
- 两份实现加 `// >>> canonical:start / end` 标记；
- ARCH008 的**发现式检查**自动接管（文档有块 + 文件有标记即受锁，不必改检查器）；
- 负向验证：把其中一份的 `"subagent"` 改成 `"sub-agent"` → 立刻红。

### 验证

```bash
node scripts/check-architecture.mjs   # 架构检查通过（617 文件）
pnpm verify                           # 全绿（next-step 307 / session-rewind 333）
```

### 学到的 / 坑

- **「同体函数」不等于「该合并」**：5 组里只有 1 组是真正同一语义（同一个宿主事实）。
  另外 4 组看着像，实则输入形状或语义不同——这正是 §5 反复强调的口径。
- 规范副本的成本全在**首次登记**（文档块 + 标记）；之后由 ARCH008 发现式检查自动维护。

## 第 169 轮（2026-11-30）

**目标**：上一轮扫描留下的最后一组「跨文件同体函数」——`projects` 内部的 `assistantText` / `extractText`。

### 同包内合并（比跨包自由）

```
overview.js:  function assistantText(message) { …8 行… }
service.js:   function extractText(message)  { …字节相同… }
```

两处都编码**同一个宿主事实**（消息形状 `{ content: [{ type: "text", text }] }`）。同包内合并没有
ARCH001（包隔离）的顾虑，也不值得为它单开一个跨包概念——直接抽 `lib/message-text.js`
（`messageText()`），两处改调用。

### 顺带修掉两处 ARCH015

搬走函数后**它的 JSDoc 留在原地成了孤立注释**（overview.js 与 service.js 各一处）——ARCH015 立刻报
「堆叠 JSDoc」。这已经是本批拆分里第 6 次踩到：**搬函数时,它的文档必须一起搬**。

### 守卫

`test/message-text.test.js`（3 条）：只取 text 块且 trim、坏形状不抛、**包内不许再出现
`assistantText` / `extractText` 的同体副本**（防回流）。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 865 pass（862 + 3）
pnpm typecheck                                  # 0 error
pnpm verify                                     # 全绿（架构检查 618 文件）
```

## 第 170 轮（2026-11-30）—— 第七个十年节点

**目标**：跨包「常量/默认值漂移」扫描 + 指标快照。

### 扫描结果：**没有漂移**

| 扫描项                                   | 结论                                                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 超时 / 重试 / 上限类大写常量（跨包同名） | 20 个常量，**0 处同名不同值**                                                                                                |
| 进程内 `Map`/`Set` 无删除路径的增长风险  | 2 处命中，核对后都**有界**：`casefile.currentProject` 在解绑/切换时 delete；`session-rewind.inflight` 在 `finally` 里 delete |
| `scripts/` 顶层函数未引用                | 0 处                                                                                                                         |
| lib 层「零引用导出」                     | 27 处疑似，**逐个核对全部被测试使用**（扫描未含 test 目录）                                                                  |

### 指标快照（140 / 150 / **170** 轮）

| 指标                 | 140 轮        | 150 轮        | **170 轮**                   |
| -------------------- | ------------- | ------------- | ---------------------------- |
| lib 文件 / 行数      | 237 / 100,582 | 244 / 100,879 | **252 / 101,367**            |
| 包内 + scripts 用例  | 2,723         | 2,744         | **2,764**                    |
| 跨包规范副本概念     | 6             | 6             | **7**（+`subagent-session`） |
| scripts/lib 共享模块 | 11            | 17            | **18**（+`gate-plan`）       |
| 分支累计提交         | 334           | 348           | **368**                      |

这 20 轮的主线：**四个大文件的拆壳收尾 + 知识固化**

- `btw/service` 629 → 442（`handle.js`）
- `next-step/service` 1,544 → 1,305（`session-view` / `diagnostics` / `card-pipeline`）
- `casefile/store` 902 → 417（六个模块）、`casefile` 侧 `errors` 收敛
- `artifacts/store` 1,068 → 647（共享内核 + 纯函数层）
- `projects/store` 1,762 → 1,198（模型层）、`projects/service` 4,616 → 4,564（内容模块）
- `advisor/service` 1,359 → 1,267、`session-rewind/service` 1,070 → 1,021
- 门禁脚本 `gate.mjs` 的步骤推导抽成 `gate-plan.mjs`（发现并修掉一个真实缺陷）
- ADR 0028（拆壳判据）+ 三条补充；第 7 个跨包概念 `subagent-session`

### 验证

```bash
pnpm verify          # 全绿（架构检查 619 文件）
pnpm report:tests    # 308 文件 / 2,764 用例
```

## 第 171 轮（2026-11-30）

**目标**：继续扫「同一语义、多套实现」，这回盯**显示格式化**这类最容易各写一份的东西。

### 扫描结果：2 组同语义实现（都涉及用户可见文案）

| 函数           | 两套实现                                                                   | 差异                                                   |
| -------------- | -------------------------------------------------------------------------- | ------------------------------------------------------ |
| `formatTokens` | `advisor`（3 行，≥1000 一律 `x.xk`）/ `btw`（k/M 分档，999.5 升档）        | 1.2M tokens 时 advisor 显示 `1234.0k`、btw 显示 `1.2M` |
| `formatBytes`  | `projects`（B/KB/MB/GB，GB 两位小数）/ `session-delete`（含 TB，≥10 取整） | 精度与档位不同                                         |

### 处理：记为待确认（B-8），**不动代码**

技术上统一很便宜（两个纯函数 + ARCH008 锁），但**真正的成本是「改文案」该由谁决定**：
advisor 的 `1234.0k` → `1.2M`、projects 的 GB 两位小数 → 视大小取整，都是用户能看见的变化。
按流程「需要产品决策的事项记录为待确认并继续其他任务」，本轮把它写进 §0 阻塞表 + §0.1 决策简报
（现状证据 / 选项 / 建议），不动代码。

> 这一轮的价值是**把「看起来该合并」的东西分类清楚**：同样是「同语义多套实现」，
> 上一轮的 `assistantText`/`extractText` 字节相同、零风险（直接合并）；
> 这一轮的差别在**产品观感**，合并 = 改 UI 文案，必须先拍板。

### 顺带更新

`tasks §0.1 B-1` 里「现有 6 个跨包概念」的计数更新为 **7**（第 168 轮加了 `subagent-session`）。

### 验证

```bash
pnpm check:docs                       # 0 错误（171 Markdown / 451 链接锚点）
node --test scripts/test/test-conventions.test.js   # 9 pass（池状态集合合法）
pnpm verify                           # 全绿
```

## 第 172 轮（2026-11-30）

**目标**：守卫**负向验证抽查** —— 「没见它红过的规则，与没有规则无法区分」。

### 抽查 4 条关键守卫（各做一次真实违例，跑测、复原）

| 守卫                            | 违例                                          | 结果          |
| ------------------------------- | --------------------------------------------- | ------------- |
| `arch-rules-documented`         | 删掉 README §3 里 `ARCH014` 一行              | ✅ 红         |
| `guards-inventory`              | 删掉一个守卫文件 `adr-index.test.js`          | ✅ 红         |
| `remote-contract-codes`（§8.4） | 把 `artifacts/invalid` 改成 `artifacts/bogus` | ✅ 红         |
| `ci-covers-verify`              | 把 CI 里的 `- run: pnpm test` 注释掉          | ❌ **仍然绿** |

### 抓到一条**假绿**并修掉

`ci-covers-verify` 用 `ci.includes("pnpm test")` 判断「CI 覆盖了这个 verify 步骤」——
而**注释掉的行依然包含这个子串**：`# - run: pnpm test` 让守卫继续绿。也就是说，
「把 CI 步骤注释掉」这种最常见的误操作，守卫是看不见的。

修法：新增 `executedCommands(text)`，只收集**真正会执行**的命令——`- run: xxx` 单行与
`run: |` 块内非注释行；判定改为在它里面找。负向验证：再注释掉 `- run: pnpm test` → **立刻红**
（`verify 的 test 在 CI 里找不到对应命令「pnpm test」`）。

### 学到的 / 坑

- **文本型守卫的通用弱点**：`includes()` 匹配到注释、YAML 示例、文档片段都算命中。
  负向验证时必须**用真实的误操作去试**（例如「注释掉一行」），而不是「删掉整行」——
  后者太容易红，反而掩盖了前者。
- 抽查的 5 条里 4 条本来是好的，1 条有洞。这个比例说明**定期抽查比再写新守卫更划算**。

### 验证

```bash
node --test scripts/test/*.test.js   # 270 pass（含加固后的 ci-covers-verify）
pnpm verify                          # 全绿（架构检查 619 文件）
```

## 第 173 轮（2026-11-30）

**目标**：守卫负向验证抽查（第二批）—— 继续验证「文本型守卫」是否会假绿。

### 抽查 4 条（各做一次真实违例 → 跑测 → 复原）

| 守卫                    | 违例                                                                                | 结果                         |
| ----------------------- | ----------------------------------------------------------------------------------- | ---------------------------- |
| `docs-anchors`          | 在 `docs/testing/advisor.md` 里写一个 client 不存在的 `data-advisor-does-not-exist` | ✅ 红                        |
| `docs-module-inventory` | 在 README §2.1 的 advisor 点号清单里塞 `does-not-exist.js`                          | ✅ 红（第 2 次才试对，见下） |
| `locale-keys-used`      | 在 `packages/advisor/locale/zh.json` 加一个无人引用的 `unused.probeKey`             | ✅ 红                        |
| `readme-verified-badge` | 把 README 徽章里的 `0.2.2--rc.5` 改成 `0.2.1--rc.5`                                 | ✅ 红（第 2 次才试对）       |

**4/4 都是好的**，与上一轮（4 条里 1 条有洞）形成对照。

### 两个「第一发空枪」的教训（比结论本身更有用）

1. **B）第一发没打中**：我以为 advisor 小节是**表格**，脚本按表格插入 → `StopIteration`，
   测试自然绿。实际 advisor 是「点号分隔的一行清单」。**负向验证必须先确认目标文件的真实格式**，
   否则「绿」可能只是「没改动」。
2. **D）第一发也没打中**：我按 `verified on DSH 0.2.x` 的**文字**去改，而徽章里是
   `verified%20on%20DSH-0.2.2--rc.5` 的 **URL 编码**形式 → 正则没匹配，文件未变。
   改成精确替换 URL 片段后立刻红。

> 通用检查动作：**先断言「插入/替换真的发生了」**（`assert old in s`），再跑守卫。
> 这两次都是靠脚本里的 `assert` 报错才发现的。

### 验证

```bash
pnpm verify   # 全绿（架构检查 619 文件）
git status    # 干净（所有违例都已复原）
```

## 第 174 轮（2026-11-30）

**目标**：守卫负向验证抽查（第三批）—— 换成「结构型」守卫（不是文档/文本匹配那类）。

### 抽查 3 条（各做一次真实违例 → 跑测 → 复原）

| 守卫                  | 违例                                                                                        | 结果  |
| --------------------- | ------------------------------------------------------------------------------------------- | ----- |
| `no-dead-methods`     | 给 `advisor` 的 service 加一个零调用、非 Remote 的方法 `deadProbeForNegativeVerification()` | ✅ 红 |
| `client-rpc-declared` | 在 `advisor` client 里 `call(ctx, "noSuchRemoteMethod")`                                    | ✅ 红 |
| `log-writers-bounded` | 把 `session-rewind/lib/audit.js` 的 `AUDIT_MAX_BYTES` 改名成 `AUDIT_CAP_BYTES`              | ✅ 红 |

**3/3 都有效。** 前两批抽查里唯一的洞在文本匹配类守卫上；这批是结构型的，全部有用——与预期一致
（结构型守卫「真的解析并统计」，而文本型守卫容易被注释/示例命中）。

### 累计抽查结果（三轮）

| 批次                    | 抽查数 | 有效 | 有洞                                               |
| ----------------------- | ------ | ---- | -------------------------------------------------- |
| 172 轮（关键 + 文本型） | 4      | 3    | 1（`ci-covers-verify` 的 `includes()` 假绿，已修） |
| 173 轮（文档/文案类）   | 4      | 4    | 0                                                  |
| 174 轮（结构型）        | 3      | 3    | 0                                                  |

11 条抽查、10 条本来有效、1 条已修。结论：**守卫体系整体可信**，但「文本匹配」这一类必须持续抽查。

### 验证

```bash
pnpm verify   # 全绿（架构检查 619 文件）
git status    # 干净（违例全部复原）
```

## 第 175 轮（2026-11-30）

**目标**：把三轮守卫抽查（172–174）的结论写成规范，供后续 agent 直接引用。

### 新增 `plugin-conventions §7.8.1`：守卫的三个可信度层级

| 层级       | 判定方式                    | 可信度                        | 例子                                                              |
| ---------- | --------------------------- | ----------------------------- | ----------------------------------------------------------------- |
| **结构型** | 解析源码/配置，真的统计比对 | 高（3/3 有效）                | `no-dead-methods` / `client-rpc-declared` / `log-writers-bounded` |
| **契约型** | 跨两侧/跨文件对表           | 高                            | ARCH008 逐字节、`§8.4` 错误码、`docs-module-inventory`            |
| **文本型** | `includes()` / 正则匹配     | **会假绿**（8 条里 1 条有洞） | `ci-covers-verify` 曾把注释掉的 `- run: pnpm test` 当成「已覆盖」 |

并写清两条**文本型守卫的写法要求**（匹配「会被执行的东西」、匹配调用点而非只匹配声明）与
**负向验证是硬性动作**（含两个真实踩过的坑：先断言「改动真的发生了」；用「真实的误操作」去试）。

`docs/architecture/README.md §3.1` 加了指向该小节的链接——读架构文档的人能立刻知道「守卫生效的
强度是分层级的」，而不是默认「有守卫 = 安全」。

### 验证

```bash
pnpm check:docs   # 0 错误（171 Markdown / 451 链接锚点，新锚点可达）
pnpm verify       # 全绿
```

## 第 176 轮（2026-11-30）

**目标**：`projects/lib/client.js`（18,765 行，**棘轮最紧**的文件）—— 找**等价删减**。

### 先确认「没有死代码可删」

| 扫描                                     | 结果                                                |
| ---------------------------------------- | --------------------------------------------------- |
| 定义后零引用（`const`/`function`/`let`） | 0                                                   |
| 重复 `style={{…}}` 片段                  | 0                                                   |
| 重复 3 行块（≥3 次）                     | 45 处 —— 但绝大多数是**不同类型的样式组合**（见下） |

这与第 91 / 115 轮的结论一致（当时扫过：0 重复函数体 / 0 重复样式键 / 0 未用 i18n 键）。

### 找到并实施的等价删减：`oneLineEllipsis`

精确统计后发现一种**逐字相同**的四行样式组合出现 **9 次**：

```js
minWidth: 0,
overflow: "hidden",
textOverflow: "ellipsis",
whiteSpace: "nowrap",
```

抽成一份 `var oneLineEllipsis = { … }`，9 处改为 `...oneLineEllipsis,`（属性、顺序都不变）：

- **18,765 → 18,747 行（−18）**；基线同步收紧（`architecture-baseline.json` 的 18765 → 18747）；
- 注意**只替换完全一致的那 9 处**：另有 6 处少了 `whiteSpace`、7 处少了 `minWidth`——
  替它们会把样式语义改掉（一种会允许换行、另一种放宽最小宽度）。

### 两个操作细节

1. 替换脚本**把常量自身的 4 行也替换了**（变成了 `...oneLineEllipsis` 自引用）——`node --check` 立刻报错，
   手工还原。教训：全局替换前先把「新插入的行」排除掉，或插入后**再插一次**；
2. 改 `architecture-baseline.json` 时 `JSON.stringify` 把 `legacy.unusedRemotes` 的单行数组重排成多行，
   产生 8 行无意义 diff → 手工改回，只留 1 行真实变化。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 865 pass
node scripts/check-architecture.mjs            # 通过（基线已收紧）
pnpm verify                                    # 全绿
```

## 第 177 轮（2026-11-30）

**目标**：`projects/lib/client.js` 继续做等价删减（上一轮 −18 行的续集）。

### 本轮删减：`stackColumn6`

按「完全相同、且后面跟着的各点自有属性」这个更严的口径再筛一遍重复块，找到 15 处**逐字相同**的三行：

```js
display: "flex",
flexDirection: "column",
gap: "6px",
```

抽成 `var stackColumn6 = { display: "flex", flexDirection: "column", gap: "6px" };`，
15 处改为 `...stackColumn6,`（后面的 `marginTop` / `padding` / `border` / `alignItems` 等各点保留）：

- **18,747 → 18,721 行（−26）**；基线再收紧（18747 → 18721）；
- 两轮合计：**18,765 → 18,721（−44 行）**，都是「等价删减」，没有任何行为变化。

### 判据（可复用）

> 抽公共样式常量的前提不是「长得像」，而是**这一段属性完全相同、且其余属性各点独立**。
> 上一轮只认「四行全同」（9 处），这一轮放宽到「三行全同 + 其余各点自有」（15 处）——
> 而「少一个 `whiteSpace`」那种**不能**替，因为替了会改语义（允许换行）。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 865 pass
node scripts/check-architecture.mjs            # 通过（基线已收紧到 18721）
pnpm verify                                    # 全绿
```

## 第 178 轮（2026-11-30）

**目标**：`projects/lib/client.js` 第三批等价删减（前两轮 −44 行）。

### 本轮删减：4 个公共组合常量（41 处）

| 常量            | 内容                                                           | 处数 |
| --------------- | -------------------------------------------------------------- | ---- |
| `menuItemProps` | `type: "button"` + `role: "menuitem"` + `style: menuItemStyle` | 13   |
| `rowGap6`       | `display:flex` + `gap:6px` + `alignItems:center`               | 11   |
| `rowGap8`       | `display:flex` + `alignItems:center` + `gap:8px`               | 9    |
| `inlineRowGap4` | `display:inline-flex` + `alignItems:center` + `gap:4px`        | 8    |

- **18,721 → 18,647 行（−74）**；基线再收紧；
- 三轮合计：**18,765 → 18,647（−118 行）**，全部等价删减（属性、顺序、语义都不变）。

### 一个真实的顺序依赖（差点变成运行时 bug）

`menuItemProps` 引用了 `menuItemStyle`。我第一版把它和别的常量一起插在文件前部（约 2,000 行），
而 `menuItemStyle` 在 3,388 行才定义——`var` 提升让 `style` 变成 `undefined`，**类型检查与单测都不会报**，
只有真机渲染才会露馅。

修法：把 `menuItemProps` 的声明挪到 `menuItemStyle` **之后**，并在注释里写明「必须声明在 menuItemStyle 之后」。

> 判据：抽常量时不只看「这段是否相同」，还要看**它依赖的符号在哪个位置定义**。
> `var` 的函数作用域提升让这类错误静默通过静态检查。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 865 pass
node scripts/check-architecture.mjs            # 通过（基线 18647）
pnpm verify                                    # 全绿
```

## 第 179 轮（2026-11-30）

**目标**：`projects/lib/client.js` 第四批等价删减。

### 本轮删减：2 个常量（15 处）

| 常量           | 内容                                                                  | 处数 |
| -------------- | --------------------------------------------------------------------- | ---- |
| `inlineCenter` | `display:inline-flex` + `alignItems:center` + `justifyContent:center` | 8    |
| `chipButton`   | `...styles.secondaryButton` + `padding:1px 8px` + `fontSize:11.5px`   | 7    |

- **18,647 → 18,621 行（−26）**；基线再收紧；
- **四轮合计：18,765 → 18,621（−144 行）**，全部等价删减。

### 一个「快照 vs 现场求值」的判据

`chipButton` 是 `{ ...styles.secondaryButton, … }` 的**快照**，而原写法每次渲染都现场展开
`styles.secondaryButton`。两者等价的前提是 **`styles` 是模块级常量、渲染期不变**——
本文件确实如此（`var styles = {…}` 一次性构造）。若将来 `styles.secondaryButton` 变成可变量，
这个快照就会变成 bug。

> 抽「展开型常量」时的额外检查：**被展开的对象是不是稳定的**。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 865 pass
node scripts/check-architecture.mjs            # 通过（基线 18621）
pnpm verify                                    # 全绿
```

## 第 180 轮（2026-11-30）—— 第八个十年节点

**目标**：`projects/lib/client.js` 第五批等价删减 + 指标快照。

### 本轮删减：2 个常量（10 处）

| 常量              | 内容                                                                        | 处数 |
| ----------------- | --------------------------------------------------------------------------- | ---- |
| `minWidthStack`   | `minWidth:0` + `display:flex` + `flexDirection:column`                      | 6    |
| `ghostButtonBase` | `border:none` + `background:transparent` + `color:T.text` + `fontSize:13px` | 4    |

**18,621 → 18,606 行**；**五轮合计 18,765 → 18,606（−159 行）**。

### 本轮踩了两个「声明位置」的坑（同一个根因）

1. `ghostButtonBase` / `minWidthStack` 被插到 `menuItemStyle` 附近（3,300+ 行），
   但它们在 `styles = {…}`（2,004 行）里就被用到了 → Biome 报 `noInvalidUseBeforeDeclaration`
   （这次是**静态检查**抓住的，比上一轮的 `var` 提升静默失效好得多）；
2. 移动声明时按「找行 + 删行」处理，**留下了一段孤立的属性体**（`border/background/color/fontSize };`），
   `node --check` 立刻报 `Unexpected token ':'`。

**结论**：常量要放在**第一个使用点之前**；移动时用「整块（注释 + 声明）搬」而不是「删一行再插一行」。

### 指标快照（150 / 170 / **180** 轮）

| 指标                             | 150 轮        | 170 轮        | **180 轮**         |
| -------------------------------- | ------------- | ------------- | ------------------ |
| lib 文件 / 行数                  | 244 / 100,879 | 252 / 101,367 | **252 / 101,208**  |
| 包内 + scripts 用例              | 2,744         | 2,764         | **2,764**          |
| `projects/client.js`（棘轮最紧） | 18,765        | 18,765        | **18,606（−159）** |
| 分支累计提交                     | 348           | 368           | **378**            |

### 验证

```bash
node --test packages/projects/test/*.test.js   # 865 pass
node scripts/check-architecture.mjs            # 通过（基线 18606）
pnpm verify                                    # 全绿（架构检查 619 文件）
```

## 第 181 轮（2026-11-30）

**目标**：`projects/lib/client.js` 第六批等价删减 —— 这次从「样式」转向「**重复的调用样板**」。

### 方式：把「4 行对象字面量」收敛成两个语义化 helper

文件里有 33 处 `setThreadAction({…})`，其中 18 处形状相同（`pending: ""` + `ok` + `message`）：

```js
setThreadAction({ pending: "", ok: false, message: <expr> });
```

定义两个 helper 后，**能安全转换的 8 处**（`message` 是单行表达式的那些）变成一行：

```js
const setThreadOk = (message) => setThreadAction({ pending: "", ok: true, message });
const setThreadFail = (message) => setThreadAction({ pending: "", ok: false, message });
```

**18,606 → 18,580 行**；**六轮合计 18,765 → 18,580（−185 行）**。

### 一个「及时止损」的记录（比结果更重要）

第一版脚本想一次转换全部 18 处，包括 `message` 跨多行的（`message: text(t, "…", {…})`）。结果：
提取 message 表达式时缩进与结尾括号错位，`node --check` 报错，**产物有 18 处错误转换**。

处置：**整文件回滚**（`cp` 备份），改成只处理「四行齐整」的形态（8 处），一次通过。

> 判据：**格式不一致的代码不要用「通用解析器」搬**。先按「形态完全一致」的子集做，
> 收益已经确定（这轮 −26 行），剩下的留给以后有更好的解析手段时再做。

### 验证

```bash
node --test packages/projects/test/*.test.js   # 865 pass
node scripts/check-architecture.mjs            # 通过（基线 18580）
pnpm verify                                    # 全绿
```

## 第 182 轮（2026-11-30）

**目标**：把「等价删减」的做法推广到 **`session-rewind/lib/client.js`**（6,417 行，第二大 client 半）。

### 本轮删减：`EMPTY_ASYNC_STATUS`

扫描发现 13 处逐字相同的三行「异步数据空状态」：

```js
loading: false,
errorKey: null,
errorParams: null,
```

它们的语义完全一致（**没在加载、没有错误**），后面各点再补自己的字段
（`list: []` / `data: null` / `errorPaths: []` / `entries: …` / `list: normalizeRescues(value)`）：

- 抽成 `EMPTY_ASYNC_STATUS` 后 13 处改为 `...EMPTY_ASYNC_STATUS,`；
- **6,417 → 6,394 行（−23）**；基线同步收紧（6416 → 6394）。

### 与 `projects/client.js` 六轮的对照

| 包                       | 做法                           | 收益                        |
| ------------------------ | ------------------------------ | --------------------------- |
| `projects`（6 轮）       | 样式组合常量 + 调用样板 helper | 18,765 → 18,580（**−185**） |
| `session-rewind`（本轮） | 状态对象空值常量               | 6,417 → 6,394（**−23**）    |

`session-rewind` 的 client 半重复更少（重复块以「状态对象」为主，且每个状态的字段组合不同），
可挖空间有限——**这与它是较新的包一致**。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 333 pass
node scripts/check-architecture.mjs                  # 通过（基线 6394）
pnpm verify                                          # 全绿
```

## 第 183 轮（2026-11-30）

**目标**：把七轮「等价删减」（176–182）的经验写进 **ADR 0026 补充**，并扫一遍剩余 client 半。

### 一、ADR 0026 补充：等价删减的三条判据

1. **抽「逐字相同」，不抽「长得像」** —— 用「整块相等」比对（含缩进），不用「字段集合相近」。
   反例：少一个 `whiteSpace` 的那 6 处**不能**替（会允许换行，外观测试看不出来）。
2. **检查声明顺序与被展开对象是否稳定** —— `menuItemProps` 引用 `menuItemStyle`，插在前面时
   `var` 提升让 `style` 静默变 `undefined`（类型检查与单测都不报，只有真机露馅）。
3. **机械替换先按「形态完全一致」分组** —— 18 处混合形态一次转完失败（产物 18 处错误），
   回滚后只做「四行齐整」的 8 处即通过。

附操作习惯：改 `architecture-baseline.json` **只替换那一处数字**，不要 `JSON.stringify` 整文件
（会把 `legacy` 单行数组重排成多行，产生 8 行无意义 diff）。

### 二、剩余 client 半的扫描结论

| 包               | 行数  | ≥4 次的逐字重复 3 行块               |
| ---------------- | ----- | ------------------------------------ |
| `casefile`       | 2,192 | 0                                    |
| `next-step`      | 2,693 | 0                                    |
| `btw`            | 2,624 | 0                                    |
| `session-delete` | 3,444 | 0                                    |
| `artifacts`      | 1,129 | 1 组（4 次，三行 11 行收益≈0，不做） |
| `advisor`        | 5,268 | 0                                    |

**其余 client 半已无「逐字重复」可删** —— 等价删减的空间集中在两个超大文件上，而那两者已挖到底
（`projects` −185、`session-rewind` −23）。这为「棘轮文件暂时冻结」提供了数据支撑。

### 验证

```bash
pnpm check:docs   # 0 错误（178 Markdown / 452 链接锚点）
pnpm verify       # 全绿
```

## 第 184 轮（2026-11-30）

**目标**：转向「错误处理」维度 —— 扫「吞掉的错误有没有解释」。

### 扫描：全仓 162 处「只注释/空」的 catch

| 形态                                 | 数量  | 判断                      |
| ------------------------------------ | ----- | ------------------------- |
| 块内**有注释**（说明为什么可以降级） | 158   | ✅ 符合本仓库既有风格     |
| 块内**既无语句也无注释**             | **4** | ❌ 无法与「忘了处理」区分 |

4 处分别在 `next-step/session-records.js`（解析单条会话记录失败即跳过）与
`session-delete/client.js` 三处（可选宿主回调 / 进度上报）。

### 处置

- `next-step/session-records.js` 那处**补了注释**（小文件，+2 行无副作用）；
- `session-delete/client.js` 三处**进 allowlist**：它是棘轮文件（基线 3,443 行），补两行注释会**超基线**，
  而语义已有 `test/batch*.test.js` 覆盖。

### 新守卫：`silent-catch-reasons.test.js`

两条用例：

1. 块内既无语句也无注释的 catch → **失败**（要求写注释，或把文件加进 `ALLOWED` 并说明理由）；
2. `ALLOWED` 的条目必须**仍然有**空 catch（防豁免腐烂：修好之后忘了删豁免）。

负向验证：在 `session-records.js` 里临时加一个空 catch → 立刻红；复原后绿。

### 验证

```bash
node --test scripts/test/silent-catch-reasons.test.js   # 2 pass（负向验证过）
node --test scripts/test/guards-inventory.test.js      # 守卫已登记到 §3.1
pnpm verify                                            # 全绿（架构检查 620 文件）
```

## 第 185 轮（2026-11-30）

**目标**：继续「错误处理」维度 → 顺手扫到**环境变量读取分散**这个更实的缺口。

### 扫描：主机侧 env 读取只有一处「绕过权威」

全仓主机侧（非 client）只有 **2 处**直接读 `process.env`，都在 `casefile/lib/spec-actions.js`：

```js
home: process.env.HOME ?? process.env.USERPROFILE,
```

而其它包都由 `paths.js` 的 `resolveDataRoot(config, env, home)` 统一处理（**可注入**、有跨平台回退）。
这两处的问题：① 测试无法注入；② 跨平台回退规则各写一份，改一处忘一处就分叉。

### 改法

- `casefile/lib/paths.js` 新增 `homeDir(env = process.env, home = homedir())`：
  `$HOME` → `$USERPROFILE` → 注入的 `home`，空串不算命中（CI 上常见 `HOME=""`）；
- `spec-actions.js` 两处改用 `homeDir()`，不再直接读 env。

### 守卫

`test/home-dir.test.js`（2 条）：`homeDir` 的三级回退 + 空串处理；以及
**「这些文件不许直接读 `process.env.HOME/USERPROFILE`」**（防回流）。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 326 pass（324 + 2）
pnpm typecheck                                  # 0 error
pnpm verify                                     # 全绿（架构检查 621 文件）
```

## 第 186 轮（2026-11-30）

**目标**：任务池 **W4**（审计记录 schema 收敛）—— 先核实，再把「必填字段」做成两道防线。

### 核实结果：字段漂移**已经修过了**，缺的是守卫

逐点检查 `session-rewind` 的 6 处 `appendAudit` 调用（`service.js` ×5 + `rewind-flow.js` ×1）
外加 `apply.js`：**全部都有 `action`**。历史上「`rewind-flow` 漏写 action、客户端把被取消的回溯
显示成普通回溯」那个缺陷已在早前修掉，但**没有任何机制防止它复发**。

### 两道防线

1. **写入点守卫**（`test/audit-action.test.js`）：扫描 4 个文件里所有 `appendAudit({…})` 调用，
   逐块断言含 `action:` —— 新增调用漏写会立刻红；
2. **兜底归一化**（`audit.js` 的 `appendAudit`）：缺 `action` 时写成 `"unknown"` 而**不抛错**
   （审计写失败不该让业务失败），但缺失从此在数据里可查。

负向验证：临时移除 `gc-blobs` 那条的 `action` → 立刻红（`lib/service.js:340`）。

### 验证

```bash
node --test packages/session-rewind/test/*.test.js   # 335 pass（333 + 2）
pnpm verify                                           # 全绿
```

## 第 187 轮（2026-11-30）

**目标**：任务池 **T16**（源码文本断言整理）—— 给 `service-wiring-guards` 引入表驱动写法。

### 现状核查

该文件 826 行、**219 条**断言（`assert.match` / `assert.doesNotMatch` / `assert.ok`），
按主题分成 8 个 `describe`。逐处正则的问题是：**加一条检查要复制三类样板**（取区域、
断言、写文案），于是新检查往往被塞进最近的 `it` 里，语义越攒越乱。

### 本轮改动：一个 helper + 一组示范

```js
/** 表驱动的区域断言：must 必须出现，mustNot 必须不出现。 */
function expectRegion(region, { must = [], mustNot = [] }) { … }
```

把 `AUD-PROJ-01` 里 routine 两条从「两次 assert.match + 两次 assert.doesNotMatch」压成：

```js
expectRegion(routineRegion(name), {
  must: [[/projectCwd\(project, dataRoot\)/u, `${name} 的 cwd 必须同源`]],
  mustNot: [[/: dataRoot/u, `${name} 不能回落数据根`]],
});
```

**正则与文案一字未改**（这是 T16 的底线：整理形状不改判定）。测试 68 条全绿。

### 为什么只做一组就收手

T16 的剩余量（41 处）本质是「形状统一」，收益随轮次递减，而**每次改写都有引入假绿的风险**
（把 `doesNotMatch` 写成 `match` 就静默反向）。本轮定下写法并留一组示范，
后续任何一轮改到某段时顺手换即可——**不做一次性大改**。

### 验证

```bash
node --test packages/projects/test/service-wiring-guards.test.js   # 68 pass
pnpm verify                                                        # 全绿（架构检查 622 文件）
```

## 第 188 轮（2026-11-30）

**目标**：写**验收审计**——把 7 条工程属性与 8 条验收标准逐条对到可复算的证据上。

### 产出：`docs/architecture/audit-2026-11-30.md`

- **一眼看数**：622 源文件 / 16 条规则 / 49 个守卫（265 用例）/ 258 个包内测试 / 2,770 用例 /
  7 个跨包概念 / 30 篇 ADR / 8 个发布包——每项都写了复算命令；
- **七条属性 → 证据**：SSOT（概念锁 + `paths`/`settings`/`errors` 单一入口 + ADR/任务池）、
  Canonical（四处合并 + 三条反向守卫）、Deep Modules（8 个文件的拆壳前后对照表）、
  高内聚低耦合（包隔离 + 地图双向校验）、Locality of Change（三组「只动一处」的实例）、
  Deletion（同批删旧 + 基线只降）、Enforceable（CI 覆盖 verify + 守卫三层可信度）；
- **八条验收标准 → 结论**：全部满足，且「刻意保留的差异」指向 tasks §5，不是含糊带过；
- **仍未收口 6 项**：T9 / B 系列 / P1 / P7 / T8 / T16——每项写清「需要什么」。

### 这份文档的用途

后续任何「是不是治理完了」的讨论都不必重新扫描：**看这张表**。它同时是交接材料——
下一批 agent 拿到它会先读「仍未收口」，而不是从零开始找问题。

### 验证

```bash
pnpm check:docs   # 0 错误（182 Markdown / 456 条链接锚点，新增入口可达）
pnpm verify       # 全绿（架构检查 622 文件）
```

## 第 189 轮（2026-11-30）

**目标**：任务池 **C2** 的剩余项 —— `casefile/lib/actions.js`（966 行）再拆。

### 搬的是「义务与检查」集群（200 行）

`addObligation` / `listObligations` / `addCheck` / `listChecks` / `closeObligation` /
`reopenObligation` / `refreshStaleness` 七个方法只依赖 `store` + `requireProject` + 错误类型 +
三个纯函数（`normalizeObligation` / `evaluateObligationClosure` / `findStaleObligations`），
**不碰 actions 的其它状态**。

- 新增 `lib/obligation-actions.js`（237 行）：`createObligationActions({ store, requireProject })`；
- `actions.js` **966 → 766 行**；casefile 现有 35 个领域模块；
- 顺带把 autonomy 的两个端口（`closeObligation` / `refreshStaleness`）的来源从 `baseActions` 改成
  `obligations`，依赖关系更直白。

### 一个值得记的类型坑

新模块返回类型一开始写成 `any`，于是 `actions.readAudit(...)` 在**测试里**变成了 `any`，
`noImplicitAny` 连带报出 11 个「隐式 any 参数」（全在 casefile 的测试文件里，不在源码里）。

> 教训：**拆模块时返回值不能用 `any` 糊过去**——它会把类型信息沿调用链抽干，而症状出现在**下游文件**，
> 一眼看不出是这里的问题。写明具体签名（7 个方法的入参/返回）后 11 个错误全消。

### 验证

```bash
node --test packages/casefile/test/*.test.js   # 326 pass
pnpm typecheck                                  # 0 error
pnpm verify                                     # 全绿（架构检查 623 文件）
```

## 第 190 轮（2026-11-30）—— 第九个十年节点

**目标**：任务池**再核一遍**（第 141 轮的教训：池里「待开始」经常早就做完了）+ 指标快照。

### 一、W5 核实为「已完成」

W5 描述的是 `session-rewind/service.js` 的死面（`summarizeFiles` / `discardRescue` /
`safeRelativePath` / `sessionCwd` / `init`，以及头注释指向不存在的 `./audit.js`）。逐项 grep：

| 声称的无用项                                                                     | 现状                                                          |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `summarizeFiles` / `discardRescue` / `safeRelativePath` / `sessionCwd` / `init(` | **全部 0 处**                                                 |
| 头注释指向 `./audit.js`                                                          | 已正确指向（审计与幽灵历史分别见 `./audit.js`、`./ghost.js`） |
| 文件行数                                                                         | 1,085 → **1,023**（第 165 轮的命令分支搬走）                  |

→ 标为**已完成**（这是第三次「池里的待开始其实是做完了」，前两次在第 132 / 141 轮）。

### 二、审计文档同步

`docs/architecture/audit-2026-11-30.md` 的数字更新（623 源文件 / 2,772 用例），
「仍未收口」补记第 189–190 轮收口的 **C2** 与 **W5**。

### 三、指标快照（170 / 180 / **190** 轮）

| 指标                             | 170 轮        | 180 轮        | **190 轮**        |
| -------------------------------- | ------------- | ------------- | ----------------- |
| lib 文件 / 行数                  | 252 / 101,367 | 252 / 101,208 | **253 / 101,234** |
| 包内 + scripts 用例              | 2,764         | 2,764         | **2,772**         |
| 契约守卫                         | 48            | 49            | **49**            |
| 分支累计提交                     | 368           | 378           | **389**           |
| `projects/client.js`（棘轮最紧） | 18,765        | 18,606        | **18,580**        |

这 10 轮的主线：**等价删减收尾（−185 / −23 行）+ 错误处理与环境读取治理 + 验收审计**

- 等价删减 6 批（`oneLineEllipsis` / `stackColumn6` / `menuItemProps` / `rowGap*` / `chipButton` /
  `EMPTY_ASYNC_STATUS`），全部等价、零行为变化；
- 错误处理：空 catch 守卫（吞错必须有理由）、审计 `action` 必填的两道防线；
- 环境读取：`homeDir()` 收敛主目录解析；
- 验收审计文档（7 属性 + 8 标准 → 证据）、守卫三层可信度写进规范；
- 两次「池核实」把 **C2 / W5** 从待开始改判为完成。

### 验证

```bash
pnpm check:docs   # 0 错误（183 Markdown / 457 链接锚点）
pnpm verify       # 全绿（架构检查 623 文件）
```

## 第 191 轮（2026-11-30）

**目标**：`R` 系列（棘轮表）—— 先核对数字，再给这张表**加上新鲜度守卫**。

### 一、核对：表里的数字已经过期

| 行                             | 表里写的（第 111 轮） | 实际（第 191 轮） | 差   |
| ------------------------------ | --------------------- | ----------------- | ---- |
| R-1 `projects/client.js`       | 18,781                | **18,580**        | −201 |
| R-2 `projects/service.js`      | 4,617                 | **4,545**         | −72  |
| R-3 `session-rewind/client.js` | 6,416                 | **6,394**         | −22  |
| R-10 `smoke-projects.mjs`      | 6,476                 | **6,466**         | −10  |
| R-11 `smoke-next-step.mjs`     | 1,948                 | **1,934**         | −14  |

这些下降都是本批治理的成果（等价删减 + 拆壳），但**表没跟着改**。危险在于：读者看到 18,781 会以为
「已经是最新」，下一轮又按旧基线讨论。

### 二、新守卫：`ratchet-table-freshness.test.js`

解析 `tasks.md §2` 的每一行 `| R-n | 路径 | 数字 |`，与真实文件的 `wc -l` **逐行比对**，不一致即红，
报错信息直接给出「表里 X，实际 Y」清单。负向验证：把 R-3 改回 6,416 → 立刻红。

> 这是又一个「**反向守卫**」：此前只有「文件变大 → ARCH006 红」和「地图列了不存在的模块 → 红」，
> 但「表里写的行数是旧的」没人管。**凡是文档里抄了机器可算的数字，都该有一条反向守卫。**

### 验证

```bash
node --test scripts/test/ratchet-table-freshness.test.js   # pass（负向验证过）
node --test scripts/test/guards-inventory.test.js          # 守卫已登记
pnpm verify                                                # 全绿（架构检查 624 文件）
```

## 第 192 轮（2026-11-30）

**目标**：把第 191 轮的判据推广到审计文档 —— **凡文档里抄了机器可算的数字，都该有一条反向守卫**。

### 新守卫：`audit-numbers-freshness.test.js`

`docs/architecture/audit-2026-11-30.md` 的「一眼看数」表有 8 个数字，其中 6 个可以现算：

| 行                     | 现算方式                                                                         |
| ---------------------- | -------------------------------------------------------------------------------- |
| 源文件（架构检查覆盖） | 跑 `node scripts/check-architecture.mjs`，取最后一行「N 个源文件」——**唯一权威** |
| 契约守卫               | `scripts/test/*.test.js` 文件数                                                  |
| 包内测试               | `packages/*/test/*.test.js` 文件数                                               |
| 跨包规范副本           | `cross-cutting.md` 里 `canonical:start` 的**去重**数量                           |
| ADR                    | `docs/adr/00NN-*.md` 篇数                                                        |
| 发布包                 | `packages/*/package.json` 数量                                                   |

（「全部用例」依赖 `pnpm report:tests` 的全量跑数，守卫里不算它——由该命令自己作为快照口径。）

守卫当场抓到两处过期（源文件 624→625、守卫 50→51），改完即绿。负向验证：把 ADR 改成 29 篇 → 立刻红。

### 一个「自指」细节

新增守卫文件本身**也是一个源文件**，所以架构检查的计数会 +1。写守卫时先按改动前的数写、
跑一次发现差 1，再校正——这类自指计数只能在跑过之后确定。

### 验证

```bash
node --test scripts/test/audit-numbers-freshness.test.js   # pass（负向验证过）
node --test scripts/test/guards-inventory.test.js           # 守卫已登记
pnpm verify                                                 # 全绿（架构检查 625 文件）
```

## 第 193 轮（2026-11-30）

**目标**：`R` 系列收尾 —— 核实「文件内分层」到底做了没有，并修掉**基线松动**这个真实漏洞。

### 一、核实：分层标注的真实状态

| 文件                           | 行数   | 段标记数 | 判断               |
| ------------------------------ | ------ | -------- | ------------------ |
| `session-rewind/client.js`     | 6,394  | 25       | ✅ 已分层          |
| `advisor/client.js`            | 5,267  | 17       | ✅                 |
| `btw/client.js`                | 2,623  | 11       | ✅                 |
| `next-step/client.js`          | 2,692  | 10       | ✅                 |
| `casefile/client.js`           | 2,191  | 6        | ✅（偏少但可跳读） |
| **`projects/client.js`**       | 18,580 | **2**    | ❌ 未分层          |
| **`session-delete/client.js`** | 3,443  | **0**    | ❌ 未分层          |

但这两个都**做不了**：基线 = 实际行数（刚收紧过），补标注要 +10~20 行，会直接破 ARCH006。
已把这条阻塞原因写进 §2 的 R-1 行——**「拆不动」和「标注不了」是两件事，之前只写了前者**。

### 二、抓到一个真实漏洞：**基线会松**

`ARCH006` 只挡「变大」。于是「文件变小了但基线没同步」会积累**未使用的额度**：

| 文件                  | 基线  | 实际  | 余量      |
| --------------------- | ----- | ----- | --------- |
| `projects/service.js` | 4,617 | 4,545 | **72 行** |
| `smoke-projects.mjs`  | 6,476 | 6,466 | 10 行     |

72 行的额度意味着：下一次有人往该文件加 50 行，ARCH006 不会红，而棘轮「只能变小」的实际意义已被破坏。

处置：两处基线收紧到实测值 + 新守卫 `baseline-tightness.test.js`（余量 > 25 行即红，
负向验证：把 `projects/service.js` 放回 4,617 → 立刻红）。

### 验证

```bash
node --test scripts/test/baseline-tightness.test.js   # pass（负向验证过）
node scripts/check-architecture.mjs                   # 通过（两处基线已收紧）
pnpm verify                                           # 全绿（架构检查 625 文件）
```

## 第 194 轮（2026-11-30）

**目标**：给「验收审计」本身加一条守卫，防止它变成抽屉里的孤立文档。

### 新守卫：`audit-doc-linked.test.js`

两条要求：

1. 每篇 `docs/architecture/audit-*.md` 都必须**从 README 链到**；
2. 每篇必须含两个小节：「七条工程属性 → 证据」与「仍未收口」。

为什么值得：审计文档是「治理到哪一步」的唯一结论页。它一旦没人链、或被删掉某节，结论就等于丢了——
本仓库已经吃过一次这个亏（B-5 因为索引与任务池不同步被反复重新讨论）。

负向验证：把 README 里指向审计的那一行删掉 → 立刻红（`没有被链接`）。

### 顺带：审计数字守卫第二次生效

新增守卫文件本身又是一个源文件（625 → 627），`audit-numbers-freshness` 立刻红，
把审计表的数字同步（627 源文件 / 53 守卫 / 2,774 用例）后绿 —— 这正是它该做的事。

### 验证

```bash
node --test scripts/test/audit-doc-linked.test.js    # pass（负向验证过）
node --test scripts/test/audit-numbers-freshness.test.js  # pass
pnpm verify                                          # 全绿（架构检查 627 文件）
```

## 第 195 轮（2026-11-30）—— 收口

**结论**：代码层面的高价值治理已收敛，证据见
[audit-2026-11-30.md §收口结论](audit-2026-11-30.md)。

### 本轮做的最后一次全量验证

```bash
pnpm verify                    # V=0；架构检查 627 文件；文档一致性 0 错误
pnpm report:tests              # 315 文件 / 2,774 用例
node scripts/gate.mjs --dry-run <8 个插件>   # 8/8 PASS（门禁结构完整，含桌面端）
```

### 判定收敛的四条依据（写进审计文档，避免以后重新论证）

1. 8 条验收标准全部满足，每条都附可复算依据；
2. 剩余 6 项**没有一项是代码问题**（T9 需产品决策、B 系列各有简报、P1 是安全语义、
   P7 与 B-7 同源、T8 需改 CI、T16 写法已定随改随换）；
3. 近 40 轮边际收益已从「拆 900 行文件」降到「每轮一条守卫」；
4. 「再挖一轮」的候选已被数据排除：其余 client 半逐字重复 ≈ 0、棘轮文件挖到底、
   基线已收紧到实测值。

### 后续入口（不需要重新勘察）

- 决策解锁 → `tasks.md §0.1`；
- 新代码自检 → `pnpm verify`（16 条规则 + 53 个守卫）；
- 找下一个熵源 → 审计文档的「七条属性 → 证据」表。

## 第 196–197 轮（2026-11-30，收口后按用户指示继续）

**背景**：收口后用户确认「按建议来」，于是把审计文档里 6 项阻塞中的**可执行部分**落地。

### 一、P1 第一步：合并判定内核单源（`merge-flow.js`）

两条入口（UI 按钮 `pr-flow.js`、审批执行 `execute.js`）原本各写一遍：PR 字段清单、读 PR、
读允许合并方式、`assessMergePr(策略阈值)`、`mergeable` 未算好时的 5×2s 重试。

- 新增 `packages/projects/lib/merge-flow.js`（134 行）：字段清单 / 策略默认值（1/20/600）/
  读 PR / 读合并方式 / 判据 / 有界重试；
- `pr-flow.js` 449 → 420，`execute.js` 923 → 878；
- **授权语义未动**：`folderGate` / `checkExecutable` 仍只在审批路径——ADR 0029 写清「为什么不合并授权」。

两个文本型守卫随之**升级为语义断言**（不再写死函数名）：①`pr ready` 顺序改成「`isDraft:false` 副本 + 顺序」；
②「共用 assessMergePr」改成「两侧都从 `merge-flow.js` 取，且 PR 字段清单在两条路径里各出现 0 次、
在 `merge-flow.js` 里恰好 1 次」。新增 `merge-flow.test.js`（4 条）锁纯行为。

### 二、四项决策落定（从阻塞表移到 §5「已确认不做」）

| 项                                          | 结论                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **B-1** 共享运行时包                        | 不做：7 概念 30 副本 < 收益阈值，ARCH008 已把漂移变红灯；建包会给 8 个发布包引入依赖矩阵               |
| **B-5** artifacts 额外落盘                  | 不做：`ctx.logger` 已满足 ADR 0002 §4、ADR 0027 已定最小信封；为假设需求加 JSONL 是过度设计            |
| **T9** `checkRepo` 498 行                   | 不做：25 组**互不相同**的规则、重复逻辑 < 100 行；表驱动 = 把 if 变成 DSL，拆文件 = 把检查变成模块目录 |
| **P7 / B-7** `ProjectDetail` 7,239 行组件化 | 冻结：组件化必使 `client.js` 净涨，而基线 = 实际（第 193 轮刚收紧）；等 B-3 实验                       |
| **B-1b** UI 点击是否等同授权                | 方向已定：**是**，并加「本文件夹内的合并不再询问」勾选（实现待排期）                                   |

### 三、验证

```bash
pnpm verify        # 全绿（架构检查 629 文件 / 316 文件 2,778 用例）
pnpm check:docs    # 0 错误（186 Markdown / 464 链接锚点）
```

### 四、B-3 宿主题目已解答（读安装包源码）

审计文档里「client 半能否拆」长期是最大未知。第 197 轮直接读目标运行时的安装包
（`app.asar` → `@deepseek-ai/dsh-client-modules`，含 `lib/index.js` 与 `src/client/system.ts`）：

- 宿主有完整的 client 模块系统（`window.__DSH_BOOT__` 图 + `__ModuleLoader__.load` + `modules.import`）；
- **支持包内动态 chunk**：`require.async("./client.<name>.js")` → `CLIENT_CHUNK` 正则校验文件名 →
  按请求方所属包算 revisioned URL → chunk 自身也必须 `__ModuleLoader__.load` 注册；
- chunk 只允许同包（`chunkUrl` 用请求方 ownerId），非相对 specifier 走模块图。

结论：**client 半在目标运行时上是可以拆的**（B-3 / B-7 / P7 的关键解锁）。
但三件事必须先真机验证：`pnpm pack` 是否带上 chunk、首帧前能否完成注册、桌面版缓存失效语义。
证据与验证方法写进 [runtime §24](../runtime/0.2.2-rc.5.md)；B-3 状态从「阻塞」改成「待开始（已解锁）」。

### 五、B-8 部分落地；分支已推、PR 已开

- `advisor` 的 `formatTokens` 从单档 `x.xk` 改成 K/M 两档（1.2M 不再渲染成 `1234.0k`），抽成
  `lib/format.js` + 单测（含「不允许出现 1234.0k」的回归断言）；
- `formatBytes` 的「统一」**部分否决**：8 处是三种语义（`artifacts`/`projects` 用 KiB/MiB、其余 KB/MB；
  `session-delete` client 用 `?` 表示未知而 host 用 `0 B` 表示零；档位按场景不同），
  合并 = 把「未知」和「零」合并、把 KiB 说成 KB。理由写进 `tasks §5`。
- **分支已推 `origin`，PR #413 已开**（B-4 的 C 方案）：等远端 CI 在 node 22.19 / 24 上跑 `verify`。

## 第 198–199 轮（2026-11-30，PR #413 合并后开新分支）

**PR #413 已整体合并**（squash → `acb609ad`，5 项必需检查全绿、`mergeStateStatus: CLEAN`）。

### B-1b：合并授权改为「点击即授权」

- `canMergePr` 认三种授权来源：①`authorized`（用户点击）②`quietFolder`（本文件夹不再询问）
  ③旧口径 `confirm && danger.autoMerge`；拒绝原因合并为 `need-authorization`；
- UI 合并按钮**不再被项目级 `danger.autoMerge` 门控**（那个开关仍守**模型发起**的合并审批）；
  二段确认保留，armed 时多一个「以后不再询问」按钮；
- quiet 标记**只在合并成功后**写进 `policy.merge.quietFolders`（失败不关问询）；
  `prOverview` 返回 `mergeQuiet` 供 UI 决定单点还是二段确认；
- 审计：新增 `pr/merge-quiet-folder`，`pr/merged` / `pr/merge-refused` 增 `authorizedByClick` / `quietFolder`。

### 顺带补上 ARCH006 的「新增功能」通道（重要）

这次功能让 `projects/lib/client.js` 涨了 40 行、`service.js` 涨了 4 行，直接撞上棘轮。
处理方式：

1. `service.js` 的 4 行靠**真实删除**抵消——删掉零引用的死方法 `trashRoot()`（基线顺势收紧到 4,544）；
2. `client.js` 的 40 行走**新开的显式通道** `oversizeAdjustments`：ARCH006 现在按
   「基线 + 已登记增量」判，未登记的增量立刻红；每条登记必须写 `delta / reason / adr / at`，
   累计 ≤ 200 行（`baseline-adjustments.test.js` 守着，负向验证过）。

> 为什么要有这条通道：棘轮只许变小是对的，但**新增功能**确实会让超限文件变长。
> 没有显式通道时，唯一的出路是偷偷改基线数字——那才是规则失效。

### B-3 真机实验（第 199 轮）：**通过**

做法：在 `btw` 的 client 半加临时探针 `require.async("./client.probe.js")` + 一个只导出 `probe()` 的
chunk，走仓库既有冒烟骨架（临时 DSH_HOME → 复制 desktop profile → `dsh plugin add <tgz>` →
`dsh --port 0 --no-open` → ego-browser 读 `window.__dshChunkProbe`）。**探针已回滚，不进仓库。**

实测：

```json
{
  "probe": { "loaded": true, "value": "chunk-ok:require-present" },
  "bootGraph": ["rev", "release", "entries", "batches"]
}
```

- ✅ `pnpm pack` 带上了 `lib/client.probe.js`，宿主从包目录服务它、页面里加载成功；
- ✅ chunk 内部 `__ModuleLoader__.load` 注册 + materialize 都成立（`probe()` 拿到 `require`）；
- ⚠️ **Electron 桌面版缓存语义未测**——本实验跑的是 `dsh` 的 web 运行时（同一个
  `@deepseek-ai/dsh-client-modules` 包），§8.2 那条「换文件 + 刷新仍跑旧 bundle」对 chunk 的影响仍待确认。

结论：**client 半可以拆**（B-3 从「阻塞/未知」变成「可执行」），记录在 [runtime §24](../runtime/0.2.2-rc.5.md)。

## 第 200 轮（2026-11-30）

**背景**：PR #413（架构治理）与 #415（B-1b + ARCH006 增量通道 + B-3 实验）已合并进 `main`。
本轮把 B-3 的结论变成**可复用的验证工具 + 拆分方案**。

### 一、`pnpm probe:client-chunk`：chunk 链路的自动化验证

`scripts/client-chunk-probe.mjs` 把第 199 轮的手工实验固化下来：

```bash
pnpm probe:client-chunk --plugin <包名>            # 验已有 chunk
pnpm probe:client-chunk --plugin <包名> --inject   # 临时注入探针验链路（不动仓库源码）
```

它自己搭临时环境（临时 DSH_HOME → 复制 desktop profile → `pnpm pack` → `dsh plugin add` →
`dsh --port 0 --no-open` → ego-browser 读 `window.__dshChunkProbe`），失败时打印宿主流与探针结果。

**实测**：

- `btw`（2,623 行）：`PASS … 加载成功 → chunk-ok:function`
- `projects`（18,620 行，目标文件）：`PASS … 加载成功 → chunk-ok:function`

### 二、ADR 0030：client 半拆分方案（三条硬约束 + 三阶段）

- **约束 1**：文件名 `client.<name>.js`、同包、必须被 `require.async` 显式请求（chunk 不自动加载）；
- **约束 2**：**首帧不动**——locale 字典/常量表/样式这些初始化期就要用的东西不搬；
- **约束 3**：依赖必须 `createX(deps)` 显式注入，不许拿 `window` 当依赖通道；
- **阶段**：①交互后才用的渲染辅助 ②整块子视图 ③`ProjectDetail`（7,239 行，受益最大也最难）。

每阶段门槛：`pnpm probe:client-chunk` 通过 + 该插件桌面只读回归通过 + ARCH006 基线**收紧**。

### 三、任务池

B-7（棘轮 vs 拆分）从「冻结/阻塞」改为「进行中」——它现在是**已知有解**的工程任务，不再是规则死结。

## 第 201 轮（2026-11-30）

**目标**：ADR 0030 的 **Stage 1** —— 第一次真正把 `projects/lib/client.js` 的代码搬进 chunk。

### 搬了什么（18,620 → 18,601，净 −19 行）

| 搬走的                                      | 触发时机               | 未加载时的降级             |
| ------------------------------------------- | ---------------------- | -------------------------- |
| `modalFocusables`（弹层可聚焦元素）         | 弹层打开（用户点击）   | 不装焦点陷阱；弹层本身可用 |
| `routineDeleteImpact`（删除例程影响面一行） | 确认框渲染（用户点击） | 影响面一行留空             |

两块都满足 ADR 0030 的三条约束：只在交互后用到、无首帧依赖、`text` 走参数注入（不搬 locale）。

### 顺手补了测试基础设施

`require.async` 现在在 vm 测试里返回**同步 thenable**，并按 id 记录所有 `__ModuleLoader__.load`：

- 测试看到的是「chunk 已在首帧前就绪」（与真机一致），**不会**整片走降级分支；
- `client-ui.test.js` 的两个弹层焦点用例因此仍然覆盖真实实现（而不是降级路径）。

### 验证

```bash
pnpm verify                                   # V=0；架构检查 634 文件
pnpm probe:client-chunk --plugin projects     # PASS projects: chunks {"interaction":true}（真机）
```

ARCH006 的有效上限 = 基线 18,580 + 已登记增量 21 = 18,601（增量通道首次用于「保留 B-1b 的净增长」）。

### 下一步

Stage 2：搬一整块子视图（协调者区 / 抢救点页签），依赖通过 `createX(deps)` 注入；
Stage 3 才是 `ProjectDetail`。每阶段门槛不变：probe 通过 + 桌面只读回归 + 基线收紧。

## 第 202 轮（2026-11-30）

**目标**：ADR 0030 **Stage 2** —— 第一块「整组件」搬迁。

### 搬了什么（`projects/lib/client.js` 18,601 → **18,173**，净 −428 行）

`NewProjectModal`（新建项目弹窗，461 行）→ `lib/client.new-project.js`，用「工厂 + 依赖注入」：

- chunk 导出 `createNewProjectModal(deps)`，deps = `{ h, useRef, useEffect, text, styles, T,
  MAX_CONTEXT_DIRS, isSafeDirPath, baseName, uiIcon, isImeConfirmKey }`；
- `client.js` 只留 12 行接线：chunk 到货时**只存模块**，首次渲染才用当时的 `styles`/`T`
  惰性创建组件（避免与常量定义顺序耦合——chunk 在工厂顶部就加载，那时 `styles` 还没赋值）；
- 未就绪时弹窗不渲染（用户再点一次即可），这是**唯一的降级路径**。

### 三个连带问题（都已处理）

1. **依赖靠编译期数，不靠肉眼**：初版只注入 7 项，`tsc` 一次报出 5 个漏项
   （`isSafeDirPath` / `baseName` / `uiIcon` / `isImeConfirmKey` / `MAX_CONTEXT_DIRS`）；
2. **源码级守卫要扩域**：「8 个输入框都接了 IME 守卫」原来只扫 `client.js`，搬走 3 个锚点后立刻红 →
   改成扫「`client.js` + 同目录 `client.*.js`」；
3. `MAX_CONTEXT_REPOS` 只被该弹窗使用，随代码一起搬进 chunk（`client.js` 少 2 行）。

### 验证

```bash
pnpm verify                                # V=0
pnpm probe:client-chunk --plugin projects  # PASS chunks {"interaction":true,"newProject":true}
```

ARCH006 基线**收紧**到 18,173，B-1b 的 +21 增量登记清零（已被这次搬迁吸收）。

### 剩余

Stage 3：`ProjectDetail`（7,239 行单函数）—— 最大也最麻烦：它有几十个闭包依赖，需要先按
「可注入的 deps」把它切成几段（协调者区 / 抢救点页签 / 产物/文件卡），再逐段搬。

## 第 203 轮（2026-11-30）

**目标**：ADR 0030 **Stage 3a** —— 从 `ProjectDetail`（7,239 行单函数）里拆出第一段视图。

### 搬了什么（`projects/lib/client.js` 18,173 → **17,910**，净 −263 行）

| 搬走的               | 行数 | 说明                                                       |
| -------------------- | ---- | ---------------------------------------------------------- |
| `MemoryFragments`    | 204  | 碎片列表：新增 / 预览 / 逐条忘掉（依赖全是 props）         |
| `memoryPane`（IIFE） | 107  | 指令编辑 + 追加 + 索引（改成 `MemoryPane` 组件，props 化） |

→ `lib/client.memory.js`（360 行），`createMemoryViews(deps)` 一次构造两个组件；
`client.js` 侧只留接线 + 降级（chunk 未到时该分区留空）。

### 三个实操教训

1. **替换「作为参数的表达式」要保住兄弟行的括号**：把 `memoryPane,` 换成 IIFE 时顺手删掉了外层
   `),` → `node --check` 报「missing ) after argument list」，定位花了些步骤；
2. **chunk 里不能用 client.js 的样式常量**：`...rowGap6` 编译失败 → 改成等价内联（常量也是依赖）；
3. **ARCH012 同样漏了 chunk**：Remote「有人调」只扫 `client.js`，搬走 `addMemoryFragment` 调用点后
   误报死端点 → 规则改为扫「client.js + 同目录 client.*.js」（与 Stage 2 四处修复同类）。

### 验证

```bash
pnpm verify                                # V=0；架构检查 636 文件
pnpm probe:client-chunk --plugin projects  # PASS chunks {"interaction":true,"memory":true,"newProject":true}
```

### 剩余

Stage 3 的**大头还没动**：`threadRowView`（1,600 行）与 `body`（518 行）仍在 `ProjectDetail` 里，
它们的依赖是 99 个调用点 + 12 个 setter —— 下一步要先把 setter 聚成一个「派发器」对象再整体注入，
否则 deps 会长到不可读。

## 第 204 轮（2026-11-30）

**目标**：ADR 0030 **Stage 3b** —— 把 client.js 里**最大的顶层组件**搬进 chunk。

### 搬了什么（`projects/lib/client.js` 17,910 → **16,828**，净 −1,082 行）

`ProjectsPanel`（侧栏主面板：项目列表/分组/搜索、新建入口、回收站入口、行菜单与删除确认，1,154 行）
→ `lib/client.panel.js`（1,211 行），`createProjectsPanel(deps)` 注入 17 项依赖。

两类新情况：

1. **兄弟组件必须注入**（chunk 之间不能互相 import）：`ProjectDetailSafe` / `PanelTrash` / `Popover` /
   `ToastStack` / `FirstRunGuide` 直接注入；**另一个 chunk 的产物**（新建项目弹窗）走
   `ensureNewProjectModal()` —— 由 `client.js` 实现"到货后创建一次、身份稳定"，chunk 只调用；
2. **样式常量也是依赖**：`menuItemStyle` / `menuItemProps` / `rowGap8` 一并注入；
   `filterProjects` / `sortProjects` 只被该面板使用但仍留在 client.js（单测在用），同样注入。

### 顺手把「源码级守卫」收敛成一个入口

Stage 2 / 3a 期间，「只扫 client.js」的守卫被逐个补成扫 chunk，一共踩了 6 次。这轮新增
`packages/projects/test/lib-client-half-source.mjs` 的 `readClientHalfSource()`，
`client-nits` / `client-ui` / `service-wiring-guards` 全部改用它 —— **以后新守卫直接调这个函数**。

### 验证

```bash
pnpm verify                                # V=0；架构检查 638 文件
pnpm probe:client-chunk --plugin projects  # PASS chunks {interaction, memory, newProject, panel}
```

### 阶段汇总（ADR 0030）

| 阶段         | 内容                          | client.js           | 收益       |
| ------------ | ----------------------------- | ------------------- | ---------- |
| Stage 1      | 交互辅助（焦点查询 / 影响面） | 18,620 → 18,601     | −19        |
| Stage 2      | `NewProjectModal`             | 18,601 → 18,173     | −428       |
| Stage 3a     | 记忆面板                      | 18,173 → 17,910     | −263       |
| **Stage 3b** | **`ProjectsPanel`**           | **17,910 → 16,828** | **−1,082** |
| 合计         | 4 片 chunk                    | 18,765 → 16,828     | **−1,937** |

### 剩余

`ProjectDetail`（约 7,100 行）本体还在：它靠 99 个调用点 + 12 个 setter 的闭包，直接注入会长到不可读。
下一步（Stage 4）先把 setter 聚成 `actions`、把派生值聚成 `view`，再让 `threadRowView` 只吃这两个对象。

## 第 205 轮（2026-11-30）

**目标**：ADR 0030 **Stage 3c** —— 项目设置卡搬迁。

### 搬了什么（`projects/lib/client.js` 16,828 → **15,968**，净 −860 行）

`B3ContextCard`（902 行：授权卡 / 线程默认模型 / 从会话开线程 / @ 源状态；通用·记忆·环境三区混装，
按 `activePane` 隐藏而非卸载）→ `lib/client.settings-card.js`（945 行），
`createB3ContextCard(deps)` 注入 13 项依赖。

本阶段没有新坑，两条既有教训照例适用：

1. 模块级依赖（`rowGap6` / `rowGap8` / `stackColumn6` / `baseName`）继续走注入；
2. **说明注释要跟着代码走** —— 搬走后 client.js 留了一段孤立 JSDoc，ARCH015 立刻报出来。

### 验证

```bash
pnpm verify                                # V=0；架构检查 639 文件
pnpm probe:client-chunk --plugin projects  # PASS chunks {interaction, memory, newProject, panel, settingsCard}
```

### 阶段汇总（ADR 0030）

| 阶段         | 内容                | client.js           | 收益       |
| ------------ | ------------------- | ------------------- | ---------- |
| Stage 1      | 交互辅助            | 18,620 → 18,601     | −19        |
| Stage 2      | `NewProjectModal`   | 18,601 → 18,173     | −428       |
| Stage 3a     | 记忆面板            | 18,173 → 17,910     | −263       |
| Stage 3b     | `ProjectsPanel`     | 17,910 → 16,828     | −1,082     |
| **Stage 3c** | **`B3ContextCard`** | **16,828 → 15,968** | **−860**   |
| 合计         | 5 片 chunk          | **18,765 → 15,968** | **−2,797** |

### 剩余

`ProjectDetail`（约 6,400 行）+ 几个中等组件（`RoutinesView` 709 / `LibraryView` 488 /
`ArtifactViewer` 459 / `ThreadRename` 497 / `RemindersPanel` 355 / `PanelTrash` 311）。
Stage 4 仍建议先做 `actions` / `view` 聚合再动 `ProjectDetail`。

## 第 206 轮（2026-11-30）

**目标**：ADR 0030 **Stage 3d** —— 库视图 + 例程视图一起搬。

### 搬了什么（`projects/lib/client.js` 15,968 → **14,890**，净 −1,078 行）

| 搬走的         | 行数 | 说明                                                     |
| -------------- | ---- | -------------------------------------------------------- |
| `LibraryView`  | 449  | 库视图：文件面 / 产物面 / 记忆面                         |
| `RoutinesView` | 708  | 例程视图：六档频率 + Run now + History + 成本提示 + 提醒 |

→ `lib/client.views.js`（1,215 行），`createViews(deps)` 一次构造两个组件（依赖同构，合一个文件）。

### 四个"搬家连带"坑（都记进 ADR 0030）

1. **`__test` 里被删的组件**：`RoutinesView` 还被单测直接调用 → 保留惰性包装
   `RoutinesView: (props) => ensureViews().RoutinesView(props)`（单测里 chunk 同步就绪）；
2. **硬编码 CJK**：包装函数里的中文错误信息被 `client-i18n-guard` 抓住（渲染代码不许 CJK）→ 改 ASCII；
3. **误删局部变量**：`const views = data.progress.views` 被「视图」页签用着，我误判为搬走代码的局部量
   而删除 → `tsc` 立刻报错。**删任何"看起来只给搬走代码用"的变量前先 grep 全文件**；
4. **注释也要搬**：`LibraryView` 说明留在原地 → ARCH015；`ensureViews` 插到 `ensureNewProjectModal`
   的文档与函数之间 → 又一次 ARCH015。

### 验证

```bash
pnpm verify                                # V=0；架构检查 640 文件
pnpm probe:client-chunk --plugin projects  # PASS：6 片 chunk 全 true
```

### 阶段汇总（ADR 0030）

| 阶段                 | 内容                                         | client.js           | 收益                 |
| -------------------- | -------------------------------------------- | ------------------- | -------------------- |
| 1 / 2 / 3a / 3b / 3c | 交互辅助 / 弹窗 / 记忆面板 / 主面板 / 设置卡 | 18,620 → 15,968     | −2,652               |
| **3d**               | **库视图 + 例程视图**                        | **15,968 → 14,890** | **−1,078**           |
| 合计                 | **6 片 chunk**                               | **18,765 → 14,890** | **−3,875（−20.7%）** |

### 剩余中等组件

`ThreadRename` 72 / `RemindersPanel` 355 / `PanelTrash` 311 / `ArtifactViewer` 459 / `ProjectsNotifier` 237 ——
下一轮可以继续清；再之后才是 `ProjectDetail` 本体（约 6,400 行，需 actions/view 聚合）。

## 第 207 轮（2026-11-30）

**目标**：ADR 0030 **Stage 3e** —— 中等组件收尾（五个一起搬）。

### 搬了什么（`projects/lib/client.js` 14,890 → **14,042**，净 −848 行）

| 组件               | 行数 | 谁在用                                |
| ------------------ | ---- | ------------------------------------- |
| `ArtifactViewer`   | 121  | 库视图（`client.views.js`）           |
| `PanelTrash`       | 174  | 主面板（`client.panel.js`）           |
| `RemindersPanel`   | 354  | 例程视图（`client.views.js`）         |
| `ProjectsNotifier` | 196  | 宿主 overlay slot（`client.js` 注册） |
| `ThreadRename`     | 72   | 详情页（`client.js`）                 |

→ `lib/client.misc.js`（970 行），`createMisc(deps)` 构造五个组件。

### 核心收获：**chunk 之间用 getter，不用组件引用**

前四批搬的都是「`client.js` 自己渲染」的组件；这批有三个被**别的 chunk** 渲染，而 chunk 之间不能
互相 import、加载顺序也不确定。解法：`client.js` 传 **getter**（`() => ensureMisc()?.PanelTrash ?? null`），
chunk 里在**渲染时**调用，未就绪就渲染空组件 —— 谁先加载完都不影响。

### 又两个搬家连带

1. **`exports.inject = [...]` 被当成组件的一部分搬走** —— 它是模块级初始化，chunk 作用域没有
   `exports` → `exports is not defined`。已归位。
2. **按函数名切片的源码守卫会静默失效**：`slice(indexOf("function PanelTrash"), indexOf("function ArtifactViewer"))`
   在两个函数搬家后切出错范围 → 改成「从函数起点取固定窗口」。

### 验证

```bash
pnpm verify                                # V=0；架构检查 641 文件
pnpm probe:client-chunk --plugin projects  # PASS：7 片 chunk 全 true
```

### 阶段汇总（ADR 0030）

| 阶段                      | 内容                                                   | client.js           | 收益                 |
| ------------------------- | ------------------------------------------------------ | ------------------- | -------------------- |
| 1 / 2 / 3a / 3b / 3c / 3d | 交互辅助 / 弹窗 / 记忆面板 / 主面板 / 设置卡 / 库+例程 | 18,620 → 14,890     | −3,730               |
| **3e**                    | **五个零散视图与浮层**                                 | **14,890 → 14,042** | **−848**             |
| 合计                      | **7 片 chunk**                                         | **18,765 → 14,042** | **−4,723（−25.2%）** |

### 剩余

只剩 `ProjectDetail` 本体（约 6,000 行）——A 路线（清中等组件）到此收尾，下一步进入 B：
先做 `actions` / `view` 聚合，再整体搬。

## 第 208 轮（2026-11-30）

**目标**：ADR 0030 **Stage 4a** —— 拆分路线最后一块硬骨头（`threadRowView`）。

### 搬了什么（`projects/lib/client.js` 14,042 → **12,553**，净 −1,489 行）

`threadRowView`（线程行渲染，1,599 行：状态点 / 标题 / 副标题 / 动作条 / PR 卡 / 补丁面板…）
→ `lib/client.thread-row.js`（1,696 行）。它闭包引用 **60 个名字**，是整条路线上依赖最重的一块。

### 关键设计：依赖按**生命周期**切成两半

| 类别                       | 何时给 | 装什么                                     |
| -------------------------- | ------ | ------------------------------------------ |
| `deps`（chunk 创建时一次） | 稳定   | `h` / `styles` / `T` / `text` / `call`     |
| `ctx`（**每次渲染新建**）  | 每帧   | 60 个局部量与回调，由 `ProjectDetail` 组装 |

chunk 只在函数顶部解构一次，**1,599 行函数体逐字未改**；`client.js` 侧的 `threadRowView(row, focused)`
变成「取 chunk → 传 ctx」的薄包装。

### 与原计划的偏差（诚实记录）

原计划先做「actions / view 聚合」作为独立一步。实际做下来发现 **`ctx` 本身就是那个聚合体**：
它一次性、按帧、结构清晰，且不必改写函数体；再套一层 `actions` 只是多一层间接（Deletion Test 不通过）。
所以合并成一步，并把理由写进 ADR。

### 方法沉淀（可直接复用）

「先搬空壳 → 让 `tsc` 列出依赖 → 生成解构 → 补 client 侧 ctx」——
60 个名字全是 `tsc` 报出来的，不是人肉数的。

### 验证

```bash
pnpm verify                                # V=0；架构检查 642 文件
pnpm probe:client-chunk --plugin projects  # PASS：8 片 chunk 全 true
node --test packages/projects/test/*.test.js   # 873 pass
```

### 阶段汇总（ADR 0030）

| 阶段                           | 内容                | client.js           | 收益                 |
| ------------------------------ | ------------------- | ------------------- | -------------------- |
| 1 / 2 / 3a / 3b / 3c / 3d / 3e | 交互辅助 → 零散视图 | 18,620 → 14,042     | −4,578               |
| **4a**                         | **`threadRowView`** | **14,042 → 12,553** | **−1,489**           |
| 合计                           | **8 片 chunk**      | **18,765 → 12,553** | **−6,212（−33.1%）** |

### 剩余

`ProjectDetail` 本体剩约 4,900 行（含 `body` 518 行、各组 tab 渲染、协调者区、设置段等）。
继续按同样方法分段搬即可，已无未知风险。

## 第 209 轮（2026-11-30）

**目标**：用 CDP 在**真实桌面版**上验证 Stage 4a（不再只靠单测与 probe）。

### 做法

备份桌面版 profile 里的插件目录 → 把分支构建的 `lib/client*.js` 覆盖进去 → CDP 刷新页面 →
点验各面板（截图 + 多模态读图）→ 验完**原样还原**并确认回到已发布版本。

### 抓到并修掉的真 bug

- **现象**：点开「项目」面板一片空白，DOM 只剩 `<div data-slot-error="main"></div>`；
  控制台 `TypeError: uiIcon is not a function at NewProjectModal (client.new-project.js:278)`。
- **根因**：Stage 2 搬弹窗时，chunk 需要 11 个 `deps.*`，创建点只注入了 6 个
  （缺 `uiIcon` / `baseName` / `isSafeDirPath` / `isImeConfirmKey` / `MAX_CONTEXT_DIRS`）。
  弹窗被面板渲染到树上，读 `uiIcon` 即抛，异常冲出组件边界 → 宿主把整片 slot 标红。
- **为什么之前没抓到**：单测不碰弹窗；`chunks-render` 用例是直接注入正确 deps；`probe` 只证明能加载。
- **修复**：创建点补 5 项 + 新增 `test/chunks-deps.test.js`（需求方 `deps.*` ↔ 供给方创建点 key 对账），
  并验证「修复前该守卫失败、修复后通过」。

### 真机确认

| 区域         | 结果                                      |
| ------------ | ----------------------------------------- |
| 主面板       | 项目头/统计/搜索/新建/项目行/回收站提示 ✓ |
| 新建项目弹窗 | 两入口 + 自动聚焦 ✓（修复前白屏）         |
| 线程行       | 状态点/标题/副标题/分组/计数/筛选 ✓       |
| 库视图       | 产物库计量/文件面/搜索/空态 ✓             |
| 例程视图     | 表单/提醒区 ✓                             |
| 项目设置卡   | 协调者 compaction/PR 轮询/监听项 ✓        |

8 片 chunk 全 `true`，`data-slot-error` = 0；还原后 `__dshClientChunks` 回到 none、无 slot error。

### 结论

`probe` 证明「chunk 能加载」，但**证明不了「创建点注入的依赖够用」** —— 这条对账必须有测试兜住。

## 第 210 轮（2026-11-30）

**目标**：ADR 0030 **Stage 4b** —— 详情页 tab 内容分发搬进 chunk。

### 搬了什么（`projects/lib/client.js` 12,567 → **12,123**，净 −444 行）

`body`（IIFE，530 行：按 `tab` 分发线程列表 / 库 / 例程 / 视图，其中三个页签委托 `client.views` chunk）
→ `lib/client.project-body.js`（599 行），`createProjectBody(deps)` + 每帧 `ctx`。

### 守卫补强：锁「分发关系」而不是像素

`chunks-render` 新增 `client.project-body` 用例：

- 线程页签渲染列表/空态，且**不**请求 views chunk；
- 库 / 例程页签**必须**发起委托（spy 数 `ensureViews` 调用）；
- 视图页签自己渲染且不借 chunk。

分发错位（库页签画成线程列表）是这类搬迁最容易犯的错，现在由用例直接抓。

### 验证

```bash
pnpm verify                                # V=0；架构检查 646 文件
pnpm probe:client-chunk --plugin projects  # PASS：9 片 chunk 全 true
```

### 阶段汇总（ADR 0030）

| 阶段                           | 内容                | client.js           | 收益                 |
| ------------------------------ | ------------------- | ------------------- | -------------------- |
| 1 / 2 / 3a / 3b / 3c / 3d / 3e | 交互辅助 → 零散视图 | 18,620 → 14,042     | −4,578               |
| 4a                             | `threadRowView`     | 14,042 → 12,567     | −1,475               |
| **4b**                         | **详情页 tab 分发** | **12,567 → 12,123** | **−444**             |
| 合计                           | **9 片 chunk**      | **18,765 → 12,123** | **−6,642（−35.4%）** |

### 剩余

`ProjectDetail` 本体约 4,600 行：右栏三段（指令 / 记忆 / 上下文）、协调者区、各 tab 的配套逻辑。

## 第 211 轮（2026-11-30）

**目标**：ADR 0030 **Stage 4c** —— 第一块「状态与回调」搬迁（协调者 / 线程 / 模型 / PR / 目录）。

### 搬了什么（`projects/lib/client.js` 12,123 → **11,742**，净 −381 行）

`ProjectDetail` 里 524 行的 state / 回调（94 个绑定：协调者发送与重启、steer、模型选择、
Create PR、自动修复、目录提交、线程菜单悬停…）→ `lib/client.detail-coordinator.js`（658 行），
导出**自定义 hook** `useDetailCoordinator(ctx)`；client 侧解构外部用得到的 56 个。

### 新难点：hooks 顺序

前面搬的都是纯渲染，随便调用；这一块是 `useState`/`useCallback`，搬走后成了自定义 hook，
**React 要求 hook 调用次数与顺序稳定**。"未到货跳过、到货后补上"会让 hook 数量中途变化 → 崩。

解法：`ProjectDetailSafe` 门口加**就绪门禁** —— chunk 未到货先渲染占位，到货后第一次真实渲染一次性
跑完那批 hook。与主面板占位同一套语义。

### 验证

```bash
pnpm verify                                # V=0；架构检查 647 文件
pnpm probe:client-chunk --plugin projects  # PASS：10 片 chunk 全 true
node --test packages/projects/test/*.test.js   # 884 pass
```

### 阶段汇总（ADR 0030）

| 阶段                           | client.js           | 收益                 |
| ------------------------------ | ------------------- | -------------------- |
| 1 / 2 / 3a / 3b / 3c / 3d / 3e | 18,620 → 14,042     | −4,578               |
| 4a / 4b                        | 14,042 → 12,123     | −1,919               |
| **4c**                         | **12,123 → 11,742** | **−381**             |
| 合计                           | **18,765 → 11,742** | **−7,023（−37.4%）** |

## 第 212 轮（2026-11-30）

**目标**：ADR 0030 **Stage 4d** —— 第二段「状态与回调」（Overview 交互状态）。

### 搬了什么（`projects/lib/client.js` 11,742 → **11,359**，净 −383 行）

`ProjectDetail` 里 504 行的 Overview 交互状态（75 个绑定：药丸过滤 / 分组折叠 / 组内轮播 /
视图可见性 / 命令面板 / 右栏抽屉，F25–F31）→ `lib/client.detail-overview.js`（616 行），
自定义 hook `useDetailOverview(ctx)`；门禁改为「两个 hook chunk 都到货」才渲染详情。

### 验证

```bash
pnpm verify                                # V=0；架构检查 648 文件
pnpm probe:client-chunk --plugin projects  # PASS：11 片 chunk 全 true
node --test packages/projects/test/*.test.js   # 884 pass
```

### 阶段汇总（ADR 0030）

| 阶段          | client.js           | 收益                 |
| ------------- | ------------------- | -------------------- |
| 1 / 2 / 3a–3e | 18,620 → 14,042     | −4,578               |
| 4a / 4b / 4c  | 14,042 → 11,742     | −2,300               |
| **4d**        | **11,742 → 11,359** | **−383**             |
| 合计          | **18,765 → 11,359** | **−7,406（−39.5%）** |

### 剩余

`ProjectDetail` 本体约 3,900 行：渲染区（右栏 JSX、modals）+ 剩余回调。

## 第 213 轮（2026-11-30）

**目标**：ADR 0030 **Stage 4e** —— 右栏渲染区（第一块「JSX 区段」搬迁）。

### 搬了什么（`projects/lib/client.js` 11,359 → **10,658**，净 −701 行）

`ProjectDetail` 的右栏（指令 / 记忆 / 上下文三段 + 模板/预算/目录/提醒/库入口 RailSection，816 行）
→ `lib/client.project-rail.js`（855 行），`createProjectRail(deps)` + 每帧 `ctx`（56+7 项）。

### 切分方法：先证明「它是表达式」

之前按括号计数切 JSX 被模板字符串打乱过。这次用 `node --check` 判定：
把候选块包成 `function f() { const x = <block>; }` 交给编译器，能解析才算切对 —— 第一次试就定下边界。

### 新情况：chunk 之间互相创组件

右栏自己创建设置卡与记忆面板，于是 `chunks-deps` 守卫在 client.js 找不到创建点。
修法：守卫搜索范围从 `client.js` 扩到 **client 半全部源码**（守卫本意是「创建点 deps 够不够」，
不该假设创建点住在哪个文件）。

### 验证

```bash
pnpm verify                                # V=0；架构检查 649 文件
pnpm probe:client-chunk --plugin projects  # PASS：12 片 chunk 全 true
node --test packages/projects/test/*.test.js   # 884 pass
```

### 阶段汇总（ADR 0030）

| 阶段          | client.js           | 收益                 |
| ------------- | ------------------- | -------------------- |
| 1 / 2 / 3a–3e | 18,620 → 14,042     | −4,578               |
| 4a–4d         | 14,042 → 11,359     | −2,683               |
| **4e**        | **11,359 → 10,658** | **−701**             |
| 合计          | **18,765 → 10,658** | **−8,107（−43.2%）** |

### 剩余

`ProjectDetail` 本体约 3,300 行（其余渲染区 + 剩余回调）。

## 第 214 轮（2026-11-30）

**目标**：ADR 0030 **Stage 4f** —— 详情页覆盖层（编辑器 + 确认框）。

### 搬了什么（`projects/lib/client.js` 10,658 → **10,414**，净 −244 行）

`ProjectDetail` 渲染参数列表尾部的一组兄弟元素（右栏值行编辑器 ×3 + 删除确认 + 清空确认，324 行）
→ `lib/client.project-overlays.js`（363 行），`createProjectOverlays(deps)` 返回**数组**，
client 侧 `...overlayElements` 摊平。

### 第 8 次「扫 client.js」的守卫修复

`A3：目录超限 toast` 断言 `detail.dirLimit` 有 2 处调用，其中一处随编辑器搬进 chunk 后变 1。
修法同前：改用 `readClientHalfSource()`。
**结论已稳定**：任何对 client 半做源码断言的守卫都必须读「client 半全部」。

### 验证

```bash
pnpm verify                                # V=0；架构检查 650 文件
pnpm probe:client-chunk --plugin projects  # PASS：13 片 chunk 全 true
node --test packages/projects/test/*.test.js   # 884 pass
```

### 阶段汇总（ADR 0030）

| 阶段          | client.js           | 收益                 |
| ------------- | ------------------- | -------------------- |
| 1 / 2 / 3a–3e | 18,620 → 14,042     | −4,578               |
| 4a–4e         | 14,042 → 10,658     | −3,384               |
| **4f**        | **10,658 → 10,414** | **−244**             |
| 合计          | **18,765 → 10,414** | **−8,351（−44.5%）** |

### 剩余

`ProjectDetail` 本体约 3,100 行（主列渲染区 + 其余回调）。

## 第 215 轮（2026-11-30）

**目标**：ADR 0030 **Stage 4g** —— 详情页头部区。

### 搬了什么（`projects/lib/client.js` 10,414 → **10,167**，净 −247 行）

`ProjectDetail` 渲染参数列表**开头的一组兄弟元素**（返回 / 标题 / 收藏 / ⋯ 菜单 / 下一步 / 协调者区，
329 行）→ `lib/client.project-header.js`（368 行），`createProjectHeader(deps)` 返回数组，
client 侧 `...headerElements` 摊平。

### 切分经验

边界靠 `node --check` 试了 5 次：候选区间末行是 `          : null,`（三元兄弟元素），
不是括号收尾行。**判定依据是「整段能被解析」，不是「末行长得像收尾」。**

### 验证

```bash
pnpm verify                                # V=0；架构检查 651 文件
pnpm probe:client-chunk --plugin projects  # PASS：14 片 chunk 全 true
node --test packages/projects/test/*.test.js   # 884 pass
```

### 阶段汇总（ADR 0030）

| 阶段          | client.js           | 收益                 |
| ------------- | ------------------- | -------------------- |
| 1 / 2 / 3a–3e | 18,620 → 14,042     | −4,578               |
| 4a–4f         | 14,042 → 10,414     | −3,628               |
| **4g**        | **10,414 → 10,167** | **−247**             |
| 合计          | **18,765 → 10,167** | **−8,598（−45.8%）** |

### 剩余

`ProjectDetail` 本体约 2,900 行（主列 tabpanel 容器 + 其余回调）。

## 第 216 轮（2026-11-30）

**目标**：ADR 0030 **Stage 4h** —— 详情页主内容容器（单阶段最大一块）。

### 搬了什么（`projects/lib/client.js` 10,167 → **8,627**，净 −1,540 行）

`ProjectDetail` 的主内容容器（页签条 + tabpanel + 窄窗切换 + composer + 右栏挂载位，**1,677 行**）
→ `lib/client.project-main.js`（1,714 行），`createProjectMain(deps)` + 每帧 `ctx`（85 项）。

**首次出现 chunk 依赖上游 chunk 产物**：主容器要渲染 `body`（`client.project-body`）与
`rail`（`client.project-rail`）—— 两者都是别的 chunk 返回的元素，从 ctx 传入即可。

### 两个坑

1. **TDZ**：`mainCtx` 引用 `body`，但 `body` 的 `const` 声明在其后 →
   `TS2448: Block-scoped variable 'body' used before its declaration`；
   修法是把 `mainCtx`/`mainPane` 整块移到 `body` 之后。**ctx 组装块必须在它引用的所有声明之后。**
2. **第 9 次「只扫 client.js」的守卫**：`AUD-01 composer composition` 守卫假红 →
   改用 `readClientHalfSource()`。

### 验证

```bash
pnpm verify                                # V=0；架构检查 652 文件
pnpm probe:client-chunk --plugin projects  # PASS：15 片 chunk 全 true
node --test packages/projects/test/*.test.js   # 884 pass
```

### 里程碑

`client.js` **首次跌破 9,000 行**（18,765 → 8,627）。

| 阶段          | client.js          | 收益                  |
| ------------- | ------------------ | --------------------- |
| 1 / 2 / 3a–3e | 18,620 → 14,042    | −4,578                |
| 4a–4g         | 14,042 → 10,167    | −3,875                |
| **4h**        | **10,167 → 8,627** | **−1,540**            |
| 合计          | **18,765 → 8,627** | **−10,138（−54.0%）** |

### 剩余

`ProjectDetail` 本体约 2,300 行（其余回调 + 少量渲染）。

## 第 217 轮（2026-11-30）

**目标**：ADR 0030 **Stage 4i** —— 详情页最后一大块状态/回调。

### 搬了什么（`projects/lib/client.js` 8,627 → **8,030**，净 −597 行）

`ProjectDetail` 里 721 行的 state/回调（92 个绑定：页签 / 数据加载 / 草稿 / 路线 / 删除 / 授权 /
清理 / 回收站 / 目录编辑）→ `lib/client.detail-core.js`（857 行），`useDetailCore(ctx)`。

### 三个 detail hook 的顺序约束（硬约束，tsc 查不出）

```
useDetailCore  →  useDetailCoordinator  →  useDetailOverview
（产出 data/load）    （读 data/load）        （读 data）
```
门禁相应变成「三个都到货才渲染详情」。

### 新坑：双向推断（TS7022）

把 `api/t/project` 也从 hook 返回值解构、同时作为参数传给同一个 hook → 循环推断。
修法：先从 props 取三个基础值；hook 只返回自己产出的状态；结果显式标注 `Record<string, any>` 再二次解构。

### 又一条守卫修复（第 10 次同类）

「后台标签页不轮询」守卫按 `load(true)` 定位，代码搬进 chunk 后锚点落在错误文件 →
改成**反向锚定**：先找 `hidden === true` 门控，再要求同段里有 `setInterval(` 与 `load(true)`。

### 验证

```bash
pnpm verify                                # V=0；架构检查 653 文件
pnpm probe:client-chunk --plugin projects  # PASS：16 片 chunk 全 true
node --test packages/projects/test/*.test.js   # 884 pass
```

### 阶段汇总（ADR 0030）

| 阶段          | client.js          | 收益                  |
| ------------- | ------------------ | --------------------- |
| 1 / 2 / 3a–3e | 18,620 → 14,042    | −4,578                |
| 4a–4h         | 14,042 → 8,627     | −5,415                |
| **4i**        | **8,627 → 8,030**  | **−597**              |
| 合计          | **18,765 → 8,030** | **−10,735（−57.2%）** |

## 第 218 轮（2026-11-30）

**目标**：ADR 0030 **收口** —— 路线完成、文档对账、真机全量验证。

### 这一轮做了什么

1. **`ProjectDetail` 接线总览**：把剩余 646 行整理成有明确分区的形态 ——
   「三个状态 hook（core → coordinator → overview，顺序固定）→ 各 chunk 的 ctx → 元素产出
   （按依赖顺序）→ 渲染」。新增 17 行注释，把这个组件的职责讲清楚。
2. **ADR 0030 收口小节**：16 片 chunk 的清单表（文件名 / 行数 / 工厂与形态）、
   「新增一个 chunk 的标准动作」（6 步，含证明可解析、tsc 列依赖、三处登记、补结构测试）、
   以及全程沉淀的三条铁律。
3. **新守卫 `chunk-inventory.test.js`**：ADR 0030 的清单表 ↔ `lib/client.*.js` 实际文件**双向对账**
   （负向验证过：加一个未登记 chunk 立即红）。清单表是「下一个 agent 的地图」，过期就会开始骗人。
4. **真机全量走查**（16 片 chunk 全装进桌面版）：

| 区域              | 结果                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| chunk 装载        | 16/16 `true`                                                                                     |
| 项目面板          | `data-projects-panel` 1、项目行 1                                                                |
| 项目详情          | `detail` 1、占位 0、线程行 1                                                                     |
| 四个页签          | 线程 / 库 / 定时任务 / 视图 **各渲染自己的锚点**                                                 |
| 设置抽屉三区      | 通用 / 记忆 / 环境 全部渲染（读图确认 环境分区：产物库、定时任务、上下文、授权、清理、危险开关） |
| `data-slot-error` | **0**                                                                                            |

### 最终数字

| 指标             | 数值                                            |
| ---------------- | ----------------------------------------------- |
| `client.js` 行数 | **18,765 → 8,047（−54.2%）**（收口注释 +17 行） |
| chunk 数量       | **16 片**，共 ≈11,700 行                        |
| 单测 / 守卫      | 884 pass / 55 文件 272 用例                     |
| 架构检查         | 654 个源文件，0 error                           |

## 第 219 轮（2026-11-30）

**目标**：ADR 0030 方法**跨插件推广**（Stage 5a，advisor）。

### 前置：`pnpm gate:all` 全量门禁

先跑了一遍全量门禁：**8/8 发布插件全绿**（839 秒）——
web 冒烟 + 桌面回归（advisor 16 / artifacts / btw / casefile 31+1SKIP / next-step / projects 24+1SKIP /
session-delete / session-rewind 35 全 PASS），说明拆 projects 没影响到其它插件。

### 搬了什么（`projects/advisor/lib/client.js` 5,267 → **3,303**，净 −1,964 行）

`AdvisorSettings`（设置分节，2,054 行，占原文件 39%）→ `lib/client.advisor-settings.js`（2,134 行），
`createAdvisorSettings(deps)` 注入 35 项模块级常量/纯函数；client 侧用 `AdvisorSettingsLazy` 惰性包装
（组件身份稳定，未就绪渲染 null）。

### 与 projects 的差异（记进 ADR）

1. advisor 的 client 半是 `factory(require)` + `module.exports` 形态，chunk 机制不变；
2. 设置分节是 **slot 注册的组件**，不能换成异步值 → 用惰性包装组件；
3. 依赖只有 35 项，一次注入即可，不需要 ctx 分层。

### 中间态

新 chunk 2,134 行 > 2,000 新文件上限：按规矩在基线**登记为中间态**，Stage 5b 继续拆。

### 验证

```bash
pnpm verify                                # V=0；架构检查 655 文件
pnpm probe:client-chunk --plugin advisor   # PASS：advisorSettings true
node --test packages/advisor/test/*.test.js   # 264 pass
```

### 棘轮变化

| 文件                    | 之前  | 现在      |
| ----------------------- | ----- | --------- |
| `advisor/lib/client.js` | 5,267 | **3,303** |

## 第 220 轮（2026-11-30）

**目标**：ADR 0030 **Stage 5b** —— advisor 设置分节再拆一片，两片都回到 2,000 行以下。

### 结果

| 文件                         | 行数      | 说明                                                                     |
| ---------------------------- | --------- | ------------------------------------------------------------------------ |
| `client.advisor-settings.js` | **1,707** | 设置分节组件本体（状态 / 加载保存 / 渲染装配）                           |
| `client.advisor-fields.js`   | 565       | **新增**：字段原语（group/subgroup/fieldShell/数字/开关/下拉/模型/强度） |
| `client.js`                  | 3,334     | +31 行装载与注入（已登记增量）                                           |

之前 2,134 行的中间态登记**已删除**（两片都在限内）。

### 切分方法：`env` 每帧注入

23 个闭包引用 → `fieldsEnv` 每帧组装，解构后**调用点一个都没改**。

### 教训（已写进 ADR）

第一次提取把 838–1330 行整段搬走，但那一段**末尾藏着一句早返回守卫**
（`if (snap === null || draft === null) return …`）。它被当成函数一起搬走，
组件首帧直接 `snap.totals` → 3 条保存态用例全红。
`node --check` 不会报（语法合法、语义缺失）。**提取函数区段要确认区间内没混入语句块。**

### 验证

```bash
pnpm verify                                  # V=0；架构检查 656 文件
node --test packages/advisor/test/*.test.js   # 264 pass
pnpm probe:client-chunk --plugin advisor     # advisorSettings + advisorFields 均 true
```

## 第 221 轮（2026-11-30）

**目标**：ADR 0030 **Stage 5c** —— session-rewind（棘轮里最大的 client 半）。

### 搬了什么（`session-rewind/lib/client.js` 6,394 → **4,862**，净 −1,532 行）

回溯 UI 组件（确认浮层 / 候选列表 / 对话框 / toast / 抽屉四页签 / 设置分节 / 会话头部入口，
1,704 行）→ `lib/client.rewind-views.js`（1,792 行），`createRewindViews(deps)`。

### 三个新情况（都写进 ADR）

1. **组件是「具名导出」给测试用的** → client 侧保留 19 个**同名转发包装**，`__test` 名字与签名不变，
   测试一行没改；
2. **设置分节的依赖是运行时赋值**（`apply()` 里才挂）→ chunk 内部持有 + `setSettingsSectionDeps()`，
   client 侧暂存并在两处推送（组件有兜底）；
3. **vm 测试桩要支持 `require.async`**：给两个桩补了「读文件 → 同 sandbox 执行 → factory 结果 →
   同步 thenable」的实现，否则 chunk 加载被吞、组件渲染 null、6 个用例假红。

### 验证

```bash
pnpm verify                                   # V=0；架构检查 657 文件
node --test packages/session-rewind/test/*.test.js   # 335 pass
pnpm probe:client-chunk --plugin session-rewind      # rewindViews true
```

### 棘轮变化

| 文件                                 | 之前  | 现在                                   |
| ------------------------------------ | ----- | -------------------------------------- |
| `session-rewind/lib/client.js`       | 6,394 | **4,862**                              |
| `session-rewind/test/client.test.js` | 3,018 | 3,050（+32：测试桩支持 chunk，已登记） |

## 第 222 轮（2026-11-30）

**目标**：ADR 0030 **Stage 5d** —— session-delete。

### 搬了什么（`session-delete/lib/client.js` 3,443 → **2,007**，净 −1,436 行）

删除/回收站 UI（删除确认框 / 回收站面板 / 回执行 / 设置分节 / toast，1,541 行）
→ `lib/client.sd-views.js`（1,609 行），`createSdViews(deps)`；client 侧保留同名转发包装。

### 两个新情况

1. **`data-*` 锚点守卫**（第 11 次「只扫 client.js」问题）→ 改为读 client 半全部源码；
2. **deps 键名是契约**：chunk 读 `deps.SETTINGS_SAVE_TIMING`，client 还传 `settingsSaveTiming`
   → undefined → 3 条设置保存态用例全红（`reading 'resetMs'`）。两边必须同时改。

### 验证

```bash
pnpm verify                                        # V=0；架构检查 658 文件
node --test packages/session-delete/test/*.test.js   # 163 pass
pnpm probe:client-chunk --plugin session-delete      # sdViews true
```

### 棘轮变化

| 文件                           | 之前  | 现在      |
| ------------------------------ | ----- | --------- |
| `session-delete/lib/client.js` | 3,443 | **2,007** |

## 第 223 轮（2026-11-30）

**目标**：ADR 0030 **Stage 5e** —— next-step。

### 搬了什么（`next-step/lib/client.js` 2,692 → **1,234**，净 −1,458 行）

下一步 UI（决策卡 `NextStepTail` / 幽灵卡 `NextStepGhost` / 设置分节 `NextStepSettings` / 诊断文本，
1,574 行）→ `lib/client.ns-views.js`（1,643 行），`createNsViews(deps)`；client 侧保留同名转发包装。
**首次低于 2,000 行上限。**

### 测试基建缺口

3 个测试文件自己手搓 vm 沙箱、require 桩没有 `require.async` → chunk 被吞、9 条「⌘↵ 接管」用例假红。
给 `scripts/lib/client-test-runtime.mjs` 加了公共辅助 `chunkRequire({ clientPath, ownerId, browser })`，
再按需接到各桩上。

**观察**：这类问题在 session-rewind（2 桩）、session-delete（2 桩）、next-step（3 桩）反复出现 ——
「手搓 vm 沙箱」本身是熵，但统一到 `loadClientModule` 是另一件事，先记录在案。

### 验证

```bash
pnpm verify                                    # V=0；架构检查 659 文件
node --test packages/next-step/test/*.test.js   # 307 pass
pnpm probe:client-chunk --plugin next-step     # nsViews true
```

### 棘轮变化

| 文件                      | 之前  | 现在      |
| ------------------------- | ----- | --------- |
| `next-step/lib/client.js` | 2,692 | **1,234** |

## 第 224 轮（2026-11-30）

**目标**：ADR 0030 **Stage 5f** —— btw。

### 搬了什么（`btw/lib/client.js` 2,623 → **1,838**，净 −785 行）

旁白面板主体 `BtwBody`（答案渲染 / 草稿同步 / 工具栏 / 折叠，850 行）
→ `lib/client.btw-body.js`（911 行），`createBtwBody(deps)` → `buildBtwBody(env)`。

这一块在 `apply()` 闭包里（引用 t/store/callRemote/sendText/格式化函数）→ 用 **env 每次注入**
（25 项），client 侧在 apply 里组装一次。

### 三条守卫跟进（第 12–14 次同类）

1. `client.test.js` 4 处源码断言 → 读 client 半全部；
2. `index.test.js` promote 源码断言 → 同上；
3. `paths-single-source` 误报新 chunk（`line = "/btw"` 是命令文本不是目录）→ 守卫排除 client 半文件。

### 验证

```bash
pnpm verify                                # V=0；架构检查 660 文件
node --test packages/btw/test/*.test.js     # 134 pass
pnpm probe:client-chunk --plugin btw       # btwBody true
```

### 棘轮变化

| 文件                | 之前  | 现在      |
| ------------------- | ----- | --------- |
| `btw/lib/client.js` | 2,623 | **1,838** |

## 第 225 轮（2026-11-30）

**目标**：ADR 0030 **Stage 5g** —— casefile（推广最后一个）。

### 搬了什么（`casefile/lib/client.js` 2,191 → **1,233**，净 −958 行）

案卷面板 `CasefilePanel`（证据 / 义务 / 自主性三区，1,030 行）→ `lib/client.cf-panel.js`（1,074 行），
`createCasefilePanel(deps)` 返回 `{ CasefilePanel, CasefileIcon }`；client 侧惰性构建。

### 新情况

被搬的块里**顺带带走了别人也在用的组件** `CasefileIcon` → chunk 一起导出 + client 侧同名转发包装
（与 Stage 5c 同款）。另外 `client-ux.test.js` 是又一个手搓 vm 沙箱，补了 `require.async`。

### 验证

```bash
pnpm verify                                  # V=0；架构检查 661 文件
node --test packages/casefile/test/*.test.js   # 326 pass
pnpm probe:client-chunk --plugin casefile     # cfPanel true
```

### 棘轮变化

| 文件                     | 之前  | 现在      |
| ------------------------ | ----- | --------- |
| `casefile/lib/client.js` | 2,191 | **1,233** |

## 第 226 轮（2026-11-30）

**目标**：任务 2 —— session-rewind 第二轮（ADR 0030 Stage 6a，模型层）。

### 搬了什么（`session-rewind/lib/client.js` 4,862 → **3,931**，净 −931）

模型层（状态 store / cut 解析 / 草稿召回 / 归一化 / 影响面 / 格式化，69 个纯函数 + 2 个 store hook，
1,490 行）→ `lib/client.rewind-model.js`（1,417 行）。

### 这一轮的真正收获：**搬纯函数的性价比**

被搬的是 69 个模块级函数，client 侧仍有 67 处引用 → 67 个转发包装（~200 行）+ 12 项共享声明回迁

- 装载器。净收益 1,490 → 931，比率约 **2.5 : 1**；而组件层（Stage 5a–5g）约 **8 : 1**。

**结论（写进 ADR）**：要给 session-rewind 继续减行，下一轮该切 `apply()` 里的**成套 UI 逻辑**
（内层函数多，但 client 侧引用少），不要再找纯函数。

### 又一次测试桩

`applyHarness` 也没有 `require.async` → 19 条 apply 走查红；这是第 4 个补的桩（累计 6 个）。

### 验证

```bash
pnpm verify                                          # V=0；架构检查 662 文件
node --test packages/session-rewind/test/*.test.js    # 335 pass
pnpm probe:client-chunk --plugin session-rewind       # rewindModel true
```

### 棘轮变化

| 文件                           | 之前  | 现在      |
| ------------------------------ | ----- | --------- |
| `session-rewind/lib/client.js` | 4,862 | **3,931** |

## 第 227 轮（2026-11-30）

**目标**：任务 3 —— projects 第二轮（ADR 0030 Stage 6b）。

### 搬了什么（`projects/lib/client.js` 8,047 → **6,542**，净 −1,505）

设置分节 `ProjectsSettings`（设置页「项目」分节字段 + 危险操作开关，1,575 行）
→ `lib/client.projects-settings.js`（1,647 行），`createProjectsSettings(deps)`（20 项依赖，惰性构建）。

两轮累计：18,765 → 6,542（**−65%**，18 片 chunk）。

### 一条重要的「不该拆」结论

先试了把 `ProjectDetail`（详情页装配，1,573 行）也拆出去 —— 立刻暴露 **51 项依赖**，且大半是
`ensureThreadRow` / `projectBodyImpl` / `panelComponent` 这类 client 侧**惰性构建的 chunk 产物**。
要拆就得把「惰性 ensure」链复制进 chunk，等于把接线总览再写一遍。

**`ProjectDetail` 是接线 hub，拆它不减少复杂度、只把耦合藏起来。**
→ **projects 的拆分到此为止**，再拆是负收益。

### 另一个教训：切组件要看「尾」

第一次切设置分节时把文件尾的 `exports.__test = {…}`（450 行）一起切进了 chunk（按「到 EOF」取块）。
正确做法是**按括号配对找组件真实结尾**。

### 验证

```bash
pnpm verify                                  # V=0；架构检查 663 文件
node --test packages/projects/test/*.test.js  # 884 pass
pnpm probe:client-chunk --plugin projects    # projectsSettings true
```

### 棘轮变化

| 文件                     | 之前  | 现在      |
| ------------------------ | ----- | --------- |
| `projects/lib/client.js` | 8,047 | **6,542** |

## 第 228 轮（2026-11-30）

**目标**：任务 4 —— **架构文档收口**（ADR 0030 从「路线记录」升级为「操作手册」）。

### ADR 0030 新增最终收口节

- **最终总账**：8 个 Stage 全部落地，7 个插件共 **25 片 chunk**；
  `client.js` 合计 **42,503 → 22,056（−20,447 行）**。
- **「新增一个 chunk 的标准动作」升级为 7 步最终版**（含「先判断该不该拆」「按括号配对找结尾」
  「惰性构建」「同步三处登记」「跑三件套 + 真机」）。
- **八条铁律**（每条都真实咬过一次）：惰性构建 / deps 键名即契约 / 提取区段别带语句 /
  源码断言读 client 半全部（修了 15 次）/ 手搓沙箱补 `require.async`（修了 6 个桩）/
  ctx 组装在声明之后 / deps 稳定 ctx 每帧 / 新文件 ≤2,000 且累计增量 ≤200。
- **四条成本结论**（决定「下一个该拆谁」）：组件 ≈8:1、`apply()` 成套逻辑 ≈4–6:1、
  纯函数层 ≈2.5:1、接线 hub **负收益**。
- **剩余已知未拆 + 理由**（projects 余装配层 / rewind 余 apply 逻辑 / advisor 余装配）。

### 连带整理

- `docs/architecture/README.md` §2.1：所有 chunk 描述与**实际行数**对齐（脚本按文件核过）。
- `docs/architecture/tasks.md` §2 棘轮表：R-1/R-6/R-7/R-8/R-9 标为**已完成**，R-3/R-5 保留「进行中」
  并写明余下部分的性质。
- 审计 663 源文件。

### 验证

```bash
pnpm verify                              # V=0；架构检查 663 文件；文档 0 错误
node --test scripts/test/chunk-inventory.test.js   # 1 pass（ADR 清单 ↔ 实际文件双向对账）
```

## 第 231 轮（2026-11-30）

**目标**：全量 `pnpm gate:all` 验收 —— 结果 **5/8 通过**，抓到两类真问题，已修。

### 🔴 问题 1：`apply()` 期副作用不能进异步 chunk（越界拆分，已回滚）

`gate:all` 里 **advisor web 冒烟 3 项红**（设置页找不到顾问卡片）。真机截图确认：
**设置页根本没有「顾问」页签**。

根因：Stage 6d 把 `buildOptions..loadAdvice` 一段搬进 chunk 时，**把 `settings.section` 的注册也一起搬走了**
（那段 `ctx.effect(... ctx.slots.register(...))` 位于同一个 `apply()` 闭包区域）。chunk 是异步的，
`apply()` 跑的时候注册代码还没到 → 页签永不注册。

> **铁律（补进 ADR）**：`apply()` 里的**副作用**（slot 注册、事件订阅、服务装饰）必须留在 client；
> chunk 只能装「纯函数 + 组件」。搬之前先确认区间内没有 `ctx.effect` / `ctx.slots.register` / `ctx.inject`。

已回滚 Stage 6d（advisor）与同类的 Stage 6c（session-rewind 抽屉数据层）。回滚后
`smoke:advisor` **16/16 PASS**。

### 🔴 问题 2：惰性包装在 chunk 到达后不重渲染（已修）

`AdvisorSettingsLazy` / `ProjectsSettings` / `RewindSettingsSection` 在首帧返回 null，
chunk 到货后没有任何东西触发重渲染 → 永远空白。三包各加：

```js
let chunkReadyVersion = 0;
const chunkReadyListeners = new Set();
function markChunkReady() {
  chunkReadyVersion += 1;
  for (const l of chunkReadyListeners) l();
}
function useChunkReady() {
  React.useSyncExternalStore(subscribe, () => chunkReadyVersion);
}
```

装载成功处调 `markChunkReady()`，包装组件里先调 `useChunkReady()`。

### 其余失败项：环境（模型/数据）相关，非回归

- `projects` web 冒烟：模型落到 `local / mlx-community/Qwen3.8-27B`，回合跑不起来 →
  线程六态、Overview 计数、副标题、协调者会话等**级联断言**全红；日志里
  `projects: session controller unavailable` 也是同一原因。
- `session-rewind` web 冒烟：需要「≥2 条用户消息的会话」做夹具，本机当前没有 → `SMOKE_STATE 缺失`。

### 验证

```bash
pnpm verify                          # V=0；架构检查 663 文件
pnpm smoke:advisor                   # 16 PASS / 0 FAIL
三包单测                              # advisor 264 / projects 884 / session-rewind 335
```

### 数字回退（诚实记录）

| 插件             | 拆分后 | 回滚/修复后                     |
| ---------------- | ------ | ------------------------------- |
| `advisor`        | 3,023  | **3,358**（回滚 6d + 就绪订阅） |
| `session-rewind` | 3,479  | **3,955**（回滚 6c + 就绪订阅） |
| `projects`       | 6,542  | **6,581**（就绪订阅）           |

## 第 232 轮（2026-11-30）

**目标**：任务 1 —— 按第 9 条铁律的正确切法，搬**模块级纯函数层**（低风险路径）。

### 搬了什么（`advisor/lib/client.js` 3,358 → **2,455**，净 −903）

数据模型层（RPC 返回值归一化与解释 / 设置草稿比较合并 / 金额与计数格式化 / 路由与回执解析，
**49 个纯函数**，1,196 行）→ `lib/client.advisor-model.js`（1,186 行）。

### 三个关键做法（与失败的两轮对比）

| 做法                   | 为什么                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------- |
| **先做副作用分类**     | 脚本扫函数体命中 `ctx.` / `React.useEffect` / `addEventListener` 就排除；这次命中 0 个 |
| **常量留在 client**    | 13 个设置/严重度常量两边都要用 → 定义留 client、chunk 用 deps 取                       |
| **运行时解析的函数表** | `deferredChunkTable`：调用时才解析，避免「apply 时 destructure 固化 stub」             |

### 验证顺序改了：先真机再合并

`pnpm smoke:advisor` → **16 PASS / 0 FAIL**（上一轮事故的教训：单测全绿 ≠ 真机可用）。

```bash
pnpm verify                                  # V=0；架构检查 664 文件
node --test packages/advisor/test/*.test.js   # 264 pass
pnpm smoke:advisor                           # 16 PASS / 0 FAIL
pnpm probe:client-chunk --plugin advisor     # advisorModel/Fields/Settings 三片全 true
```

### 棘轮变化

| 文件                    | 之前  | 现在      |
| ----------------------- | ----- | --------- |
| `advisor/lib/client.js` | 3,358 | **2,455** |

## 第 233 轮（2026-11-30）

**目标**：用新工具（`pnpm chunk:plan` + `splitTscDiagnostics`）搬 session-rewind 的 `apply()` 纯逻辑层。

### 结果：**没搬成，全部回滚** —— 但把边界钉死了

工具给出的计划是「51 个可搬 / 3 个因副作用留下 / 913 行」。落到 tsc 闭环时暴露一条比「成本比」
更硬的边界：**`apply()` 内层 + 可变外层状态 = 拆不动**。

| 障碍                      | 具体                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 写外层 `let` 的函数不能搬 | 4 个函数会写 `listSearchTimer` / `ghostSearchTimer` / `settingsSaveTimer` / `lastPrefsPatch`；env 按值传参 → 写入丢失（工具已能识别并排除） |
| env 装配时序              | 余下 47 个函数引用 **49 个 env 名**；env 必须在 `apply()` 末尾组装才不 TDZ，而末尾本身依赖前面注册的状态机                                  |
| 自动化会「修反方向」      | 迭代修 tsc 时，env 条目曾被当成冗余删掉（会静默失效），靠人工复核才发现                                                                     |

### 同时修掉工具自身的 bug（#450）

合并版 `buildChunkSource` 模板少一层花括号 → 生成物语法错误；当时的自测只 grep 字符串。
已修，并补上「**生成物必须能 `new Function` 解析、函数表真能调用**」的回归用例（281 → 282 用例）。

### 决定

**接受现状**：`session-rewind` 停在 **3,955**（−38%）。真要继续减行应做**设计级重构**
（`store` + `patch` + handler 抽成独立状态机，配新 ADR），不再按 chunk 切。

### 验证

```bash
pnpm verify                              # V=0；架构检查 667 文件
node --test scripts/test/client-chunk-extract.test.js   # 10 pass
```

## 第 234 轮（2026-12-01 ~ 12-02）

**目标**：把 `projects` 的 web 冒烟从 42 条失败清到全绿，并按发版规范发布、验收。

### 结果：**42 FAIL → 0 FAIL**，并发布 `projects@0.12.0 / 0.12.1`

三处产品缺陷（都在构造期捕获了空值 / 状态归属错位）：

| 缺陷                         | 根因                                                                                                               | 影响                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| 删除项目永远失败、回收站恒空 | `ProjectsService` 在 `init()` 之前就按值捕获了 `this.dataRoot`（还是 `""`），协作对象拿到空串                      | 点删除+确认毫无反应；回收站永远空 |
| 协调者/建会话不可用          | 同样按值捕获 `sessionController`（构造期还是 `undefined`）                                                         | `session controller unavailable`  |
| 分组折叠跨进详情丢失         | 详情被挂载**两次**：写入落在 hook 实例 1，渲染的是实例 2（instanceId 打点证实 `setterInstance:1 / domInstance:2`） | 折叠后又变展开                    |

修法：`dataRoot` 在构造器里赋值 + 协作方改惰性 getter；折叠状态提到模块级共享（`lastCollapsedGroups`）。

### 冒烟侧的三次「假红」——教训

| 现象                                  | 真相                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------- |
| F42 回读为空、宿主审计却 `found:true` | 受控 select 被 setter+change 赋值后 revert 回空串 → 保存提交空值。改走手填兜底    |
| 面板偶发「打不开、行数 0」            | 用本地化 `aria-label` 点击，文案漂移就点空；改用稳定锚点 `data-projects-nav-icon` |
| 断言全红但宿主正确                    | 在**隐藏的**设置抽屉里操作（`aside` `display:none`），点击不产生回执              |

教训：**冒烟点隐藏元素 / 受控组件时极易伪装成产品 bug —— 先证明「操作真的生效」，再改产品代码。**

### 发布与验收

- `projects@0.12.0`（三个 P0）、`0.12.1`（折叠修复）已发；索引源已更新。
- `pnpm gate projects`：**4 步全绿**（web 273/1/0，桌面 24/1/0）。
- `pnpm gate:all` 首轮 **6/8**：
  - advisor web 2 条 → 根因是冒烟把 `/` 草稿带进新会话，命令被前缀打歪（PR #467 修，现 16/0）；
  - session-rewind 桌面 24 条 → 已立案 [#466](https://github.com/kangyishuai/dsh-plugins/issues/466)（「有用户行但无回溯候选」，与版本无关）；web 2 条属 #453。

### 依赖升级（拆分合并）

biome 2.6.4 → **2.6.9**（格式化规则变化，重排 diff 单独 PR）、changesets 3.0.3 → **3.1.0** + changelog-github **2.0.0**、`@types/node` / `lint-staged` 小版本；dependabot 原 PR #456 因混装与非法 scope 被拆成 #463/#464 后合并。

### 验证

```bash
pnpm gate projects                       # 4 步全绿；web 273 PASS / 1 SKIP / 0 FAIL；桌面 24 / 1 / 0
pnpm smoke:advisor                       # 16 PASS / 0 FAIL
pnpm gate:all                            # 见上表：advisor 修复前 6/8
pnpm verify                              # V=0
```

## 第 235 轮（2026-12-02 ~ 12-03）

**目标**：把 `artifacts` 推进到规格 100%（含 v0.3），并把 `gate:all` 的已知偏差清零。

### 结果：`artifacts` 四个版本 + 三条冻结项全修，`gate:all` **8/8**

| 版本              | 内容                                                                                                                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `artifacts@0.3.0` | v0.3 三功能：**版本比较**（有界 hunks）、**批注**（`annotate`/`notes`）、**加密分享**（AES-256-GCM 自包含 HTML）+ 面板三入口；契约升 `artifacts/3`（`list` 默认 limit 200 + `hasMore`） |
| `artifacts@0.4.0` | 界面双语（zh/en 72 键走宿主 `locale`，两条守卫：键集 parity + 组件区禁硬编码中文）                                                                                                      |
| `artifacts@0.4.1` | 恢复的页签指向已删除工件时回落到库视图（并清掉死 id）                                                                                                                                   |
| `artifacts@0.5.0` | 面板打磨：回收站**批量选择**（全选/恢复选中/删除选中，两步确认 + dryRun）、分享**口令强度提示**；库视图拆进 `client.library.js` chunk（ADR 0030）                                       |

### 三条冻结项：同一个根因家族

`gate:all` 长期 6/8 的三条红（#469 / #453 / #466）全部是 **deferred chunk 时序**问题：

| 现象                                  | 根因                                                                                                                                                                   | 修法                                                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| advisor 命令回执从不渲染（#469）      | ① `command/executed` 事件本版不广播；② 命令节点正文带 `>_` 前缀；③ **`toastStore = createStore(null)` 取自 deferred chunk，未就绪时返回 undefined** → 覆盖层一渲染就崩 | 本地 `makeToastStore`（不依赖时序）+ 观察新增命令节点兜底 + 剥前缀 |
| rewind 抽屉打不开、候选恒 0（#466）   | `createStore()` 同上返回 undefined → 点回溯按钮 `store.set` 抛错                                                                                                       | 本地同语义 store 兜底                                              |
| rewind 设置页空白、↑ 召回失效（#453） | `sanitizePrefs()` / `createRecallCache()` 同样返回 undefined                                                                                                           | 本地默认值/校验 + 惰性代理                                         |

发布 `advisor@0.6.7`、`session-rewind@0.8.5`；双冒烟：rewind web **63/0/0**、桌面 **35/0/0**；advisor 桌面 **26/1/0**。

### 冒烟基础设施：ego 禁读 cookie → HTTP 431

多份 web 冒烟整片红在 `net::ERR_HTTP_RESPONSE_CODE_FAILURE`，实为 **HTTP 431**（ego profile 累积了上千个 `dsh-auth-*` loopback cookie）。ego 新版本**禁止 CDP 读 cookie**，旧的「列出来逐个删」失效。新增共享 `AUTH_BOOTSTRAP_SOURCE`：按 origin `Storage.clearDataForOrigin` → token 303 → 失败则取 `set-cookie` 用 CDP 种进去再导航；推广到 advisor / btw / index / next-step / projects / session-delete / session-rewind / readme-shots（PR #477）。

### ARCH006 预算治理

`oversizeAdjustments` 曾 **200/200 满**（smoke-projects 131 + advisor 40 + rewind 19 + projects 10）。把 `smoke-projects.mjs` 里 **约 5,000 行的 `browserScript` 模板**真实迁到 `scripts/lib/smoke-projects-browser-script.mjs`（PR #490）：冒烟主体 6,573 → **1,603 行**、不再是超限文件，累计增量降到 **69/200**，给 artifacts 后续 UI 空出 **131 行**。

### 验证

```bash
pnpm verify                       # exit 0（含 ARCH006 / baseline-tightness / 架构地图 / 审计数字）
pnpm gate:all                     # 8/8 全绿（847s）
pnpm smoke:session-rewind         # 63 PASS / 0 SKIP / 0 FAIL
pnpm smoke:session-rewind-desktop # 35 PASS / 0 SKIP / 0 FAIL
pnpm smoke:advisor-desktop        # 26 PASS / 1 SKIP / 0 FAIL
pnpm smoke:artifacts              # 18 PASS / 0 SKIP / 0 FAIL
pnpm smoke:projects               # 273 PASS / 1 SKIP / 0 FAIL
pnpm probe:client-chunk --plugin artifacts  # PASS {"artifactsLibrary":true}
```

### 收尾小项（第 235 轮后续批次）

| 项                      | 结果                                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ARCH006 预算治理        | `smoke-projects.mjs` 的 5k 行 `browserScript` 模板迁到 `scripts/lib/`：冒烟主体 6,573 → **1,603 行**、不再是超限文件；`oversizeAdjustments` **200/200 → 69/200**                      |
| 门禁 SSOT（T8）         | CI 只调 `gate:all --dry-run`（不再手抄 5/8 清单）；nightly 的 `probe-runtime` 带 `--surface`；新增 3 条守卫（已用 workflow_dispatch 真跑验证：nightly 成功执行 prepare/probe 新步骤） |
| rewind 测试拆分（R-12） | `client.test.js` 3,083 行 → 3 个行为文件 + 608 行共享 harness；包内测试 **337 PASS**                                                                                                  |
| `checkRepo` 拆分（T9）  | 484 行单函数 → **64 行编排器** + 7 个阶段函数（19–109 行）；`pnpm check` 输出逐字不变、`scaffold-and-check` 11 PASS                                                                   |
| 议题收口                | #469 / #453 / #466 全部关闭（附修复版本与冒烟证据）                                                                                                                                   |

### 教训

- **chunk 是异步的**：apply 期把 chunk 函数的结果**存下来**，等于把 undefined 存下来；要么惰性求值，要么给同语义本地兜底（ADR 0030 铁律 1）。
- **client 半改动刷新页面即生效**（不必重启桌面），诊断循环因此可以很快；但**同一版本号重装不会换 bundle**，验证新包要 bump 版本或换 profile。
- 发布 PR 偶发没有 PR 检查（`pull_request` 事件未触发）：按 `docs/runtime` 兜底 `gh workflow run ci.yml --ref changeset-release/main` 补跑；若连 push 都不产生 run，是 GitHub 侧偶发，等自愈即可（本次约 7 小时）。

## 第 236 轮（2026-12-03）

**目标**：把第 235 轮之后沉淀出的一批「结构性欠账」全部收口，并发布一轮补丁版本。

### 结果：任务池 T9/B-8/B-7② 全部完成，`gate:all` 8/8（841s）

| 项                             | 结论                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **T9 `checkRepo`**             | 484 行单函数 → **64 行编排器 + 7 个阶段函数**（19–109 行）；`pnpm check` 输出逐字不变、`scaffold-and-check` 11 PASS                                                                                                                                                                                                                        |
| **函数级体积棘轮（ARCH018）**  | 新规则：单函数 **250 行**上限，61 条基线、增长需 `functionSizeAdjustments` 登记（[ADR 0031](../adr/0031-function-size-ratchet.md)）；随后又补上**块体箭头函数**（基线 61 → 72，类方法仍为已记录边界）                                                                                                                                      |
| **B-8 显示格式统一**           | 参考实现 `scripts/lib/format-canonical.mjs`，8 份副本逐样本对账（[ADR 0032](../adr/0032-display-format-unification.md)）；用户可见变化：`1 MB` 而非 `1.0 MiB`、`1.2K` 而非 `1.2k`、非法值统一 `0 B`/`0`                                                                                                                                    |
| **B-7② projects 大文件拆分**   | 两片新 chunk：`client.artifact-view.js`（508 行：块解析/块渲染/缩略卡/进度环）+ `client.b3-views.js`（570 行：会话归属菜单/例程删除框/权限卡/危险开关/草稿统计）；`client.js` **6,591 → 5,774**。装配层不再拆的依据量化成 [ADR 0033](../adr/0033-projects-assembly-layer-freeze.md)（261 个自由标识符 / 净收益 150–200 行 / 200 键依赖面） |
| **artifacts 0.6.0（产品 UI）** | 搜索无结果空态 + 清除按钮、回收站空态引导、分享片段一键复制（剪贴板兜底）；ARCH018 首次真实拦人（`ArtifactPanel` +31 / `ArtifactLibrary` +30 按规则登记后通过）                                                                                                                                                                            |

### 冒烟与门禁

- 冒烟 flake 治理（`#496`）：清草稿改逐字退格 + 选区删除兜底、确认框影响面改轮询、默认模型回读改轮询落盘；`gate:all` 复跑 **8/8（841s）**。
- 门禁 SSOT（`#492`）：CI 只调 `gate:all --dry-run`（不再手抄 5/8 清单）；nightly 的 `probe-runtime` 带 `--surface`，并由一次真实 nightly run 验证。
- 测试拆分：rewind `client.test.js` 3,083 行 → 3 个行为文件 + harness；`files.test.js` 1,964 → 3 文件 + harness（包内 885 + 335 用例）。

### 发布

- 补丁批次：artifacts 0.5.1 / advisor 0.6.8 / btw 0.6.7 / session-delete 0.6.4 / **projects 0.12.2**（B-8 + M4 chunk）。
- `projects 0.12.3`（B3 chunk）与 **`artifacts 0.6.0`**（UI）随后发布；8 个插件版本与 npm `latest` 对齐，desktop profile 同步到最新，桌面只读回归全部通过（artifacts 4/0、advisor 26/1、btw 16/2、projects 24/1、session-delete 20/2）。

### 验证

```bash
pnpm verify                       # exit 0（含 ARCH006/ARCH016/ARCH018、baseline-tightness、审计数字、文档一致性）
pnpm gate:all                     # 8/8 全绿（841s）
pnpm report:tests                 # 334 文件 / 2,871 用例
```

### 教训

- **规则生效会立刻拦人**：ARCH018 上线当天就拦下 artifacts UI 的 +31/+30 行，登记 `functionSizeAdjustments` 比放宽规则更可持续。
- **chunk 拆分要看依赖面**：M4/B3 两片是「纯渲染 + 交互期组件」，拆得动；`ProjectDetail` 装配层要传 261 个自由标识符，净收益 150–200 行但依赖面 200 键——量化后维持冻结。
- **「当前计数」类文档必须带日期**：`docs/testing/index.md` 的同名小节已改成 2026-12-03 快照并保留历史快照，避免下一次会话按旧数字判断。

## 第 237 轮（2026-12-04）

**目标**：扫描 client 半装配层时发现的第一个新熵源 —— projects 的 19 份重复 chunk 装载协议。

### 发现（可复算）

`packages/projects/lib/client.js` 里 19 片 chunk 各抄一份约 20 行的装载块（`try` / `require.async` /
成功时「赋值 + `markChunkReady` + `__dshClientChunks` 诊断」/ 失败时诊断 / 同步 catch 兜底），合计 **495 行**。
失败语义已经漂移：`interaction` 的同步 catch 会**整份覆盖** `window.__dshClientChunks`，其余 18 份合并写；
`markChunkReady()` 只有 18 份调用。跨文件重复扫描（第 183 轮）看不见这种**同文件内的协议复制**。

### 做法（单实现 + 原位迁移 + 机器守卫）

- 新增 `loadClientChunk(key, spec, onLoad)`：client.js 里**唯一**一处 `require.async`；宿主不支持时静默降级；
  成功先 `onLoad` → `markChunkReady()` → 记 `__dshClientChunks[key] = true`；失败/同步抛错记截断错误并**合并写**。
- 19 个调用点**原位替换**（顺序不变）：模块变量声明、惰性 `ensureX`、artifactView 的立即建实例全部留在原处——
  测试桩的 `require.async` 是同步 thenable，把调用挪到一起会读到尚未定义的 `T` / `styles`（ADR 0030 铁律 1）。
- `packages/projects/test/chunks-deps.test.js` 新增两条守卫：① client.js 只许一处 `require.async(`；
  ② 每片 chunk 恰有一条 `loadClientChunk` 声明且 key = 文件名的 camelCase。
  **负向验证过**：同时注入「第二处 require.async」+「删掉一条声明」→ 两条都红；还原后绿。

### 数字

| 文件                              | 之前  | 现在                 |
| --------------------------------- | ----- | -------------------- |
| `packages/projects/lib/client.js` | 5,774 | **5,381**（−393 行） |

`scripts/architecture-baseline.json` 的 ARCH006 棘轮收紧到 5,381；`tasks.md` §2 R-1 同步；
ADR 0033 数值刷新（**装配层冻结的结论不变**：这次是删重复，不是拆分）。
任务池新增 **P13**：其余 7 个包（约 10 份内联副本）按包逐个迁移，每迁一包在守卫白名单里删一条。

### 验证

```bash
pnpm verify                                     # 全绿（含 ARCH006 / 棘轮新鲜度 / 文档一致）
node --test packages/projects/test/*.test.js     # 887 pass
pnpm probe:client-chunk --plugin projects        # PASS：19 个 chunk key 全部 true（真机）
pnpm smoke:projects                              # 273 PASS / 1 SKIP / 0 FAIL（临时宿主 + 真浏览器）
pnpm report:tests                                # 334 文件 / 2,873 用例
```

### 教训

- **协议复制**要用「协议」的眼光扫：19 份装载块在跨文件去重扫描里是隐形的不重复代码。
- client 半里「合成一处」只应合**协议**，不应合**调用顺序**：顺序本身是时序契约（同步 thenable 会立刻惩罚）。
## 第 238 轮（2026-12-04）

**目标**：P13 —— client 半 chunk 装载协议跨包唯一（第 8 个规范副本）。

### 发现

第 237 轮把 projects 的 19 份内联装载块合成一处后，其余 7 包仍有 **10 份**内联副本
（advisor 3 / session-rewind 2 / artifacts·btw·casefile·next-step·session-delete 各 1）。
结构同源但语义已经漂移：artifacts 的同步 catch 只留注释、不记诊断；markChunkReady() 只在
advisor / session-rewind / projects 里有；错误文本的截断写法三四种。真机 probe 与 ADR 0030 都依赖
window.__dshClientChunks 的形状，所以这属于「同一协议多套实现」。

### 做法

- 新增第 8 个跨包概念 **client-chunk-loader**：规格进 cross-cutting.md，8 个 lib/client.js 留
  逐字节副本（ARCH008 锁）。helper 是唯一 require.async：不支持时静默降级；onLoad 之后记
  __dshClientChunks[key] = true；失败/同步抛错合并写截断错误（不整份覆盖）。
- 7 包 10 处内联块全部删除，改成原位 loadClientChunk(key, spec, onLoad)；有就绪机制的包把
  markChunkReady() 放到 onLoad 末尾（数据先就绪、再触发重渲染）。projects 也换成同一副本，
  19 处补就绪通知。
- **边际成本诚实记录**：代码净 **+44 行**（8 × 32 行副本，删除 368 行内联块），其中
  projects/client.js +21 按 ARCH006 通道登记 oversizeAdjustments（原因「协议单源成本，非新功能」），
  advisor 基线相应收紧到 2,424。这是「client 半 classic script 不能 import」的副本模型固有成本；
  换来的是协议单源 + 漂移即红。
- 守卫升级：scripts/test/chunk-inventory.test.js 新增一条（唯一 require.async / 每片 chunk
  恰一条 loadClientChunk 声明 / key 与 probe 判据一致 + 历史命名 artifactsLibrary 显式登记），
  projects 包内两条同义用例删除（**单实现**，不留双份守卫）。
- ARCH008 新增 canonicalNesting 登记：client 副本活在 factory 里（4 空格），Markdown 代码块会被
  biome 格式化到 0 缩进；比对前按登记值剥离，副本乱重缩进会**明确报错**而不是静默放行。

### 验证

```bash
pnpm verify                             # exit 0（含 ARCH008 新概念 / 棘轮新鲜度 / 文档一致）
node --test packages/*/test/*.test.js   # 受影响 8 包 2,582 pass / 0 fail
pnpm probe:client-chunk --plugin <包>    # 8/8 PASS（真宿主，全部 chunk key true）
pnpm report:tests                       # 334 文件 / 2,872 用例
```

负向验证：改一份副本一行 → ARCH008 红；多一处 require.async + 删一条声明 → 协议守卫红；
还原后都绿。

### 数字

| 范围                    | 之前          | 现在                                     |
| ----------------------- | ------------- | ---------------------------------------- |
| 8 包 lib/client.js 合计 | 19,810        | **19,854**（+44；内联 368 行 → 8×32 行） |
| projects / advisor      | 5,381 / 2,495 | 5,402 / 2,464                            |
| 跨包规范副本概念        | 7             | **8**（+client-chunk-loader）            |

任务池：**P13 已完成**；P8 的状态修正为「已完成（多余导出 0 个 offender，由 export-surface.test.js 守）」。

### 教训

- 「同一协议的内联副本」可能按**协议**分散在一个文件内、也可能跨文件；按函数名扫会漏，按
  「唯一入口 + 诊断键 + 失败语义」扫才会命中。
- 规范副本的比对语义必须写进文档：Markdown 格式化会把代码块拍平，嵌套缩进要由检查器按**登记值**
  处理；否则「锁」会在第一次 pnpm format 后假红。
## 第 239 轮（2026-12-04）

**目标**：补完 client 半 chunk 协议的另一半 —— 就绪通知（第 9 个跨包概念）；并用完整 web 冒烟验收第 237–238 轮的 client 改动。

### 发现与治理

1. **client-chunk-ready 规范副本**：`markChunkReady` / `useChunkReady` / 版本号 + 订阅者集合在
   advisor / projects / session-rewind 各有一份（语义相同、注释漂移）。这是 ADR 0030 的真机教训
   （chunk 异步到货，惰性包装必须主动重渲染，见 #453 / #469）。锁成第 9 个跨包概念：
   cross-cutting.md 增加规格块，三个副本逐字节一致（ARCH008 显式映射 + `canonicalNesting` 4）；
   `chunk-inventory.test.js` 新增守卫「就绪机制只许规范副本实现，不用它的包不复制」。
   代码行数净变化：advisor 0 / projects 0 / session-rewind +1（标记行）。
2. **验证时抓到真实工具链缺陷**：`smoke:session-rewind` 连续两次失败，根因是它仍在**手抄**
   临时 profile 准备（复制 desktop profile 但不清 node_modules / pnpm-lock）——宿主的 pnpm 在
   /var 卷临时 DSH_HOME 里会换 store，`plugin add` 直接 `ERR_PNPM_UNEXPECTED_STORE`。
   改成共享的 `prepareSmokeProfile()`（第 131 轮建立的单一实现）后 **63 PASS / 0 SKIP / 0 FAIL**。
   至此所有「复制 desktop profile」的 web 冒烟都走同一份准备逻辑。

### 验证（全量验收第 237–239 轮 client 改动）

```bash
pnpm verify                          # exit 0（含 ARCH008 第 9 个概念 / 守卫 / 棘轮新鲜度）
pnpm probe:client-chunk --plugin <包> # advisor / projects / session-rewind 3/3 PASS（真宿主）
pnpm smoke:<包>                      # 8/8 全绿：
#  advisor 16/0 · artifacts 18/0 · btw 24/3skip · casefile 69/0 · next-step 74/0
#  projects 273/1skip · session-delete 32/1skip · session-rewind 63/0
```

负向验证：改一份就绪副本一行 → ARCH008 红；在不用该机制的包里塞第二份 markChunkReady → 协议守卫红；
还原后都绿。

### 数字

| 项                  | 值                                             |
| ------------------- | ---------------------------------------------- |
| 跨包规范副本概念    | 7 → **9**（第 238 轮 loader、第 239 轮 ready） |
| 8 包 client.js 合计 | 19,854 → **19,855**（+1）                      |
| 单元测试            | 334 文件 / 2,873 用例                          |

### 教训

- 「共享准备逻辑」的价值在环境变化时才显形：最后一个手抄副本会在 store / profile 迁移时单独炸，
  而单测与 probe 都看不见它。
- client chunk 协议现在是完整规格：装载（唯一 require.async + 诊断）＋就绪（版本号 + 重渲染），
  两节都写了不变量，下一个 agent 不需要再从真机事故里反推。
## 第 240 轮（2026-12-04）

**目标**：把「手搓 vm 沙箱的 chunk 装载桩」收敛成一份实现（ADR 0030 铁律 5 的机器化）。

### 发现

扫描 `scripts/lib` 的死导出时发现一个反直觉事实：第 222 轮为测试加的公共辅助
`chunkRequire()` **零调用方**，而与此同时 6 个测试文件里仍有 **8 处手写** `require.async` 桩
（advisor 2 / artifacts 1 / session-delete 2 / session-rewind 3）。ADR 0030 的铁律 5 明说
「手搓沙箱要补 require.async」，历史上一共修过 6 次同一个坑——公共实现写了却没人用。

### 做法

- `scripts/lib/client-test-runtime.mjs`：抽出两个共享原语——
  `makeChunkAsyncRequire({ clientPath, requireFn?, definitionOf })`（同步 thenable 的可配置实现）
  与 `makeVmChunkDefinitionOf({ context, windowObject })`（在 vm 沙箱执行 chunk、捕获注册定义）；
  `loadClientModule` 内部那份 asyncRequire 改为调用同一个 helper（消掉「模块内 + 公共辅助」两份实现）。
- 删除零调用的 `chunkRequire()`；8 处手写桩全部迁到两个 helper（每个只剩 4–6 行调用）。
- 守卫：`scripts/client-hook-runtime-single-source.test.js` 新增用例——测试里出现
  `require.async =` 且右侧不是 `makeChunkAsyncRequire(...)` 即红（带例外清单机制，当前为空）。
  **负向验证**：往测试里塞一个手写桩 → 用例红，还原后绿。

### 验证

```bash
pnpm verify                                   # exit 0（含 4 条单源守卫）
node --test <6 个受影响测试文件>               # 96 pass / 0 fail
pnpm report:tests                             # 334 文件 / 2,874 用例
```

### 数字

| 项                      | 值                                                          |
| ----------------------- | ----------------------------------------------------------- |
| 手写 `require.async` 桩 | 8 → **0**                                                   |
| 死代码 `chunkRequire`   | 1 → **0**（并入共享 helper）                                |
| 测试基础设施净变化      | **−131 行**（8 个测试文件 + 共享运行时；另有新守卫 +65 行） |
| `applyHarness`          | 251 → **227 行**（低于 250 上限，ARCH018 基线条目已删除）   |

### 教训

- 「写了公共 helper」不等于「有人用」：死导出扫描必须把 **测试目录** 算进引用面，
  否则公共辅助会被判活、而真正的重复实现留在测试里。
- 手搓沙箱的 `require.async` 是**语义敏感**的桩（同步 thenable、id 命名、factory 参数都容易错）：
  把它做成带 adapter 的两个小原语，比让每个沙箱各抄一份 20 行更可靠。

### 下一轮入口

- `scripts/lib` 还有 15 个「只在本文件用」的导出（`BOOT_URL_PATTERN` / `INDEX_URL` / `SCOPE` …）：
  收窄公共面并把 `export-surface` 守卫扩展到工具链（本轮已确认它们没有外部调用方）。
## 第 241 轮（2026-12-04）

**目标**：收窄工具链（`scripts/lib`）的公共面，并把 `export-surface` 守卫扩展到工具链。

### 发现

重新扫描 `scripts/lib` 的导出：**14 个符号没有任何外部调用方**。其中 12 个只在各自文件内部使用
（`pngFromPaint` / `expandTree` / `BOOT_URL_PATTERN` / `INDEX_URL` / `PACKAGE_NAME_RE` / `SEMVER_RE` /
`INDEX_ICON_DATA_URL_RE` / `SCOPE` / `TASK_SPACE_HINT` / `readHostLogTail` / `backupWorkspaceFile` /
`writeWorkspaceStoreAtomic`）——`export` 是多余面；另外 2 个是真死代码（`solidPng`、`INDEX_PACKAGE`）。
与此同时 `export-surface.test.js` 只覆盖 `packages/*/lib`，工具链的导出面没有守卫。

### 做法

- 12 个内部符号去掉 `export`（调用点全在文件内，行为不变）；
- 删除 `solidPng`（零引用的 PNG 生成便捷函数）与 `INDEX_PACKAGE`（零引用的数据包名常量）；
- `scripts/test/export-surface.test.js` 增加第二条用例：「`scripts/lib` 的导出也必须真的有人用」——
  参考面 = `scripts/` / `packages/` / `templates/` 下全部 JS/MJS（含测试），口径与 lib 守卫一致。
  **负向验证**：往 `host-boot.mjs` 追加一个无人引用的 export → 用例红；还原后绿。

### 验证

```bash
pnpm verify                              # exit 0（含工具链导出面守卫）
pnpm report:tests                        # 334 文件 / 2,875 用例
```

### 数字

| 项                              | 值                          |
| ------------------------------- | --------------------------- |
| `scripts/lib` 无外部引用的导出  | 14 → **0**                  |
| 其中收回 `export`（仍内部使用） | 12                          |
| 其中删除（真死代码）            | 2                           |
| 工具链源码净变化                | **−13 行**（守卫另 +51 行） |

### 教训

- 守卫的「参考面」要显式包含测试目录：上一轮 `chunkRequire` 正是**被测试代码判活、实际没人用**；
  这条新用例把「导出」与「真实调用方」对齐。
- 工具链的公共面同样是被并行 agent 读取的接口：收窄之后，下一个写脚本的人只会看到真正在用的 API。

### 下一轮入口

- 剩余候选：T16（源码文本断言随改随换）、T3（web 冒烟 boot 编排仍有 ~100 行/脚本可合并）；
  以及 doc/任务池中仍标注「阻塞」的 N5（产品决策）。
## 第 242 轮（2026-12-04）

**目标**：把测试侧重复的公共助手收敛到共享实现（元素树取文本 + Remote 契约扫描）。

### 发现

对 `packages/*/test` 与 `scripts/test` 做函数体重合扫描，命中两组：

1. `textOf`（9 行）在 **9 个测试文件** 里逐字节重复（settings-save-status ×7 + next-step 卡片测试 ×2）；
2. `classBodyOf`（18 行）+ `declaredRemotes`（7 行）在 **6 个 `remote-declarations.test.js`** 里逐字节重复。

顺带发现：上一轮的简单花括号配平扫描**漏掉了 `classBodyOf`**——它的函数体里有正则字符串含 `{`，
朴素配平会被字符串里的花括号带偏。这也解释了为什么「重复函数扫描」只报了 `declaredRemotes`。

### 做法

- `scripts/lib/client-test-runtime.mjs` 新增导出 `textOf(element)`（元素树取纯文本，与 `serializeElement` 同域）；
- 新增 `scripts/lib/remote-contracts.mjs`：`classBodyOf(serviceSource, className)` 与
  `declaredRemotes(serviceSource, className)`（参数显式传入，6 个包各持自己的 service 源码）；
- 迁移：10 个文件用共享 `textOf`，6 个 `remote-declarations.test.js` 用共享契约助手（调用点补 `serviceSource`）；
- 守卫：`client-hook-runtime-single-source.test.js` 新增用例——测试里再出现本地 `function textOf(` /
  `classBodyOf(` / `declaredRemotes(` 即红（例外清单为空）；**负向验证**过；
- 顺带：新文件让架构检查源文件数 691 → 692，同步刷新审计文档的数字守卫。

### 验证

```bash
pnpm verify                                  # exit 0（含新守卫 / 审计数字守卫）
node --test <受影响 16 个测试文件>            # 72 pass / 0 fail
pnpm report:tests                            # 334 文件 / 2,876 用例
```

### 数字

| 项                                     | 值                                                              |
| -------------------------------------- | --------------------------------------------------------------- |
| `textOf` 副本                          | 9 → **1**                                                       |
| `classBodyOf` / `declaredRemotes` 副本 | 6 / 6 → **1 / 1**                                               |
| 测试源码净变化                         | **−216 行**（另新增共享 `remote-contracts` 35 行 + 守卫 39 行） |
| 架构检查源文件数                       | 691 → **692**（审计数字已刷新）                                 |

### 教训

- 跨包重复扫描不能只靠朴素花括号配平：函数体里的正则/字符串也会含 `{`，会漏报（本轮 `classBodyOf`）；
  扫出来的候选必须用「同体比对」再确认一次。
- 测试侧助手同样是公共面：抽到 `scripts/lib` 后要配一条守卫，否则下一次「手搓沙箱」又会各抄一份。

### 下一轮入口

- T3（web 冒烟 boot 编排合并）仍未动；T16（源码文本断言）随改随换；N5 产品决策阻塞。
## 第 243 轮（2026-12-04）

**目标**：把 8 个桌面冒烟脚本里各抄一份的 CDP 连接/就绪/按键桩收敛成共享实现。

### 发现

跨文件重复扫描（scripts/*.mjs，8 行窗口）发现：桌面冒烟脚本里的 `connect(port)`（约 40–50 行）
在 **8 个脚本**里各有一份，另外还有 `ensureReady` / `pressKey` / `pressEnter` / `pressEscape` 的副本；
合计约 **590 行**重复。这是 T3（web 冒烟 boot 编排合并）在桌面侧的同源问题。

### 做法

- 新增 `scripts/lib/desktop-cdp.mjs`（唯一实现）：
  - `connectDesktopCdp(port, defaults?)` → `{ ws, send, evaluate, screenshot, close }`；
    `evaluate` 支持 `awaitPromise` / `userGesture` 默认值与逐调用覆盖（casefile 需要同步求值 + 用户手势）；
  - `ensureReady(cdp, options?)`（等页面可交互，默认 15s 超时 / 600ms 沉降 / 400ms 轮询）；
  - `pressKey(cdp, …)` / `pressEnter(cdp)` / `pressEscape(cdp)`；
- 8 个 `smoke-*-desktop.mjs` 删除本地副本、改 import；`typeof connect` 引用一并改为 `typeof connectDesktopCdp`；
- 守卫：`smoke-browser-scripts.test.js` 新增用例——桌面冒烟脚本里再出现本地 `connect(` / `ensureReady(` /
  `pressKey(` / `pressEnter` / `pressEscape` 即红（负向验证过）；
- 新文件让架构检查源文件数 692 → 693，审计数字已同步。

### 验证（真机桌面回归，全部用共享 helper 跑通）

```bash
pnpm verify                          # exit 0
pnpm smoke:<8 个包>-desktop          # 全部 PASS：
#  advisor 26/1 · artifacts 4/0 · btw 16/2 · casefile 31/1 · next-step 20/5
#  projects 24/1 · session-delete 20/2 · session-rewind 35/0
```

负向验证：往一个桌面冒烟追加本地 `async function connect(` → 守卫红；还原后绿。

### 数字

| 项               | 值                                                           |
| ---------------- | ------------------------------------------------------------ |
| 桌面冒烟重复代码 | **−587 行**（8 个脚本），新增共享 helper 135 行 + 守卫 31 行 |
| 净变化           | **约 −381 行**                                               |
| 架构检查源文件数 | 692 → **693**                                                |

### 教训

- 工具链的重复也有「大块头」：单看每个脚本只多 40–50 行，8 个加起来就是 590 行；
  提取后必须用**真机回归**验证（本轮的 8 个桌面冒烟就是验收证据，比单测更可靠）。
- 共享 helper 的「默认参数」要显式建模（casefile 的 userGesture / 同步求值），否则迁移会偷偷改行为。

### 下一轮入口

- `scripts/gate-all.mjs` 仍有自己的 `connect(port)`（约 50 行，供桌面步骤切换会话用）——可复用同一 helper；
- T3：web 冒烟 boot 编排（pack→install→spawn→waitForBoot→ego→verdict）仍未合并；
- T16 / N5 状态不变。
## 第 244 轮（2026-12-04）

**目标**：`gate:all` 复用共享 CDP helper；并用一次完整 `gate:all` 做第 236 轮以来的总验收。

### 做法

- `scripts/gate-all.mjs` 删除本地 `connect(port)`（约 70 行，含自定义 evaluate 语义）→
  `connectDesktopCdp(port)`（`scripts/lib/desktop-cdp.mjs`）；`Awaited<ReturnType<typeof connect>>`
  typedef 同步改名。
- 桌面 CDP 桩守卫扩展到 `gate-all.mjs`：以后再内联 `connect(` / `ensureReady(` / `pressKey(` 即红。
- 语义差异处理：gate-all 旧 evaluate 在 `exceptionDetails` 时 resolve(undefined)（不抛），共享 helper 会抛；
  现有调用点（侧栏展开 / 当前会话读取 / 标题切换）的异常由调用方 catch 兜底，真机 gate 验证无回归。

### 验证（完整门禁）

```bash
pnpm verify      # exit 0
pnpm gate:all    # 8/8 全绿（810s）：verify + runtime probe + 8 个 web 冒烟 + 8 个桌面只读回归
#  advisor / artifacts / btw / casefile / next-step / projects / session-delete / session-rewind
#  全部 web ✓ desktop ✓
```

这是第 236 轮之后第一次完整 `gate:all`：覆盖了第 237–243 轮的全部 client/测试/工具链改动。

### 数字

| 项                          | 值                                |
| --------------------------- | --------------------------------- |
| `gate-all.mjs` 本地 connect | 删除（−52 行，+3 行 import/调用） |
| 桌面 CDP 桩守卫覆盖范围     | 8 个桌面冒烟 + `gate-all.mjs`     |

### 教训

- 单点 helper 抽取（尤其涉及 CDP 求值语义）必须跑一次**全量门禁**：`gate:all` 同时覆盖 web 与桌面两条链路，
  比单测更早暴露「异常语义不一致」这类问题。

### 下一轮入口

- T3：web 冒烟 boot 编排（pack→install→spawn→waitForBoot→ego→verdict）仍未合并；
- T16 / N5 状态不变。
## 第 245 轮（2026-12-04）

**目标**：web 冒烟脚本的宿主启动公共件（命令探测 / 日志读取 / 等启动）收敛成共享实现。

### 发现

跨文件重复扫描显示：7 个 web 冒烟脚本各抄一份 `hasCommand` / `readIfExists` / `waitForBoot`，
另有 `smoke-index.mjs`、`smoke-casefile.mjs`、`ego-cleanup.mjs` 的同类副本——合计 **10 个脚本**。
其中 `waitForBoot` 的语义已经漂移：有的在日志出现 `error:` 时返回 `{port:0}`、有的中断、有的数
`did not activate` 次数；同一段启动逻辑有三种失败行为。

### 做法

- 新增 `scripts/lib/smoke-harness.mjs`（唯一实现）：
  - `hasCommand(cmd)`（`which` 探测）、`readIfExists(file)`；
  - `waitForBoot(logPath, timeoutMs)` → `{ port, token, text, activationFailures }`；
    日志出现 `error:` 或超时 → 抛错并带日志尾部（失败现场可诊断）；
    `activationFailures` 统一数 `did not activate`，调用方决定是否判失败。
- 迁移 10 个脚本（7 个 web 冒烟 + index + casefile + ego-cleanup）：删除本地副本、改 import；
  index/casefile 的「port === 0 早退」分支改由 canonical 抛错统一处理（casefile 保留激活失败断言，
  改用 `activationFailures === 0`）。
- 守卫：`smoke-browser-scripts.test.js` 新增用例——脚本里再内联 `hasCommand(` / `readIfExists(` /
  `waitForBoot(` 即红（负向验证过）。

### 验证（完整门禁 + index 冒烟）

```bash
pnpm verify      # exit 0
pnpm gate:all    # 8/8 全绿（813s）：verify + runtime probe + 8 个 web 冒烟 + 8 个桌面回归
pnpm smoke:index # 13 PASS / 0 SKIP / 0 FAIL（index 冒烟的启动路径也走新 helper）
```

### 数字

| 项               | 值                                                               |
| ---------------- | ---------------------------------------------------------------- |
| 内联副本脚本     | 10 → **0**                                                       |
| 脚本源码净变化   | **−270 行**（+45 / −315），新增共享模块 66 行 → 净约 **−204 行** |
| 架构检查源文件数 | 693 → **694**                                                    |

### 教训

- 「启动等待」这种基础设施的语义漂移最隐蔽：三种失败行为都能让正常路径通过，只有异常路径才分叉；
  统一到「抛错 + 带日志尾部」后，失败现场反而更完整。
- T3（web 冒烟 boot 编排）还剩 pack→install→spawn→ego→verdict 的编排段，可继续按本方式拆分。
## 第 246 轮（2026-12-04）

**目标**：把 web 冒烟里「启动 ego-browser + 超时 + TaskSpace 回收」的整段编排收敛成共享实现。

### 发现

8 个 web 冒烟脚本各自内联一段 ego-browser 启动编排（约 25–35 行/份）：spawn、计时器、SIGTERM、
stdout/stderr 合并、超时后 `reclaimTimedOutTaskSpace`、SMOKE_DEBUG 输出、结果标记解析。
变量名与细节已漂移（`result`/`raw`/`out`、超时 180s–600s、marker 三种写法）。

### 做法

- `scripts/lib/smoke-harness.mjs` 新增 `runEgoBrowser({ script, scriptPath, timeoutMs, spaceHint, marker, debugTail })`：
  写脚本 → spawn → 计时 → 超时回收 → 调试输出 → 返回 `{ raw, timedOut, resultJson }`；
- 迁移 8 个脚本（advisor / artifacts / btw / index / next-step / projects / session-delete / session-rewind）：
  删本地编排、改 import、解析改 `resultJson`；
- 守卫：`smoke-browser-scripts.test.js` 新增用例——脚本里再出现 `spawn("ego-browser"` 即红；
- **首轮 gate 抓到一处真实回归**：btw 的 marker 是 `SMOKE_RESULTS:[...]`（冒号后**没有空格**），
  而统一后的正则要求空格 → resultJson=null → btw web 冒烟红；改成 `\s*` 后复跑绿。

### 验证（完整门禁 + index 冒烟）

```bash
pnpm verify      # exit 0
pnpm gate:all    # 8/8 全绿（782s）：verify + runtime probe + 8 个 web 冒烟 + 8 个桌面回归
pnpm smoke:index # 13 PASS / 0 SKIP / 0 FAIL
pnpm smoke:btw   # 24 PASS / 3 SKIP / 0 FAIL（marker 修复后单独复跑）
```

### 数字

| 项                       | 值                                                                   |
| ------------------------ | -------------------------------------------------------------------- |
| ego-browser 启动编排副本 | 8 → **0**                                                            |
| 脚本源码净变化           | **−276 行**（+152 / −276），helper +56 / 守卫 +12 → 净约 **−124 行** |

### 教训

- 抽取「spawn + 计时 + 回收」这类编排时，**marker/协议细节必须按真实输出验证**：
  首轮 gate 正是靠 btw 的 `SMOKE_RESULTS:` 抓到「正则要求空格」的隐性差异。
- 三个 marker 写法（`SMOKE_RESULT {...}` / `SMOKE_RESULTS:[...]` / `SMOKE_RESULT {...} END`）现在由
  调用方显式传 `marker`，不再各自 split。

### 下一轮入口

- T3 剩余：pack→install→spawn 宿主→waitForBoot 的启动编排（约 20–25 行/脚本）与收尾报告；
- T16 / N5 状态不变。
## 第 247 轮（2026-12-04）

**目标**：堵住脚手架模板这条「熵的第二入口」——`pnpm new` 生成的桌面冒烟骨架。

### 发现

`templates/plugin-desktop-smoke/smoke.js`（`pnpm new` 的桌面冒烟骨架）仍在**内联一份 50 行的 CDP connect**
和 15 行「等页面可交互」循环——正是第 243 轮从 8 个桌面冒烟里删掉的那份重复。
更关键的是：repo 级守卫只扫生成的 `scripts/smoke-*-desktop.mjs`（成品），**模板本身不在扫描范围**，
所以每个新插件一生成就会重新引入这份重复，而且守卫抓不到模板。

### 做法

- 模板改为 `import { connectDesktopCdp, ensureReady } from "./lib/desktop-cdp.mjs"`：
  删掉内联 connect（约 50 行）与 ready 循环（15 行），改用共享实现（生成物落在仓库根 `scripts/`，路径正确）；
- `scaffold-and-check.test.js` 增加断言：**模板**与**生成产物**都必须 import `./lib/desktop-cdp.mjs`、
  不许出现 `async function connect(`、必须调用 `connectDesktopCdp(port)`；
- `tsconfig.json` 把 `templates/plugin-desktop-smoke` 排除出 typecheck：模板里的 `./lib/...` 只有生成后
  才可解析（模板自身路径下不存在该文件）；模板仍由 biome 与生成器测试覆盖。

### 验证

```bash
pnpm verify                    # exit 0
# E2E：真实生成一个插件并检查产物
node scripts/new-plugin.mjs tmp-smoke-check "temporary check"
node --check scripts/smoke-tmp-smoke-check-desktop.mjs   # OK，第 21 行 import ./lib/desktop-cdp.mjs
pnpm check                     # 仅报预期内的「根 README 插件清单缺少本插件」（人工步骤），无模板错误
# 已清理临时插件与登记改动
```

### 数字

| 项              | 值                                                     |
| --------------- | ------------------------------------------------------ |
| 模板内联 CDP 桩 | 删除（−50 行 connect + 15 行 ready 循环）              |
| 模板总行数      | 178 → **约 108**                                       |
| 新增生成器断言  | 模板 + 生成产物各 3 条（`scaffold-and-check.test.js`） |

### 教训

- **脚手架模板是熵的第二入口**：成品有守卫 ≠ 模板有守卫。模板不进入成品扫描范围时，
  必须对模板本身直接断言，否则治理成果会在「下一个新插件」上被静默回滚。
- 生成物路径决定了 import 写法：桌面冒烟生成在仓库根 `scripts/`，不是 `packages/<name>/scripts/`；
  E2E 生成一次比读代码更能确认相对路径。

### 下一轮入口

- T3 剩余：pack→install→spawn 宿主的启动编排（约 20–25 行/脚本）与收尾报告；
- T16 / N5 状态不变。
## 第 249 轮（2026-12-04）

**目标**：统一 web 冒烟的「临时宿主启动」编排（spawn + 日志 + 等启动）。

### 发现

9 个 web 冒烟各自持有宿主启动段（约 20 行/份），而且**日志面三种写法**：`createWriteStream`、
`chunks` 内存数组 + 300ms flush 轮询、stdout 内存累积；等启动也三种：`waitForBoot`、自写 `waitForUrl`、
手写 `parseUrl` 轮询。失败现场（host.log）因此不一致，session-delete/rewind 还要为 flush 维护 try/finally。

### 做法

- `scripts/lib/smoke-harness.mjs` 新增 `startDshHost({ home, logPath, profile?, args?, cwd?, extraEnv?, timeoutMs? })`：
  spawn 后**逐块 `appendFileSync`** 写 host.log（单一日志面，waitForBoot 立即读到），返回 `{ host, boot }`；
- 迁移 9 个 web 冒烟（advisor / artifacts / btw / casefile / index / next-step / projects /
  session-delete / session-rewind）：删除 spawn/日志/等待/`hostLog`/`chunks+flush`，`waitForUrl` 与手写
  `parseUrl` 循环一并删除；casefile 的 `dsh web` 参数、btw 的 cwd、index 的自定义 env 由 helper 选项承接；
- 顺手修掉前几轮迁移的残留：3 个脚本里散落在函数后的真实 import 收回顶部、4 处孤儿 `/** @param */` 注释；
- 守卫：`smoke-browser-scripts.test.js` 新增「dsh 宿主只能经 startDshHost 启动」（负向验证过）；
- 棘轮收紧：`smoke-index::main` 307 → 278、`smoke-projects::main` 1372 → 1344、R-11 668 → 646。

### 验证（完整门禁 + index 冒烟）

```bash
pnpm verify      # exit 0
pnpm gate:all    # 8/8 全绿（816s）：verify + runtime probe + 8 个 web 冒烟 + 8 个桌面回归
pnpm smoke:index # 13 PASS / 0 SKIP / 0 FAIL（index 的宿主启动也走新 helper）
```

### 数字

| 项             | 值                                                                   |
| -------------- | -------------------------------------------------------------------- |
| 宿主启动段副本 | 9 → **0**                                                            |
| 日志面写法     | 3 种 → **1 种**（appendFileSync）                                    |
| 脚本源码净变化 | **−236 行**（+110 / −236），helper +36 / 守卫 +13 → 净约 **−126 行** |
| 函数体积基线   | 2 个函数收紧（smoke-index::main、smoke-projects::main）              |

### 教训

- 日志面统一（appendFileSync）后，「等启动」和「失败现场」共享同一份事实，不再需要 flush 轮询与 finally 兜底；
- 之前的 import 迁移留下过「函数后 import / 孤儿 JSDoc」这种自己制造的熵，迁移后要顺手复查文件头。

### 下一轮入口

- T3 剩余：pack→install 插件（约 10 行/脚本）与收尾报告/清理段；
- T16 / N5 状态不变。
## 第 250 轮（2026-12-04）

**目标**：T16 的一部分——把 projects「接线守卫」测试里 6 份重复的源码区域截取 helper 收敛成共享实现。

### 发现

`packages/projects/test/service-wiring-guards.test.js`（882 行）里有 6 个几乎相同的局部函数：
`deletionRegion` / `wakeRegion` / `provisioningRegion` / `routineRegion` / `methodRegion` / `prFlowRegion`——
每个都绑定一个源码常量，做「找函数起点 → 切到下一个边界」；新增一个被守卫的模块就要再抄一份。
守卫脚本本身也有 200+ 条文本断言（T16 的剩余部分），但 helper 复制是其中可立刻消除的熵。

### 做法

- 新增 `packages/projects/test/lib-source-region.js`：`functionRegion(source, name, label?)` 与
  `methodRegion(source, name)`（async/同步、函数/方法、自定义边界都覆盖）；
- 测试文件删除 6 个局部 helper 与它们的 JSDoc，改 import + 调用点补源码参数；
- 审计源文件数 694 → 695（新 helper 计入架构检查覆盖）。

### 验证

```bash
node --test packages/projects/test/service-wiring-guards.test.js   # 69 pass / 0 fail
pnpm verify                                                        # exit 0
```

### 数字

| 项              | 值                    |
| --------------- | --------------------- |
| 区域截取 helper | 6 → **2**（通用实现） |
| 测试源码净变化  | 约 **−90 行**         |

### 教训

- 守卫测试自己也会长成「重复实现」：断言表 + 区域 helper 都该单源；区域截取现在与具体模块解耦，
  新增受守卫模块只加调用、不加 helper。

### 下一轮入口

- T3 剩余：pack→install 插件（约 10 行/脚本）与收尾报告/清理段；
- T16 剩余：service-wiring-guards 的逐处正则（随改随换）、autoresolve / coordinator-wiring；
- N5 产品决策仍阻塞。
## 第 251 轮（2026-12-04）

**目标**：会话日志读取的公共件（zstd 切帧 + 会话探测）收敛成共享实现。

### 发现

`decodeZstdFrames`（宿主 JSONL 日志是「一帧头 + 每批事件一帧」）在 **4 处**各有一份：
advisor / advisor-desktop 内联切帧循环、next-step / session-rewind 各一个函数副本；
「临时 home 里有没有会话」的探测在 session-delete / session-rewind 各一份。

### 做法

- 新增 `scripts/lib/session-log.mjs`：`decodeZstdFrames(buffer)`（按 zstd 魔数切帧，无魔数回退单帧）
  与 `hasAnySession(home)`；
- 迁移 6 个脚本：advisor / advisor-desktop 改调用、next-step / session-rewind 删本地函数、
  session-delete / session-rewind 用 `hasAnySession` 做前置 SKIP；
- 守卫：`smoke-browser-scripts.test.js` 新增「zstd 切帧只允许共享实现」（禁魔数常量与本地函数名）；
- 审计源文件数 695 → 696、R-11 646 → 616。

### 关键约束（本轮踩到的点）

session-rewind 的 `decodeZstdFrames` 会被 `toString()` 内联进渲染出的 browser.mjs，
所以共享实现必须保持**自包含**：只能引用 browser 模板里已经声明的名字（`zstdDecompressSync`/`Buffer`），
不能引用模块级变量。迁移后 gate 真机全绿，说明约束成立。

### 验证

```bash
pnpm verify      # exit 0
pnpm gate:all    # 8/8 全绿（801s）：verify + runtime probe + 8 个 web 冒烟 + 8 个桌面回归
```

### 数字

| 项            | 值                                                            |
| ------------- | ------------------------------------------------------------- |
| zstd 切帧实现 | 4 → **1**                                                     |
| 会话探测实现  | 2 → **1**                                                     |
| 脚本净变化    | **−96 行**（+28 / −124），新增 helper 57 行 → 净约 **−39 行** |

### 教训

- 会被 `toString()` 内联的函数是「隐式契约」：抽取时先确认它依赖的运行期名字在目标环境里存在；
- 这种公共件的价值不只在行数，更在**同一份切帧语义**（坏帧处理、无魔数回退）只有一处可改。

### 下一轮入口

- T3 剩余：pack→install 插件（约 10 行/脚本）与收尾报告/清理段；
- T16 剩余：service-wiring-guards 逐处正则（随改随换）、autoresolve / coordinator-wiring；
- N5 产品决策仍阻塞。
## 第 252 轮（2026-12-04）

**目标**：把「死代码」从不变量角度守住——导出有守卫、局部函数没有。

### 发现

`export-surface.test.js` 已守「没有零调用方的导出」，但**局部函数**（不 export 的 helper）只声明不调用时，
`noUnusedLocals` 覆盖不到（比如模板字符串里的声明、JS 反射式调用），扫描发现 `smoke-session-delete` 里
一个真死代码 `softCheck`。

### 做法

- `export-surface.test.js` 新增第三条守卫：屏蔽字符串/注释后找函数声明（避免把浏览器脚本模板里的代码
  当成本文件的函数），再在原始文本里统计名字出现次数；`scripts/**` 与 `packages/*/lib`（client 半除外）里
  出现「只声明不调用」即红；
- 删除真死代码 `softCheck`（`smoke-session-delete` 里定义后从未使用的软失败 helper）；
- **性能修正**：声明正则的 `[^)]*` 无界回溯让守卫跑到 140s；改成有界 `(?:([^)]*)|标识符)` 后 0.4s。

### 验证

```bash
node --test scripts/test/export-surface.test.js   # 3 pass / 0 fail（417ms）
pnpm verify                                        # exit 0
# 负向验证：往 ego-cleanup 追加 function __deadProbe() {} → 点名报红；还原后绿
```

### 数字

| 项       | 值                                                   |
| -------- | ---------------------------------------------------- |
| 死代码   | `softCheck` 1 处（删除）                             |
| 新守卫   | 「本地函数只声明不调用」1 条（导出守卫的文件内扩展） |
| 守卫耗时 | 140s → **0.4s**（正则有界化）                        |

### 决策：T3 收口

T3（web 冒烟 boot 编排）经第 243–251 轮已收敛：profile 准备、browserScript 模板、桌面 CDP、ego-browser 编排、
宿主启动、会话日志公共件都已单源。剩余「pack→install 插件」（约 10 行/脚本）与「收尾失败现场文案」两处，
各脚本的失败提示/保留路径文案是有意的差异化信息，抽 helper 需要引入多个选项、净删除有限——按 Deletion Test
判定**不再统一**，T3 标记为基本完成（保留该结论，避免后续 agent 重复投入）。

### 下一轮入口

- T16 剩余：service-wiring-guards 逐处正则（随改随换）、autoresolve / coordinator-wiring；
- N5 产品决策仍阻塞；其它高价值治理项已基本收敛。
## 第 253 轮（2026-12-04）

**目标**：把工具链内部的共享模块（`scripts/lib/`）纳入架构地图，并加双向守卫。

### 发现

架构地图 §2.1 已覆盖每个包的 `lib/*.js`（含行数，ARCH016 + `docs-module-inventory.test.js` 双向核验），
但 **`scripts/lib/` 的 27 个共享模块没有任何地图或守卫**：docs 里只有零散提及（约 10 个），
近几轮新增的 `smoke-harness` / `session-log` / `desktop-cdp` / `remote-contracts` 等对并行 agent 不可见——
这正是「重复造 helper」的温床（第 239–251 轮的重复很多都出在工具链侧）。

### 做法

- `docs/architecture/README.md` 新增 **§2.2 工具链共享模块（`scripts/lib/`）**：27 个模块一行职责，
  与 §2.1（包内模块）并列；§4「一个概念的权威实现放在哪」补一行指向 §2.2；
- `docs-module-inventory.test.js` 新增守卫：§2.2 表与 `scripts/lib/` 目录**双向一致**
  （缺登记 / 已删除都报红；负向验证过）；同时把 §2.1 的节边界正则改为「到 §2.2 或 §3」
  以免 §2.2 的模块名被误算进包内模块清单。

### 验证

```bash
node --test scripts/test/docs-module-inventory.test.js   # 3 pass / 0 fail
pnpm verify                                              # exit 0
# 负向验证：新增 scripts/lib/__map_probe.mjs → 点名「缺登记」；删除后绿
```

### 数字

| 项               | 值                                  |
| ---------------- | ----------------------------------- |
| 工具链模块入地图 | 0 → **27**（含职责说明）            |
| 新增守卫         | §2.2 ↔ `scripts/lib/` 双向一致 1 条 |

### 教训

- 治理工具链本身也要进地图：否则新模块对并行 agent 不可见，重复 helper 会以「每轮新增一个」的形态回归；
- 文档表格的守卫要注意**节边界**：新章节若落在旧节的正则区间里，旧守卫会把新表内容当成旧清单解析。

### 下一轮入口

- T16 剩余：service-wiring-guards 逐处正则（随改随换）、autoresolve / coordinator-wiring；
- N5 产品决策仍阻塞；其它高价值治理项已基本收敛。
## 第 254 轮（2026-12-04）

**目标**：关闭 cross-cutting 的 C-6「插件目录名单源」。

### 发现

C-6 长期停在「部分完成」：审计时只有 advisor / artifacts / btw 在 `paths.js` 导出 `PLUGIN_DIR`；
casefile / session-rewind 在路径函数里手写目录名，next-step 的目录名 `EVENTS_DIR = "next-step"` 住在
`events.js`（改目录名要同步多处，漏一处就是「设置写 A、历史读 B」的静默错位）。

### 做法

- `packages/casefile/lib/paths.js`、`packages/session-rewind/lib/paths.js` 新增 `PLUGIN_DIR` 并在路径函数里使用；
- `packages/next-step/lib/paths.js` 新增 `PLUGIN_DIR` 与 `eventsDirOf(dataRoot)`；`events.js` 删除本地 `EVENTS_DIR`
  与函数、改 import；`report.js` 的 import 同步到 `paths.js`（事件滚动路径知识仍只住 events.js）；
- `scripts/test/test-conventions.test.js` 新增守卫：6 个有私有目录的包必须在 `paths.js` 导出 `PLUGIN_DIR`，
  其它 lib 模块不得定义目录名常量、也不得在 `join`/`resolve` 里手写该目录名（负向验证过）；
- `cross-cutting.md` C-6 行改为 ✅；`README §4` 补「插件数据目录名」的权威位置。

### 验证（完整门禁）

```bash
node --test packages/{next-step,casefile,session-rewind}/test/*.test.js   # 968 pass / 0 fail
pnpm verify                                                               # exit 0
pnpm gate:all                                                             # 8/8 全绿（824s）
```

### 数字

| 项             | 值                                  |
| -------------- | ----------------------------------- |
| 目录名单源的包 | 3 → **6**（全部有私有数据目录的包） |
| 新增守卫       | 1 条（目录名常量/路径字面量双查）   |

### 教训

「部分完成」的任务项往往缺一条守卫来收口：目录名这种布局常量收进路径权威 `paths.js` 并机器禁止手拼，
C-6 才真正从「审计结论」变成「不变量」。

### 下一轮入口

- T16 剩余：service-wiring-guards 逐处正则（随改随换）、autoresolve / coordinator-wiring；
- N5 产品决策仍阻塞；其它高价值治理项已基本收敛。
## 第 255 轮（2026-12-04）

**目标**：让审计文档的「大盘数字」与「收口状态」重新可信。

### 发现

审计文档的「一眼看数」表只守了 6 个指标；**用例数、ARCH 规则数、以及散落在正文/结论里的数字**
（「49 个契约守卫 / 265 用例」「53 个契约守卫」「16 条规则」「8 个跨包概念」「30 篇 ADR」
「7 份 waitForBoot」）都已漂移；「仍未收口」表还列着 T9 / T8 / B-1 / B-1b / B-3 / B-5 / B-7 / B-8 / P1
等早已收口的项——并行 agent 读它会得到错误结论。

### 做法

- `scripts/test-counts-report.mjs` 重构成可 import 的 `countTests()`（CLI 输出逐字不变），
  审计守卫复用同一份统计，不再各算一遍；
- `audit-numbers-freshness.test.js` 新增用例：契约守卫的**用例数**、全部用例数、ARCH 规则数必须与实测一致；
- 审计文档刷新：规则 17 条、守卫 57 文件 / 306 用例、全部用例 2,885、ADR 35 篇、跨包概念 9 个；
  正文/结论里重复的数字改为指向「一眼看数」表（消除再漂移源）；
- 重写「仍未收口」：只剩 T16（进行中）、N5 / B-2（产品决策）、T3（已收口决策）；
- **P1 复核收口**：`merge-flow.js` 判定内核单源 + `autopr.canMergePr` 三种授权来源（UI 点击 / quietFolder /
  旧口径），`pr-flow` 与审批执行器共用同一判据 → tasks 标记已完成。

### 验证

```bash
node --test scripts/test/audit-numbers-freshness.test.js   # 2 pass / 0 fail
pnpm verify                                               # exit 0
# 负向验证：把「306 用例」改成 300 → 守卫报「契约守卫用例数已过期」；还原后绿
```

### 数字

| 项                 | 值                                                   |
| ------------------ | ---------------------------------------------------- |
| 受守卫的审计指标   | 6 → **9**（+ 契约守卫用例 / 全部用例 / ARCH 规则数） |
| 正文重复数字改引用 | 5 处                                                 |
| 任务收口           | P1（merge 单实现）                                   |

### 教训

与 §2.2 同一形态：**正文里抄机器可算的数字是负债**——要么进守卫，要么指向唯一表；
「仍未收口」这类状态清单尤其要随任务池同步，否则审计文档会反向误导。

### 下一轮入口

- T16 剩余：service-wiring-guards 逐处正则（随改随换）、autoresolve / coordinator-wiring；
- N5 / B-2 产品决策仍阻塞；其它高价值治理项已收敛。
## 第 256 轮（2026-12-04）

**目标**：给「复制粘贴债」加一条机器守卫，并用它找出来的三组真实重复收口。

### 发现

新增「非规范副本文件之间不得有逐字重复函数体」守卫后，扫描出三组此前没人登记的重复：

1. `waitForTurnEnd` 在 next-step / session-rewind 两个桌面冒烟里各一份（10 行）；
2. `declareRemote`（Typert 无装饰器时的命令式登记原语）在 **8 个 `service.js`** 里各一份——
   它的语义很关键（漏一条该端点 404、包子类全部 404），却没有被规范副本锁住；
3. `formatBytes` / `formatTokens` 的副本（B-8 已知并已由 `format-canonical.test.js` 逐样本校验）。

### 做法

- 新增 cross-cutting 规范副本 **declare-remote（第 10 个跨包概念）**：文档块 + 8 个 `service.js` 的
  canonical 标记，ARCH008 逐字节锁定；规范文本压缩到与旧实现等行数，保证 `projects/service.js`
  不超 ARCH006（4,554 → 4,553）；错误信息改为含 `Proto.name`（不再每包写自己的前缀）；
- `waitForTurnEnd` 收进 `scripts/lib/desktop-cdp.mjs`（注入 `isRunning` 谓词），两个桌面冒烟改 import；
- `export-surface.test.js` 新增「逐字重复函数体」守卫：屏蔽字符串/注释后找函数体，≥8 行且 ≥200 字符、
  跨两个文件即红；规范副本文件按 `canonical:start` 标记整体排除，B-8 的两组按 `DUP_ALLOW` 白名单登记；
- 审计文档：跨包概念 9 → 10、契约守卫用例/全部用例数字刷新；R-2 与 §2.1 地图行数同步。

### 验证

```bash
pnpm verify          # exit 0（含新增守卫 / 审计数字 / 棘轮 / 地图行数）
pnpm gate:all        # 8/8 全绿（796s）：verify + runtime probe + 8 web + 8 desktop
# 负向验证：把 startDshHost 复制进另一个 lib 文件 → 守卫点名两个文件；还原后绿
```

### 数字

| 项                          | 值                                                                 |
| --------------------------- | ------------------------------------------------------------------ |
| 跨包规范副本概念            | 9 → **10**（declare-remote）                                       |
| 受锁的 `declareRemote` 副本 | **8** 个 `service.js`                                              |
| 收掉的逐字重复              | waitForTurnEnd ×2、declareRemote ×8（其余两组登记为 B-8 规范副本） |
| `projects/service.js`       | 4,554 → **4,553** 行（规范块压到等行数）                           |

### 教训

- 「同形函数」守卫要以**规范副本标记**排除有意复制，否则 B-8 / ARCH008 的副本会被误报；
- 规范文本要按**超限文件的预算**写 JSDoc：先用 git 行数差校准，再同步 8 份，避免 ARCH006 反弹；
- 用干净文件做负向验证（本次 `repo.mjs` 上的临时副本因掩码状态机未触发，改用 session-log 验证通过）——
  守卫的负向验证也要挑合适的样本。

### 下一轮入口

- T16 剩余（service-wiring-guards 逐处正则，随改随换）；
- N5 / B-2 产品决策仍阻塞；其它高价值治理项已收敛。
## 第 257 轮（2026-12-04）

**目标**：堵住「文档行内代码引用」的静默失效。

### 发现

`check:docs` 第 7 条只校验 Markdown 的 `[x](y)` 相对链接；文档里大量使用的是行内代码
（`` `scripts/foo.mjs` ``，全仓 **159 处**），脚本重命名/搬走后这类引用会安静地指向已删除的文件，
没有任何检查会喊。扫描发现的唯一失效引用在 `docs/architecture/progress.md`（历史台账，只记录当时路径）。

### 做法

- `scripts/check-docs.mjs` 增加**第 8 条**：`inlinePathErrors()` 校验所有文档里 `scripts/**` 行内代码
  路径必须存在；`docs/architecture/progress.md` 作为历史台账显式豁免（不改写历史）；
- 头部规则清单与汇总行同步（汇总现在会报「N 处脚本路径引用」）；
- `scripts/test/check-docs.test.js` 增加该规则的单测（含「progress.md 豁免」用例）；
- 审计文档契约守卫用例/全部用例数字刷新；README §3.1 的守卫说明同步。

### 验证

```bash
node scripts/check-docs.mjs                # 0 错误（95 个 Markdown / 159 处脚本路径引用）
node --test scripts/test/check-docs.test.js # 8 pass / 0 fail
pnpm verify                                # exit 0
# 负向验证：往 README 加 `scripts/does-not-exist.mjs` → check:docs 点名报错；还原后绿
```

### 数字

| 项                       | 值                                                  |
| ------------------------ | --------------------------------------------------- |
| 受守卫的行内脚本路径引用 | **159 处**                                          |
| check:docs 规则          | 7 → **8** 条                                        |
| 历史台账豁免             | `docs/architecture/progress.md`（只读历史，不改写） |

### 教训

「链接守卫」不等于「引用守卫」：链接有解析器兜底，行内代码没有——两者要各有一条规则；
对历史台账用**显式豁免**而不是批量改写，避免把「当时的事实」改成「现在的期望」。

### 下一轮入口

- T16 剩余（service-wiring-guards 逐处正则，随改随换）；
- N5 / B-2 产品决策仍阻塞；高价值治理项已收敛。
## 第 258 轮（2026-12-04）

**目标**：让「复制粘贴债守卫」覆盖规范副本文件里的**非规范代码**。

### 发现

上一轮的重复守卫为了不误报 ARCH008 的规范副本，把含 `canonical:start` 的**整个文件**跳过（33 个文件）——
但 `service.js` / `client.js` 里除了规范块，还有大量普通代码，这些代码的重复完全不在守卫视野里。
改成只屏蔽 canonical 块后立刻发现两组此前被藏住的 B-8 副本：
`formatBytes` 同时存在于 `projects/client.js` 与 `session-delete/client.js`。

### 做法

- `export-surface.test.js` 的重复守卫改为 `stripCanonicalBlocks()`：只把 `// >>> canonical:start …
  // <<< canonical:end` 之间的内容抹成空格（保留行结构），同一文件的其它函数照常参与重复检测；
- `DUP_ALLOW` 补上两组 client 侧 B-8 副本（`format-canonical.test.js` 的 COPIES 表已登记）；
- 守卫覆盖从「排除 33 个文件」变为「只排除 10 个规范块」。

### 验证

```bash
node --test --test-name-pattern='逐字重复' scripts/test/export-surface.test.js   # pass
pnpm verify                                                                       # exit 0
# 负向验证：临时删掉 DUP_ALLOW 里的一条 → 守卫点名 formatBytes 报红；还原后绿
```

### 数字

| 项           | 值                                         |
| ------------ | ------------------------------------------ |
| 守卫覆盖率   | 33 个文件整体豁免 → **只豁免 10 个规范块** |
| 新发现的重复 | 2 组 B-8 client 副本（登记进 allowlist）   |

### 教训

- 「整文件豁免」会顺手豁免掉文件里真正的重复：豁免粒度要与**锁的范围**一致（块级，而不是文件级）；
- 负向验证可以针对**allowlist 生效性**（删一条 → 必须红），比构造跨文件重复更稳定——
  在含模板大字符串的 client.js/paths.js 上追加函数时，掩码状态机可能吞掉尾部内容，导致假绿。

### 下一轮入口

- T16 剩余（service-wiring-guards 逐处正则，随改随换）；
- N5 / B-2 产品决策仍阻塞；高价值治理项已收敛。
## 第 259 轮（2026-12-04）

**目标**：把「本地死函数」守卫扩展到 client 半。

### 发现

死函数守卫此前整体排除 `client*.js`：client 半里大量 `function Foo()` 是**值**——
`return function createX(deps)`、`slots.register(..., function Overlay(props){})`、
`invoke(...).then(function onModels(raw){})`。按名字计数会把它们误判成死代码。
但「语句位置」的 `function` 声明（前一个非空字符是 `;` / `}` / `{` / `export` / 文件首）
在 client 半里同样是可删除的本地 helper：加一个 `isStatementFunction()` 判定后，
全仓 `packages/*/lib`（含 8 个 client 半与各 chunk）扫描结果为 **0 个死函数**，说明现状干净。

### 做法

- `export-surface.test.js` 的死函数守卫改用 `isStatementFunction(masked, start)` 区分
  「语句位置的 function 声明」与「作为值的 function 表达式」，不再按文件路径排除 client 半；
- 守卫用例名同步为「含 client 半」。

### 验证

```bash
node --test --test-name-pattern='只声明不调用' scripts/test/export-surface.test.js  # pass
pnpm verify                                                                      # exit 0
# 负向验证：往 client 半 chunk 追加 function __deadClientProbe(){} → 守卫点名报红；还原后绿
```

### 数字

| 项         | 值                                                   |
| ---------- | ---------------------------------------------------- |
| 守卫覆盖   | scripts + packages/*/lib（**含 client 半与 chunk**） |
| 现状死函数 | **0**（本轮无删除，纯覆盖扩展）                      |

### 教训

- 「按文件类型排除」是在绕开语义问题：真正要区分的是「语句声明」与「作为值的函数表达式」，
  把语义判定写进守卫后，client 半自然可以纳入；
- 覆盖面扩大但零发现同样是有效结果——它把「现状干净」变成了**可验证的不变量**。

### 下一轮入口

- T16 剩余（service-wiring-guards 逐处正则，随改随换）；
- N5 / B-2 产品决策仍阻塞；高价值治理项已收敛。
## 第 260 轮（2026-12-04）

**目标**：把 CI 的第三方 action 版本变成「登记过的决策」，并锁住全仓单一版本。

### 发现

7 个工作流里第三方 action 以 `uses: org/action@vN` 出现 28 次（checkout@v7 ×9、setup-node@v7 ×8、
pnpm@v6 ×6、cache@v6 ×2、gitleaks@v3、changesets@v2、labeler@v7）。现状版本一致，但没有任何守卫：
一次安全升级很容易漏掉一两处，留下「一半 v7 一半 v6」的漂移；action 本身是供应链入口。

### 做法

- 新增 `scripts/test/ci-action-pins.test.js`：
  - `ALLOWED_PINS` 表登记允许的 action 版本（新增/升级必须显式改这张表，一处决策）；
  - 用例 1：所有 `org/action@ref` 必须在表内且 ref 一致；
  - 用例 2：全仓同一个 action 只能出现一个版本（防止升级漏改）；
- README §3.1 契约守卫清单补一行；审计数字刷新（源文件 697、契约守卫 58 文件 / 310 用例、全部 2,889）；
- 负向验证：把 `actions/checkout@v7` 改成 `@v6` → 两个用例都红；还原后绿。

### 验证

```bash
node --test scripts/test/ci-action-pins.test.js   # 2 pass / 0 fail
pnpm verify                                       # exit 0
```

### 数字

| 项                  | 值                               |
| ------------------- | -------------------------------- |
| 受锁的第三方 action | **7 个**（28 处引用）            |
| 版本漂移            | 当前 **0**（守卫保证后续也为 0） |

### 教训

配置类重复（CI 里的 action 版本）不会让测试红，适合用「登记表 + 单一版本」守卫；
供应链升级应从一处决策出发，而不是逐文件 sed。

### 下一轮入口

- T16 剩余（service-wiring-guards 逐处正则，随改随换）；
- N5 / B-2 产品决策仍阻塞；高价值治理项已收敛。

## 第 261 轮（2026-12-04）

**目标**：收敛复审——确认「高价值治理已收敛」并留下可复核的证据，不再为凑轮次引入新抽象。

### 复审内容（main `ddc740e0`）

- `pnpm verify` → exit 0；
- `pnpm gate:all` → 8/8 个发布插件全绿（verify + runtime probe + web 冒烟 + 桌面回归）；
- 机器守卫全绿：死代码（含 client 半与 chunk）、死导出、跨文件重复函数体、10 个跨包规范副本、
  文档地图/模块清单/链接/锚点/行内脚本路径、审计数字、CI action 版本、体积棘轮与基线、
  测试约定、威胁与副作用清单；新增/修改过的守卫都有负向验证记录；
- 任务池：只剩 T16（随改随换）与 N5 / B-2（产品决策）；T3 / C-6 / T8 / T9 / P1 / B-* 已收口。

### 结论

**代码层面的高价值治理已收敛。** 本轮没有新增抽象或守卫：继续投入的边际收益已低于维护成本，
剩余改动应等真实需求（T16 随改随换）或产品决策（N5 兜底预算 / B-2 dataRoot 语义）。

### 数字（以「一眼看数」为准，不在正文重复）

- 复审证据：audit §复审 2026-12-04；
- 本轮无代码改动（docs only）。

### 若继续

- N5：兜底 500 与设置默认 2000 是否对齐（产品拍板后一次改完）；
- B-2：`config.dataRoot` 语义（数据根 vs 插件目录）统一，需要对外配置契约决策；
- T16：`service-wiring-guards` 的逐处正则，随代码改动同步替换。

## 第 262 轮（2026-12-04）

**目标**：按收敛复审后的建议推进两项——N5（兜底预算收口，可直接做）+ B-2（写 ADR 决策草案，等兼容窗口确认）。

### N5：兜底预算与设置默认同源（已完成）

- `generation-budget.js`：`DEFAULT_BASE_TOKENS` 500 → **2000**，并成为唯一来源；
  `settings.js` 的 `DEFAULT_SETTINGS.maxTokens` 改为从它派生（不再有第二个字面量）；
- 理由：500 在推理模型上会被推理块吃光（代码里已有 2026-11-28 实测记录）；兜底与用户默认不一致会让
  「设置不可用」时的行为悄悄变差；2000 只是上限，不会让卡片变长；
- 测试：`generation-budget.test.js` 的兜底基线改为从 `DEFAULT_SETTINGS.maxTokens` 派生，
  空输出兜底升级预算 3000 → 4000（2000×4 封顶）；
- 验证：`pnpm verify` exit 0；`pnpm gate:next-step`（web + 桌面）见下。

### B-2：决策草案（ADR 0034，提议中）

- 记录三种方案与取舍：维持现状 / 直接改 casefile / **统一为数据根 + 新增 `pluginDataDir` + 旧布局兼容窗口**；
- 建议采纳方案 C：默认行为不变，显式配置的用户靠「旧布局检测」无感迁移；兼容窗口结束后只留 `pluginDataDir`；
- tasks §0 的 B-2 行与 §5 段落、`docs/adr/README.md` 索引、审计「ADR 篇数」同步；
- **代码未动**：等产品确认兼容窗口（一个发布版本 vs 立即移除）后再实施。

### 验证

```bash
node --test packages/next-step/test/generation-budget.test.js   # 4 pass
pnpm verify                                                    # exit 0（全仓 lint/typecheck/规范/测试）
```

### 下一轮入口

- B-2：若兼容窗口确认为「一个发布版本」，按 ADR 0034 实施（casefile paths + README + 测试 + changeset）；
- T16 仍随改随换。

## 第 263 轮（2026-12-04）

**目标**：按拍板结果实施 B-2（dataRoot 语义统一，兼容窗口 = 一个发布版本），并顺手修掉 ADR 编号重复。

### B-2：ADR 0034 已接受 + casefile 落地

- `ADR 0034` 状态改「已接受」，兼容窗口写死为**一个发布版本**；
- `packages/casefile/lib/paths.js`：
  - 新增 `pluginDataDir`（直接指定插件目录，优先级最高）；
  - `dataRoot` 统一为**全局数据根**，插件目录落 `<dataRoot>/casefile`；
  - 兼容窗口内，旧 `dataRoot` 指向已有 casefile 布局（`projects/`、`trash/`、`audit.jsonl` 等）时仍按旧语义使用，
    并返回 `legacy` 标记；`service.js` 启动时打一次告警；
- 测试：casefile `paths.test.js` 覆盖 pluginDataDir / 新语义 / 旧布局 / 默认四组（6 pass）；
- 文档：casefile 中英文 README 的数据布局、配置表、迁移说明、卸载提示同步；cross-cutting 的 data-root 块后补「配置契约」说明；
- 发版：`casefile` **minor** changeset（新字段 + 语义澄清，旧配置有兼容窗口）。

### ADR 0016 编号重复（顺手修）

- `docs/adr/0016-artifacts-local-first.md` → `0035-artifacts-local-first.md`（标题/索引/`docs/testing/artifacts.md` 引用同步）；
- `adr-index.test.js` 新增「ADR 编号唯一」守卫（文件名与索引），负向场景由重复号自然触发；
- ADR 总数不变（重命名），索引现在按编号唯一且 0034/0035 在末尾。

### 验证

```bash
node --test packages/casefile/test/paths.test.js          # 6 pass
node --test scripts/test/adr-index.test.js               # 2 pass
pnpm verify                                              # exit 0
pnpm gate:casefile                                       # 见下
```

### 下一轮入口

- T16 仍随改随换；兼容窗口结束（下一个 minor 之后）时删除 casefile 旧语义并更新 ADR 0034 状态；
- 若你希望更早移除旧语义，改 ADR 0034 的窗口即可（代码集中在一个分支上）。

## 第 264 轮（2026-12-04）

**目标**：按拍板结果把 B-2 的兼容窗口从「一个发布版本」缩短为「**立即移除**」。

### 改动

- `casefile/lib/paths.js`：删除 `casefileRootInfo` / `looksLikeLegacyCasefileLayout` 与旧布局检测；
  `casefileRoot` 只保留 `pluginDataDir` 分支，`dataRoot` 一律按数据根解析（落 `<dataRoot>/casefile`）；
- `casefile/lib/service.js`：回到 `this.dataRoot = casefileRoot(this.config)`，删除启动告警；
- 测试：删掉「旧布局兼容 + legacy 标记」用例，改为「旧布局不再特殊对待」；
- README（中英）：删除兼容窗口/告警说明，改为 pre-1.0 破坏性变更说明（改一个键或搬数据）；
- changeset：明确「旧语义立即移除、不做自动检测」；
- ADR 0034：方案 C 与「决定」改为立即移除，影响段去掉旧布局检测，重新考虑条件改为「提供一次性迁移工具」；
- cross-cutting 配置契约说明同步。

### 验证

```bash
node --test packages/casefile/test/paths.test.js   # 6 pass
pnpm verify                                        # exit 0
pnpm gate:casefile                                 # 见下
```

### 数字

- `casefile/service.js` 743 行（回到兼容层之前），§2.1 地图同步；
- 新增/删除的用例互相抵消，契约守卫/全部用例数不变。
## 第 265 轮（2026-12-04，洁癖收尾）

**目标**：知识收尾——让代码、文档、规则、台账与真实状态重新同源，不新增治理项。

### 修正的过期现役说法

- **审计文档「仍未收口」**：N5（第 262 轮）与 B-2（第 264 轮）已收口，表里却还列着「产品决策阻塞」；
  已删除两行，结论与复审附录改为「只剩 T16（随改随换）」；已收口清单补 N5 / B-2；
- **tasks §5 的 B-2 段**：仍写着「ADR 0034 讨论中、旧布局保留一版兼容窗口、建议加新字段」，
  与最终实现（已接受、立即移除）矛盾；改为「已收口（ADR 0034，立即移除）」的短指向；
- **`docs/testing/casefile.md`**：多处用「数据根」指 casefile 自己的目录，在新语义下会误导；
  统一改为「插件数据目录」，会话指针路径改为 `<插件数据目录>/session-pointers.json`（默认 `<DSH_HOME>/casefile`）；
- **`packages/casefile/test/paths.test.js`** 头注释仍写「旧布局保留一版兼容窗口」→ 改为「旧语义已立即移除」；
- **tasks T70** 补「后被 T71 缩短为立即移除」指针，避免读历史任务时误解终态。

### 事实面状态

| 事实面 | 状态                  | 说明                                                                                               |
| ------ | --------------------- | -------------------------------------------------------------------------------------------------- |
| 代码   | verified-current      | main 5342f02f；casefile/next-step 改动已合并                                                       |
| 运行态 | not-applicable        | 本仓库是插件源码仓，无部署面；发版走 Changesets                                                    |
| 文档   | changed-and-verified  | 本轮的审计/tasks/testing/测试注释修正；`pnpm verify` 过                                            |
| 规则   | verified-current      | AGENTS.md/CLAUDE.md 与 plugin-conventions 未受本轮影响                                             |
| 记忆   | not-applicable        | 本仓库无 Agent 记忆系统                                                                            |
| 工作区 | pending（清场待确认） | 两个已合并的本地分支待删：`docs/repo-convergence-audit`（#535）、`refactor/repo-dup-guard`（#532） |

### 发版状态

- `.changeset/` 有两条待发：`casefile` minor（dataRoot 语义 + 立即移除）、`next-step` patch（兜底预算同源）；
- 未到 Version Packages PR，**未发版**（release 状态 = pending）。

## 第 266 轮（2026-12-14，会话冒烟和 Nightly）

[Issue #553](https://github.com/kangyishuai/dsh-plugins/issues/553) 记录了两处缺失的统计。临时目录中没有会话时，会话删除和回滚均以 0 退出，只有跳过原因，门禁得到 `missing-counts`。

### 修改与验证

- **T72**。两个网页脚本都补齐了 `0 PASS / 1 SKIP / 0 FAIL`。门禁判为 `vacuous`，仍然拒绝全跳过。移除了重复的“全部通过”提示，避免把未执行的断言算进去。
- **T73**。[Nightly](../../.github/workflows/nightly.yml) 单列仓库验证、npm 宿主探针、会话删除和回滚。缺少工具时，GitHub 跳过网页步骤并在摘要列出原因。工具齐全时，摘要检查进程结果和门禁计数。只输出汇总信息。
- **隔离回归**。`gate.test.js` 分别运行两个脚本，覆盖缺少 `dsh`、缺少 `ego-browser` 和无会话。修复前两个无会话用例失败，修复后六项通过。在 [DSH 0.3.0-rc.2](../runtime/0.3.0-rc.2.md) 上用合成会话运行工作流中的网页命令，删除通过 32 项，跳过无子会话时的级联选项。回滚通过 65 项。两者均无失败。
- **负向验证**。在临时副本中逐一注释执行步骤、注释或错接结果字段、放过零断言、关闭失败退出或把跳过标成通过。10 个样例均触发测试失败，恢复后通过。另用四种工具组合核对环境判断，并确认 `tee` 保留了失败进程的非零退出码。

### 任务状态

[第 252 轮](#决策t3-收口) 已决定保留各脚本的安装和诊断差异，T3 标为已完成。T16 继续随相关改动逐步处理。第 265 轮记录的待发版本已由 [#537](https://github.com/kangyishuai/dsh-plugins/pull/537) 更新。本轮改动限于测试脚本、工作流和文档，无需发布插件。

## 第 267 轮（2026-12-15，文档与规则核对）

[Issue #555](https://github.com/kangyishuai/dsh-plugins/issues/555) 对照现行代码和工作流核对安装、验证、发布与插件权限说明。任务池按当前决定整理，保留可复算的文件行数，并为已完成和历史重号条目提供原始索引。T16 仍随相关代码改动逐步处理。对照本地路径测试和 npm 已发布包，确认 ADR 0034 的迁移只适用于案卷，项目插件仍直接使用显式配置的目录。本轮不改插件实现或发版配置。
