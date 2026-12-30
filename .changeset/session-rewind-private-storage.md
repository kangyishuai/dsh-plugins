---
"@kangyishuai/dsh-session-rewind": patch
---

收紧会话回溯的插件私有存储权限：`<DSH_HOME>/session-rewind/` 及其子目录在初始化时创建或收紧为 `0700`（包含既有目录），新写入的元数据、索引、快照 blob、审计日志与回收站/救援点 manifest 为 `0600`。工作区文件恢复仍按捕获时记录的 mode 写回，回收站和救援点中的用户文件副本也继续保留源文件权限。
