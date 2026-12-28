---
"@kangyishuai/dsh-btw": patch
---

bounded 模式在 DSH 0.4.0-rc.1 上新增子代理首次请求前的工具 schema 裁剪：未配置 `allowedTools` 时，在子代理创建过程的 `agent/created` 钩子里按父会话与 descriptor label 匹配，再对子代理调用 `tools.restrict({ allow: [] })`，移除继承的全局/预设工具。隔离探针（含一个全局 sentinel）的首个请求由 46 个工具 / 47,754 字节 schema 降到 1 个工具 / 4,654 字节，剩余的是宿主自有的 `cua_run_code`；运行期 `tools.guard` 继续拒绝所有工具调用。没有 `agent/created` 或 `tools.restrict` 的旧宿主保持原有行为。
