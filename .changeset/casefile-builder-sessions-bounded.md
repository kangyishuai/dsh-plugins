---
"@kangyishuai/dsh-casefile": patch
---

修复（磁盘无界增长）：builder 会话索引 `builder-sessions.jsonl` 现在**去重 + 有上限压缩**。
此前每个 builder 会话无条件追加一行（重复 id 也再写），文件只增不减，而读取要整文件解析。
现在同一 id 不重复记；文件超过 256 KiB 时压回「最新 5000 条唯一 id」
（用途只是拦住还在跑的 builder 会话，不需要全部历史）。
