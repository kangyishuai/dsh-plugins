---
"@kangyishuai/dsh-advisor": patch
"@kangyishuai/dsh-casefile": patch
"@kangyishuai/dsh-projects": patch
---

删除最后一批全仓零引用的导出（纯删除，无行为变化）：

- advisor：`CURRENCIES`（币种校验由 `normalizeCurrency` 内联实现）
- casefile：`findPageTarget`（CDP 目标发现，awaitLogin 内部用自己的轮询）、
  `OBLIGATION_STATUSES` / `CHECK_VERDICTS` / `PROJECT_STATES`（校验用内联字面量）
- projects：`FORGET_KINDS`（forget kind 校验内联）、`FREQUENCY_LABELS`、`SCHEDULE_ACTIONS`

删前逐个确认它们声称的规则仍然存在，删的是「只剩注释价值的旧脚手架」。
