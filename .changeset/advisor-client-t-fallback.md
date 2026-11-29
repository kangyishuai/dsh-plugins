---
"@kangyishuai/dsh-advisor": patch
---

内部整理（无行为变化）：client 半里「槽位 props 没有 `t` 时的兜底」此前有 4 份拷贝
（3 份 `passthroughKey` + 1 份 `fallbackTranslate`，其实是同一策略），收敛成一个 `tOf(props)`；
兜底语义写在一处——**原样返回键，宁可显示键名也不假装翻译过**。
