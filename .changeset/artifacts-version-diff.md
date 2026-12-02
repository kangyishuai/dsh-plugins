---
"@kangyishuai/dsh-artifacts": minor
---

v0.3 第一步：新增 `artifacts/diff` —— 比较同一工件的两版文本，返回**有界**差异（`hunks` 带上下文行、`added`/`removed` 为全文口径、超限显式 `truncated`）。只支持文本类型，二进制给 `artifacts/unsupported`；契约方法表（§8.3）与单测同步。
