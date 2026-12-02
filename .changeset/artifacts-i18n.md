---
"@kangyishuai/dsh-artifacts": minor
---

界面双语（中/英）：库视图、面板头部、版本比较 / 批注 / 加密分享三个浮层、回收站与行摘要的文案全部走 `ctx.locale` 字典（72 个键，zh/en 键集一致）。宿主没注入 locale 时回退中文，旧宿主行为不变。新增两条守卫：组件区禁止硬编码中文、zh/en 键集 parity。
