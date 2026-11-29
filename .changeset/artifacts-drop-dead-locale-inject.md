---
"@kangyishuai/dsh-artifacts": patch
---

内部整理（无行为变化）：摘掉**未使用的 locale 注入** —— 客户端 `exports.inject` 与 `package.json` 的
`dsh.client.inject` 里都声明了对 `@deepseek-ai/dsh-client-locale` 的依赖，但客户端一次都没用过
（界面文案目前全内联）。声明虚假依赖会让加载图与「这个插件需要什么」的判断失真。
界面双语的迁移（108 处文案）记为待决策项 B-6。
