---
"@kangyishuai/dsh-next-step": patch
---

内部整理（无行为变化）：模型路由与界面语言这两个**无状态适配**从 service 类里剥进
`lib/session-view.js`，接口改成能力注入（`routeFor(services, session, settings)` / `localeName(config)`）。
该模块不 import 任何东西，可脱离宿主实例单测。「取 live 会话」留在 service —— 它要抛 `RemoteError`，
属于 RPC 界面的一部分。
