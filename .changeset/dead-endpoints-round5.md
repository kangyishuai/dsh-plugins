---
"@kangyishuai/dsh-casefile": minor
"@kangyishuai/dsh-projects": minor
---

清掉没人调用的 Remote 端点（客户端半与冒烟脚本都不再引用）：

- casefile：13 个 RPC 包装删除（updateProject / listEvidence / searchClaims / listFeatures /
  listUnknowns / resolveUnknown / listChecks / reopenObligation / inspectApp / provenanceInfo /
  archiveProject / awaitLogin / exportBundle）。**能力不变**：这些动作都由 12 个 agent 工具触达。
  L3 无人值守的三个入口（setAutonomy / autonomyStatus / loopStatus）保留，等 L3 接线。
- projects：3 个真死端点（debugAttached / setRealtimeCi / consumeFolderGrant）方法与声明一起删；
  11 个只在内部使用的端点摘掉 Remote 声明（方法保留：被 store / deps / 测试引用）。

如果有外部脚本直接 `POST /api/<service>/<method>` 调这些方法，需要改为通过 agent 工具或客户端操作
（本仓库内没有任何这样的调用方）。
