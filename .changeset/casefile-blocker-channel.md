---
"@kangyishuai/dsh-casefile": patch
---

内部整理（无行为变化）：blocker 改为**结构化过线**。宿主 `fail()` 把 blockers 放进 `RemoteError.details`，
客户端优先读 `details.blockers`，删掉「按『：』『、』『:』解析宿主中文消息再翻 token」的旧路径——
那等于把人类可读文案当成传输格式：文案一改（标点/措辞/翻译）解析就静默失效，界面回退成内部令牌
（`no-fresh-check`）。中文句子仍保留给 agent 工具读。
