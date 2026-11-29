# 架构：地图、规则与治理

> 这份目录回答三个问题：**这个仓库由什么组成**（地图）、**什么不许做**（规则）、**正在往哪走**（任务池与轮次记录）。
>
> 规则不是口号：能机器判定的一律写进 [`scripts/check-architecture.mjs`](../../scripts/check-architecture.mjs)，
> 在 `pnpm verify`（= CI 的 verify）里跑。改架构规则的唯一方式是改这个脚本 + 更新本文。

| 文档                                                 | 内容                                                              |
| ---------------------------------------------------- | ----------------------------------------------------------------- |
| 本文件                                               | 组成地图、模块边界、依赖方向、机器可执行的规则                    |
| [cross-cutting.md](cross-cutting.md)                 | 跨包横切概念的**唯一规格**（数据根解析 / 原子写等），带锁定代码块 |
| [tasks.md](tasks.md)                                 | 优化任务池：已发现、已排序、待执行、被阻塞的事项                  |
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
  lib/client.js               client 半：浏览器 classic script（window.__ModuleLoader__.load）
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

## 3. 机器可执行的架构规则

`node scripts/check-architecture.mjs`（`pnpm verify` 的一部分）逐条检查：

| 规则    | 不变量                                                                                         | 违规的典型后果                                      |
| ------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| ARCH001 | 包之间不互相 import；脚本不 import 插件的入口/接线层                                           | 单包装载失败；冒烟绕过真实链路                      |
| ARCH002 | 只允许 `node:` 内置模块、`@deepseek-ai/*` 宿主 seam、`react`                                   | 装线上环境解析不到依赖，插件激活失败                |
| ARCH003 | host 半不许出现 `@deepseek-ai/dsh-client-*` / `require("react")`                               | host 进程加载浏览器专用包，启动即崩                 |
| ARCH004 | 入口文件是叶子，谁都不许 import                                                                | 循环依赖 / 双份模块状态（`Server` 被初始化两次）    |
| ARCH005 | 只有 `index.js` 能 import `service.js`                                                         | 领域逻辑反向依赖 RPC 接线层，无法单测               |
| ARCH006 | 文件行数棘轮：超过 2000 行的文件只能变小，新文件不许超限                                       | 单文件膨胀成「谁都不敢改」的上帝模块                |
| ARCH007 | 每个包必须有 `lib/paths.js` 并导出 `resolveDataRoot`                                           | 数据根在多个文件里各算一遍（已发生过 8 份 4 语义）  |
| ARCH008 | `paths.js` 里的 `canonical:data-root` 块与 [cross-cutting.md](cross-cutting.md) **逐字节相同** | 同一概念在不同包里悄悄分叉                          |
| ARCH009 | `paths.js` 之外不许出现 `DSH_HOME`（棘轮，基线只减不增）                                       | 新代码继续自算数据根                                |
| ARCH010 | 临时文件名（`.tmp`）的知识只属于 `lib/fs-atomic.js`                                            | 固定临时名 → 并发写互相截断（已发生过 3 次）        |
| ARCH012 | 声明的 Remote 端点必须被 client 半或冒烟脚本引用（棘轮）                                       | 死线缆面：端点声明了但没人调，改线缆契约时跟着漂    |
| ARCH014 | 脚本之间只经由 `scripts/lib/` 共享（CLI→CLI、lib→CLI 都禁止）                                  | 两个 CLI 互相 import 会焊死加载顺序/退出码/环境要求 |
| ARCH015 | 禁止堆叠 JSDoc（一段多行注释结束后紧跟另一段 `/**`）；`@typedef` 声明块例外                    | 孤儿文档让「注释说的」与「代码做的」不一致          |
| ARCH011 | client 半不许用 `node:` 内置模块或 `process.*`                                                 | 浏览器里直接抛 `process is not defined`             |

**棘轮（ratchet）怎么用**：已知的超限文件登记在
[`scripts/architecture-baseline.json`](../../scripts/architecture-baseline.json)。
它只允许两种改动：

1. **变小**：把文件拆小后，删掉对应基线条目（脚本会 warn 提醒）；
2. **新增**：确实需要时显式加一条，并在 PR 描述里写清理由——这行 diff 本身就是评审点。

禁止为了过检查而调高 `fileLineCeiling`：上限是治理目标，不是障碍。

## 4. 一个概念的权威实现放在哪

| 概念                              | 唯一权威位置                                                                        | 强制方式                           |
| --------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------- |
| 数据根解析                        | [cross-cutting.md](cross-cutting.md) 的块                                           | ARCH007 + ARCH008（逐字节）        |
| 原子写文件                        | [cross-cutting.md](cross-cutting.md) 的块                                           | ARCH007 + ARCH008 + ARCH010        |
| 宿主 seam 用法 / 类型             | `types/*.d.ts` + `docs/runtime/<版本>.md`                                           | `pnpm typecheck` + `probe:runtime` |
| 插件打包 / 入口 / 图标 / locale   | `package.json` + `scripts/check-plugins.mjs`                                        | `pnpm check`                       |
| 破坏性操作（trash / 确认 / 审计） | [ADR 0002](../adr/0002-destructive-operations.md)                                   | 人工评审 + 单测                    |
| UI 分节 / 页签 / 状态行           | [plugin-conventions §7](../plugin-conventions.md#7-界面ui约定)                      | `pnpm check`（分节 order / 锚点）  |
| 测试与门禁                        | [plugin-conventions §6](../plugin-conventions.md#6-测试与验证) + `scripts/gate.mjs` | `pnpm gate` / CI                   |

还没规范化的横切概念（原子写、回收站、审计、设置持久化）列在
[cross-cutting.md §待规范化](cross-cutting.md#待规范化已知缺口)，任务在 [tasks.md](tasks.md)。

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
