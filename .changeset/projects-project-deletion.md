---
"@kangyishuai/dsh-projects": patch
---

内部结构整理（无行为变化）：**删除项目**从 `service.js`（4930 → 4708 行）抽成
`lib/project-deletion.js` —— 影响面预览 + 事务化删除（校验 → 宿主定时对账 → manifest → 搬内容 →
改 manifest → 删记录，任一失败回滚）。顺序与回滚逻辑集中在一处；五条源码守卫跟着搬家。
