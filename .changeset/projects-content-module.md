---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：项目内容（`instructions.md` / `MEMORY.md` / 审计尾巴）的四个读写方法从
`service.js` 拆进 `lib/project-content.js`（仅注入「取 store」与数据根）。`service.js` 4,616 → 4,564 行；
「项目内容由哪些文件组成」现在集中在一处。
