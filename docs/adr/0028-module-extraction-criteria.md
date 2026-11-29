# 0028. 拆壳（把一段代码搬进独立模块）的三条判据与两个坑

- 状态：已接受
- 日期：2026-11-29
- 相关：[ADR 0026](0026-oversize-file-ratchet-vs-decomposition.md)、任务池 N3 / D4 / C4、`docs/plugin-conventions.md` §7.7.6

## 背景

2026-11-29 这一批（第 142–153 轮）连续做了四组「拆壳」：`btw` 的 `handle.js`、`next-step` 的
`session-view.js` / `diagnostics.js` / `card-pipeline.js`、`casefile` 的 `trash.js` / `audit-store.js` /
`builder-sessions.js` / `projects.js` / `records.js` / `errors.js`。

过程中反复要回答同一个问题：**这段代码该不该搬，搬完原来的入口留不留？** 下面是这四组拆壳总结的判据。

## 三条判据

### 1. 只有「不碰本类状态」的代码才能搬（依赖方向判据）

判据不是行数，而是**它读不读 `this`**。

- `next-step` 的 `routeFor` / `localeName` 只依赖宿主能力与配置 → 可以搬成
  `routeFor(services, session, settings)`，模块**不 import 任何东西**；
- 同文件的 `sessionOf` 要抛 `RemoteError`（来自宿主协议包）→ **它属于 RPC 界面**，搬进去会让新模块
  import 宿主包，首测即红。留在 service 里。

> 经验：**能搬的边界由依赖方向决定，而不是由「连续多少行」决定。**

### 2. 门面留不留，看「这个门面本身是不是契约」

| 情况                       | 做法                               | 实例                                                               |
| -------------------------- | ---------------------------------- | ------------------------------------------------------------------ |
| 调用方少、门面不是对外契约 | **删掉**转发方法，调用方直连新模块 | 回收站 7 个方法（11 处调用）                                       |
| 调用方多、门面是包内公共面 | **保留**一行委托                   | 审计 4 个方法（31 处）、项目库 10 个（30+ 处）、记录 3 个（45 处） |

转发本身不是罪：**它若有独立语义（对外契约、stable public surface），留下它就是深模块的一部分；
它若只是「多一跳」，删掉它复杂度才真的下降。**

### 3. 状态 + 规则一起搬，并把「谁能写」也搬过去

`next-step` 的 `lastSkip` 曾有 4 个方法各写一份对象字面量（3 处漏了截断）。搬进 `diagnostics.js` 后，
写入路径只剩 `setLastSkip` 一个——**单一写入者从注释约定变成了结构约束**。

## 两个坑

### 坑 1：可选参数的「空值语义」（空集合 ≠ 缺省）

`purgeTrash(names)` 的契约是 `undefined`/`null` = 清全部认识的条目。迁移调用方时把 `names ?? undefined`
写成 `names ?? []`，语义从「全部」变成「一个都不清」，两条 purge 测试立刻红。

> 搬壳时凡是 `?? default`、`|| default`，都要回读一遍原契约再改。

### 坑 2：负向验证不要 `git checkout` 整文件

做负向验证时用 `git checkout -- store.js` 撤临时改动，**连带撤掉了当轮的全部改动**（测试从 320 红到 21）。
撤改动要撤**一个可枚举的替换**（例如把某一行改回去），不要撤整文件——除非该文件当轮只有那一处改动。

## 不做的（已确认）

- **不为拆而拆**：`casefile/lib/core/store.js` 拆到 417 行后，剩下的读/写/锁/原子写原语**不再继续拆**——
  它们共享 `withLock` / `writeJson` 的内部细节，拆开只会把「写文件」散成三处（见 [ADR 0026](0026-oversize-file-ratchet-vs-decomposition.md)）。
- **不把两个错误类型合并**：存储层失败（`CaseStoreError`）与业务策略拒绝（`CasefileActionError`）
  语义不同，只保证**各只有一份定义**、同处 `core/errors.js`（见任务池 B-6 之外的 D-2）。
