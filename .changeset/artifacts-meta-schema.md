---
"@kangyishuai/dsh-artifacts": patch
---

内部整理（纯增量，无行为变化）：`meta.json` 写入时带上结构版本 `schema: 1`（`META_SCHEMA`）。
meta 是持久格式——没有版本号时「以后改字段语义」无法安全迁移，旧条目会被新代码按新语义读错。
读侧 `normalizeMeta` 忽略不认识的字段，所以旧文件照样能读；下一次写入自然升级。
