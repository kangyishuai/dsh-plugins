---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：`overview.js` 的 `assistantText` 与 `service.js` 的 `extractText` 是同一段
「消息 → 纯文本」逻辑的两份同体副本，合并进 `lib/message-text.js` 的 `messageText()`。
该逻辑编码的是宿主消息形状这一事实，形状变化时只需改一处；守卫禁止两份副本回流。
