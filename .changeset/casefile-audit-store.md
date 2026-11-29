---
"@kangyishuai/dsh-casefile": patch
---

内部整理（无行为变化）：项目内与数据根级两种审计的读写实现（原本各抄一份、连坏行容错都抄两遍）
收敛到 `core/audit-store.js` 的单一实现。`store.js` 676 → 645 行；`store.audit*` 四个公开面保留为
一行委托（调用点 31 处，且它是 casefile 内部的公共面）。
