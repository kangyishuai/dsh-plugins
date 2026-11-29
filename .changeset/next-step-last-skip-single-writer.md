---
"@kangyishuai/dsh-next-step": patch
---

内部整理（无行为变化）：`lastSkip`（「为什么没出卡片」）收敛为**唯一写入点** `setLastSkip(kind, reason)`。
此前 4 个方法各写一份对象字面量，其中三处漏了 160 字截断，同一块面板上有的原因被截断、有的铺满一行。
