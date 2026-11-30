---
"@kangyishuai/dsh-projects": patch
---

内部整理（无产品代码改动）：新增 `test/chunks-render.test.js`（5 条用例）——**每个 client chunk 的渲染结构回归网**。

拆成 chunk 后组件都变成「工厂 + deps 注入」，于是可以脱离宿主直接挂载：每条用例加载一个 chunk、
注入桩依赖、挂载组件、断言 `data-projects-*` 锚点集合（不比对样式与文案）。

覆盖：`client.settings-card`（项目设置卡）、`client.memory`（记忆面板 / 碎片列表）、
`client.misc`（产物查看器 / 回收站 / 提醒 / 重命名 / 通知）、`client.panel`（侧栏主面板）、
`client.views`（库视图 / 例程视图）。

意义：以前「deps 少接了一项」只有真机点击才会暴露；现在由用例直接在 CI 里抓住。
