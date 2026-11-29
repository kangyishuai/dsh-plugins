---
"@kangyishuai/dsh-casefile": patch
"@kangyishuai/dsh-next-step": patch
"@kangyishuai/dsh-projects": patch
"@kangyishuai/dsh-session-delete": patch
"@kangyishuai/dsh-session-rewind": patch
---

内部整理（无行为变化）：收窄「只在本文件用」的导出面 —— 这些符号从未被同包其它文件、测试或脚本引用，
去掉 `export` 后模块的公开面与实际契约一致（累计 advisor 15 / btw 5 / casefile 18 / next-step 12 /
projects 48 / session-delete 10 / session-rewind 10）。顺带删掉 projects 里唯一的死常量 `ARTIFACT_KINDS`。
