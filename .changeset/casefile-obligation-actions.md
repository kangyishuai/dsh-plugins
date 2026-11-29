---
"@kangyishuai/dsh-casefile": patch
---

内部整理（无行为变化）：义务与检查的业务动作（增改、检查记录、关闭/重开闸门、陈旧刷新，共 200 行，
7 个方法）从 `actions.js` 拆进 `lib/obligation-actions.js`。`actions.js` 966 → 766 行；
`obligation-actions` 的返回类型写明具体签名（而不是 `any`），否则会把类型信息沿调用链抽干。
