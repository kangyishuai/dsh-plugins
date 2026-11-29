---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：项目元数据的**模型层**（校验、归一、策略/视图/线程/通知/预算/规则/提醒/例程/路由
的形状定义、`normalize()`、`newProjectId()`，共 641 行纯函数）从 `lib/store.js` 拆进
`lib/projects-model.js`。`store.js` 1,762 → 1,198 行，只剩持久化与变更；对外导出面不变，调用方零改动。
