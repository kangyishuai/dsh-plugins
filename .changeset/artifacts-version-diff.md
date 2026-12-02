---
"@kangyishuai/dsh-artifacts": minor
---

v0.3 第一步：新增 `artifacts/diff` —— 比较同一工件的两版文本，返回**有界**差异（`hunks` 带上下文行、`added`/`removed` 为全文口径、超限显式 `truncated`）。只支持文本类型，二进制给 `artifacts/unsupported`；契约方法表（§8.3）与单测同步。

同批还有 `artifacts/annotate`（v0.3 批注）：给某一版留一句话，单条 ≤500 字、单工件 ≤100 条，存 `notes.json`（与 meta 分离，损坏不覆盖）；`artifacts/latest` 附带 `notes` 摘要。
