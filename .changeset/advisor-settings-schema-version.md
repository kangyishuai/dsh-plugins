---
"@kangyishuai/dsh-advisor": patch
---

内部整理（无行为变化）：设置文件补上结构版本 —— `SETTINGS_SCHEMA_VERSION = 1` 与
`DEFAULT_SETTINGS.schemaVersion`，归一时恒写当前版本。没有版本号时，「旧文件里的旧默认值」和
「用户显式选择」无法区分，改默认值就等于改用户设置。纯增量字段：旧文件没有它也能读。
