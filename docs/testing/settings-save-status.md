# 设置的「保存状态」跨包对照表

7 个插件各自有一份 `test/settings-save-status.test.js`，测的是**同一条界面约定**：
设置保存过程中状态行怎么变、按钮什么时候可点、失败后能不能重试。

**为什么不在一个地方测**：每个插件是独立发布的 npm 包，测试不跨包引用（[ADR 0025](../adr/0025-shared-code-boundary.md)）。
所以这条约定被实现了 7 次——本文件是它们的**对照表**：改这条约定时，照下表逐项确认。

## 1. 状态机（`data-state`）

| 状态       | 何时                 | 界面表现                                       | 谁实现了                                                               |
| ---------- | -------------------- | ---------------------------------------------- | ---------------------------------------------------------------------- |
| `clean`    | 无未保存改动         | 状态「· 已保存」，保存按钮 disabled            | advisor / btw / next-step / projects / session-delete / session-rewind |
| `dirty`    | 有改动未保存         | 状态「未保存更改」，按钮 enabled               | advisor / btw / projects                                               |
| `saving`   | 自动保存进行中       | 状态「保存中…」                                | session-delete                                                         |
| `saved`    | 刚保存成功           | 状态「已保存」，**随后自动回落 `clean`**       | 全部有保存动作的包                                                     |
| `error`    | 保存失败             | 状态「保存失败：原因」+ 原因横幅，按钮仍可重试 | advisor / btw / next-step / projects / session-delete / session-rewind |
| `readonly` | 分节没有可保存的设置 | 明确说「无可保存设置」，**不伪造「已保存」**   | casefile                                                               |

> **有一半是机器守着的**：`scripts/test/save-status-contract.test.js` 按 §3 的「保存方式」把每个包
> 归到按钮 / 自动 / 只读三类，要求对应测试文件存在且覆盖该类必需特征词（负向验证过）。
> 它只防「整类用例悄悄消失」，不证明断言本身够不够强 —— 清单逐条对照仍然要人做。

## 2. 断言清单（改约定时逐条对照）

1. 初始 `clean`：状态文案是「已保存」形态，且**按钮 disabled**（没有改动就没有可保存的东西）。
2. 改动 → `dirty`：按钮 enabled；`dirty` 期间不显示「已保存」。
3. 保存成功 → `saved`：**先**出现「已保存」，**再**自动回落 `clean`（回落用轮询等，不要用固定 `sleep`，见 §4）。
4. 保存失败 → `error`：状态带「保存失败：」前缀 + 具体原因；**按钮仍可重试**；重试成功后转 `saved`。
5. 自动保存型（next-step / session-delete / session-rewind / projects 策略开关）：无按钮，
   改完即存；失败同样进 `error` 且可再改一次触发重试。
6. 只读分节（casefile）：`readonly` 且不显示「已保存」——**没有保存动作就不要假装保存成功**。
7. 项目切换（projects 特有）：切走后旧草稿/旧 pending 作废，不能把 A 项目的设置写进 B 项目。

## 3. 各包的差异（只看这一节判断「改哪个文件」）

| 包             | 保存方式                       | 特有断言                                           |
| -------------- | ------------------------------ | -------------------------------------------------- |
| advisor        | 手动按钮                       | 失败重试成功后转 `saved`；`resetMs` 计时器回落     |
| btw            | 手动按钮                       | 同 advisor；`data-btw-dirty` 旧锚点保留            |
| next-step      | 自动保存                       | 状态前缀「· 已保存」；失败文案「保存失败：原因」   |
| projects       | 手动（预算）+ 自动（策略开关） | 6 条用例：clean/dirty/自动保存/失败重试/切项目两条 |
| session-delete | 自动保存（`setPrefs`）         | `saving` 中间态；「已保存」先出现再回落            |
| session-rewind | 自动保存（localStorage）       | 写 `localStorage` 失败进 `error`                   |
| casefile       | 无可保存项                     | `readonly`，不伪造「已保存」                       |

## 4. 计时器断言必须用轮询

`saved` 状态会自行回落 `clean`（各包 `resetMs` 250ms–2s 不等）。**不要写「睡 360ms 刚好够」**：
CI 满载时定时器会晚到，表现为偶发红（2026-11-29 修复，见 [progress](../architecture/progress.md) 第 31 轮）。
统一用 `waitUntil(predicate, { timeoutMs: 3000 })` 轮询，并把 UI 桩的 flush 放进 `onTick`。

## 5. 相关

- 界面约定本体：[plugin-conventions §7](../plugin-conventions.md)
- 跨半常量对照测试（另一种「同一语义两处实现」的守卫）：[plugin-conventions §7.7.5](../plugin-conventions.md)
