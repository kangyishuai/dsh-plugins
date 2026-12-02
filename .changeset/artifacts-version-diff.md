---
"@kangyishuai/dsh-artifacts": minor
---

v0.3 第一步：新增 `artifacts/diff` —— 比较同一工件的两版文本，返回**有界**差异（`hunks` 带上下文行、`added`/`removed` 为全文口径、超限显式 `truncated`）。只支持文本类型，二进制给 `artifacts/unsupported`；契约方法表（§8.3）与单测同步。

同批还有 `artifacts/annotate`（v0.3 批注）：给某一版留一句话，单条 ≤500 字、单工件 ≤100 条，存 `notes.json`（与 meta 分离，损坏不覆盖）；`artifacts/latest` 附带 `notes` 摘要。

以及 `artifacts/share`（v0.3 加密分享）：把某一版导出成**自包含加密 HTML**（AES-256-GCM；口令模式 PBKDF2 600k 次、链接模式密钥放 URL fragment），失败统一报「无法解密」不给预言机。README 须写明它是「传输层信封」而非访问控制。

顺带把两条 backlog 收掉：`latest` 在 `since === 最新版` 时只读 meta（不再读整版正文）；封面响应带 `ETag`，`If-None-Match` 命中回 304。

**契约升级 `artifacts/3`**：`list` 默认只回前 200 条（上限 1000），响应新增 `limit` / `hasMore`；库视图在还有更多时给出提示。加可选字段本可不动契约号，但默认语义变了，所以显式 +1 让调用方能探测。
