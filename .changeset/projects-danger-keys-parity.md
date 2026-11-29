---
"@kangyishuai/dsh-projects": patch
---

安全面常量收敛与契约测试（无行为变化）：

- 六个危险开关的键名收敛到 `lib/executor.js` 的 `DANGER_KEYS`（此前 executor 的映射 switch、
  service 的审计面、client 半各有一份手抄）。
- 新增 4 条 parity 测试：client 半的 `DANGER_KEYS` / `PR_TIERS` / `PREAPPROVE_ACTIONS`
  必须与 host 半一致；且每个危险动作映射到的开关都存在于 `DANGER_KEYS`、每个键都有动作在使用。
