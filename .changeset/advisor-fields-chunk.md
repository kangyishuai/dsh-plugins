---
"@kangyishuai/dsh-advisor": patch
---

内部整理（无行为变化）：把 2,134 行的设置分节 chunk 再拆一片（ADR 0030 Stage 5b）。

| 文件 | 行数 | 说明 |
| --- | --- | --- |
| `client.advisor-settings.js` | 1,707 | 设置分节组件本体（状态 / 加载保存 / 渲染装配） |
| `client.advisor-fields.js` | 565 | **新增**：字段原语（group/subgroup/fieldShell/数字/开关/下拉/模型/强度） |
| `client.js` | 3,334 | +31 行装载与注入（已按 `oversizeAdjustments` 登记） |

字段原语原是组件闭包内函数（23 个闭包引用），改用「env 每帧注入」：`buildAdvisorFields(fieldsEnv)`
解构后**调用点一个都没改**。两片现在都在 2,000 行以内，之前的中间态基线登记已删除。

`chunk-inventory` 守卫同时升级为**跨包**扫描（不再只盯 projects），并排除文档里的示例文件名。
验证：`pnpm probe:client-chunk --plugin advisor` → `advisorFields`/`advisorSettings` 均 true；
advisor 单测 264 pass；`pnpm verify` V=0。
