---
"@kangyishuai/dsh-artifacts": patch
---

恢复的页签指向**已删除**的工件时，回落到库视图并清掉 localStorage 里的死 id（以前会停在"not found"错误态，且每次都重复尝试）。显式带 `params.id` 打开的页签仍然显示错误，不会被静默切走。
