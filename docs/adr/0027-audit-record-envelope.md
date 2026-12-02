# 0027. 审计记录的**最小信封**：三个包各自定型，但新记录必须带同一组字段

- 状态：已接受（字段名统一仍需 B-5 拍板）
- 日期：2026-11-29
- 相关：任务池 B-5 / C-4、[ADR 0002](0002-destructive-operations.md)、`docs/architecture/cross-cutting.md`

## 前置澄清：`artifacts` 只进 logger 是**合规**的

[ADR 0002](0002-destructive-operations.md) §4 对留痕的规定是「通过 `ctx.logger` 记录操作对象、结果和失败原因」——
按字面就**不要求落盘**。所以 `session-delete` / `session-rewind` 额外写 JSONL 属于**增强**
（宿主日志被轮转/清掉之后仍能取证），而 `artifacts` 只进 logger 属于**达标**。

这一点在写本文档时核对过：不要把「没落盘」当成不合规的缺口去修。

## 背景

三个包都会「留痕」（ADR 0002 §4），但落地形态不同：

| 包               | 落点                                          | 记录形状（实测）                                                   |
| ---------------- | --------------------------------------------- | ------------------------------------------------------------------ |
| `session-delete` | `<dataRoot>/session-trash/audit.log`（JSONL） | `{ ts, action, result, sessionId?, entryId?, operator?, detail? }` |
| `session-rewind` | `<dataRoot>/session-rewind/audit.jsonl`       | `{ action, id, sessionId, time, …各动作自有字段 }`                 |
| `artifacts`      | **只进 `ctx.logger`**（不落盘）               | `{ level, action, code, fields }`（纯函数 `describeAudit` 生成）   |

第 99–101 轮把「大小上限 / 滚动 / 写入串行」统一到了三处落盘点（`artifacts` 不落盘，不需要）。
剩下的是**字段规格**：`ts` vs `time`、`result` vs `code`、`entryId` vs `id`。

## 决策

**不做字段改名迁移**，改为约定**最小信封**，并要求**新写入的记录**满足它：

- `action`（字符串，动作名）
- 时间戳：`ts`（ISO 8601 字符串）**或** `time`（毫秒）——
  `session-rewind` 在写入路径上自动补 `ts`（保留历史字段 `time`，读侧两者都认），`session-delete` 用 `ts`
- `sessionId`：只要动作与会话相关就必须带

**不统一「结果指示」**：`session-delete` 用 `result`（`ok|refused|failed`），`session-rewind` 用各动作
自有字段（`failed` / `restored` / `trashed` / `skipped`）。统一它要改名 + 迁移取证数据，收益不值得。

理由：

1. **改名要迁移历史文件**，而审计是取证面——迁移脚本一旦出错就是销毁证据。收益（字段整齐）远小于风险。
2. 「最小信封」解决的是真正的痛点：**跨包排障时能按同一组字段筛**（谁、何时、做了什么、成没成），
   而不是「字段名一致」这种形式整齐。
3. **`artifacts` 不落盘**这条继续保留（ADR 0002 只要求 logger）；但它生成的记录形状同样遵守最小信封，
   这样将来要落盘时不必重设计。

## 后果

- **正面**：不需要迁移；新记录天然可跨包聚合；每个包的既有记录继续可读。
- **负面**：字段名仍不完全一致（`ts` 与 `time` 并存一段时间）；靠测试与代码评审保证新记录合规。
- **防回归**：`audit-envelope` 类测试要求「每条记录至少带 action + 时间戳 + 结果指示」，
  在 `session-rewind` 已存在；`session-delete` 侧按同样口径补。
- **仍未定**（B-5 的另一半）：`artifacts` 要不要也落盘。这需要产品判断（磁盘占用 vs 取证需求），
  本 ADR 不替它做决定。
