---
"@kangyishuai/dsh-advisor": patch
"@kangyishuai/dsh-btw": patch
"@kangyishuai/dsh-next-step": patch
"@kangyishuai/dsh-session-delete": patch
"@kangyishuai/dsh-artifacts": patch
"@kangyishuai/dsh-casefile": patch
"@kangyishuai/dsh-projects": patch
"@kangyishuai/dsh-session-rewind": patch
---

设置/偏好的「读 → 合并 → 写」改为进程内按文件串行（`serializeByPath`，随原子写规范副本一起分发）：

- 此前同一个设置文件被两处并发保存时（设置页 + 命令、两个面板同时改），后写的会把先写的字段吞掉。
  受影响：advisor 设置、btw 设置、next-step 设置、session-delete 界面偏好。
- 单纯整份替换不需要排队（原子写本身是原子的），只有读-改-写需要。
