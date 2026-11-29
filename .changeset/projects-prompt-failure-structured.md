---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：线程创建失败的分类改为**看结构化字段**（`promptFailed` / `promptFailureReason`），
不再解析 `warning` 的 `"prompt-failed:"` 文案前缀。后者等于把人类可读文案当协议：前缀一改解析就静默失效，
界面会把「任务没送达」误报成「隔离降级」。`warning` 文案仍保留（给工具/日志读），新增守卫禁止按前缀分类。
