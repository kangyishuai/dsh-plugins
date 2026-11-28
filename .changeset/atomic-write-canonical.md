---
"@kangyishuai/dsh-advisor": patch
"@kangyishuai/dsh-artifacts": patch
"@kangyishuai/dsh-btw": patch
"@kangyishuai/dsh-casefile": patch
"@kangyishuai/dsh-next-step": patch
"@kangyishuai/dsh-projects": patch
"@kangyishuai/dsh-session-delete": patch
"@kangyishuai/dsh-session-rewind": patch
---

原子写收敛为跨包统一实现（`lib/fs-atomic.js`，`pnpm check` 逐字节校验），修掉五处并发写互相踩的缺陷：

- **固定临时文件名的并发写会互相截断/覆盖**：session-delete 的 journal / receipts / 偏好、
  next-step 设置、projects 的 store、advisor 的设置文件都改成唯一临时名（pid + 进程内序号 + 随机后缀）。
- **回收站条目 meta 之前是裸写**：崩溃会留下「有数据但没 meta」的条目，只能进 unknown；改为原子写。
- **删掉 `<trash>/.history`**：只写不读（恢复动作本身已进 audit 日志），升级前的旧文件不受影响。
- 落盘 JSON 统一为「两空格缩进 + 结尾换行」；`projects` 的元数据仍是紧凑 JSON（体积/耗时考虑），
  只是换成了原子写原语。
