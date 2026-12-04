# 0034. dataRoot 与插件目录：统一语义 + 新增 pluginDataDir

- 状态：讨论中（待产品确认兼容窗口）
- 日期：2026-12-04
- 涉及：repo（跨 8 个插件的数据布局契约，主要是 casefile）

## 背景

插件配置里的 `config.dataRoot` 目前有两种语义：

- 7 个包把它当**全局数据根**：数据落在 `<dataRoot>/<plugin>/...`；
- `casefile` 把它当**插件目录本身**：数据直接落在 `<dataRoot>/projects/...`（README 的历史契约）。

默认值其实一致（不配置时两边都落到 `<DSH_HOME>/<plugin>`），**只有显式配置了 `dataRoot` 的用户**会遇到语义分歧：
同一份配置换一个插件，文件位置就变了；用户照抄配置时必然踩坑。

解析规则本身（`config.dataRoot → $DSH_HOME → ~/.dsh`）已由 `docs/architecture/cross-cutting.md` 的
`data-root` 规范副本锁定并被 ARCH008 逐字节校验——缺的是「配置后的值到底是根还是插件目录」这件事的权威定义。

## 可选方案

1. **A：维持现状，只在文档写明两套语义。** 优点：零迁移；缺点：同一个键在不同插件含义不同，
   是配置复制陷阱，也违背「每种业务规则/配置只有一处权威语义」。
2. **B：把 `casefile` 直接改成全局数据根。** 优点：语义立刻统一；缺点：**破坏**存量显式配置——
   原有数据不会被删除，但会「看起来消失」在新路径下，用户需要手工搬家。
3. **C（建议）：统一为数据根 + 新增 `pluginDataDir` 覆盖 + 旧布局兼容窗口。**
   - 所有包的 `config.dataRoot` 都表示**全局数据根**；
   - 新增 `config.pluginDataDir`：显式指定该插件自己的目录（即 casefile 旧 `dataRoot` 的真实语义）；
   - `casefile` 保留一个发布周期的旧布局检测：若旧 `dataRoot` 指向的目录下已存在 casefile 自己的布局标记
     （`projects/`、`trash/` 等），继续按旧语义工作并打 deprecation 警告；否则按新语义落到 `<dataRoot>/casefile`；
   - README / CHANGELOG 写清迁移方式（改了配置的用户按提示改一个键即可）。

## 决定（提议，待确认）

采纳 **C**。理由：

- 默认行为不变（不显式配置的用户完全无感）；
- 显式配置的用户有**可检测的旧布局**，不需要猜；
- 兼容窗口结束后删除旧语义，只保留 `pluginDataDir`，避免两套语义长期并存。

待产品确认的唯一参数：**兼容窗口长度**（一个发布版本 vs 立即移除）。本文按「一个发布版本」起草。

## 影响

- `packages/casefile/`：`lib/paths.js`（`casefileRoot` 增加 `pluginDataDir` 分支与旧布局检测）、README 的
  Data layout / Configuration 两节、相关测试；service 不需要改（仍只依赖解析后的目录）；
- 其它 7 个包：代码不变，只同步 README 的配置表（`dataRoot` 语义说明）；
- `docs/architecture/cross-cutting.md`：`data-root` 规范副本不变（仍解析根），补充一句「根/插件目录的配置契约见 ADR 0034」；
- `docs/architecture/tasks.md` 的 B-2 从「待确认」变成「已定案（ADR 0034）」后才动代码；
- 发版：casefile 一个 minor changeset + CHANGELOG 迁移说明。

## 以后什么情况下要重新考虑

- DSH 宿主提供官方的插件数据目录约定（届时根/目录的解析应交给宿主）；
- 兼容窗口结束时仍有用户依赖旧语义（说明需要更长的弃用期，或提供一次性迁移工具）。
