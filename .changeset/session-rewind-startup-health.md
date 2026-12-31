---
"@kangyishuai/dsh-session-rewind": patch
---

修复重启后私有存储权限与诊断版本显示：插件激活时立即初始化私有存储，重启后即使还没做任何回溯也会把 `<DSH_HOME>/session-rewind/` 及已有子目录收紧为 `0700`；初始化失败（例如符号链接或目录不可读）会记录 warning，并让本次启动维护 fail-closed 跳过孤儿清理与 blob GC，诊断也会反映初始化失败；初始化或占用读取失败时诊断显示「占用信息不可用」，不再显示误导性的全 0 占用。诊断现在显示安装包里的真实插件版本（随发布自动变化），并与数据格式（schema）版本分开显示；`health` 响应保留 `version: 1` 并新增 `pluginVersion` 与 `usageAvailable`。
