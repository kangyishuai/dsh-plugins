---
"@kangyishuai/dsh-next-step": patch
---

排队闸阈值与兜底预算各自收敛到唯一来源（无行为变化）：

- 「用户已排 ≥2 条消息就不再出卡」这条规则此前写在 `queue-gate.js`（权威常量）、`gates.js`
  （写死 `>= 2`）与 `service.js`（`? 2 : 0` 把布尔反编码成数字）三处；现在闸内部调用
  `shouldSkipForQueue`，service 直接传真实排队数，阈值可覆盖/可关闭也真正生效。
- 「设置不可用时的兜底输出预算 500」此前在 `generation-budget` 与 `generation-recovery` 各写一份
  （后者靠注释声称口径一致）；现在由 `DEFAULT_BASE_TOKENS` 单点拥有。
- 相关测试不再手抄默认值：基线预算从 `DEFAULT_SETTINGS.maxTokens` 派生。
