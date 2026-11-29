---
"@kangyishuai/dsh-projects": patch
---

项目记忆的磁盘布局收敛到唯一权威（`lib/memory-layout.js`，无行为变化）：

`<dataRoot>/<projectId>/memory/{MEMORY.md, fragments/*.md}` 这套路径此前在 memory.js /
memory-store.js / project-files.js / service.js 里各拼一次，`"MEMORY.md"`、`"instructions.md"`、
`"fragments"` 三个字面量也有多份。现在常量与路径函数只有一处，其余模块 import；
并新增单测守卫「不许再在 `join(...)` 里拼这些布局字面量」。
