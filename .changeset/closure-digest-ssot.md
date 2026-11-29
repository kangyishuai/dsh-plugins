---
"@kangyishuai/dsh-casefile": patch
---

证据时效与内容哈希各自收敛到唯一实现（无行为变化）：

- `core/closure.js`：24 小时时效（`CHECK_TTL_MS`）与「时间戳 → 年龄」（`ageOfTimestamp`）此前在
  三个闸门里各写一遍；逐义务关闭的判定也抽成纯函数 `evaluateObligationClosure`（可直接单测）。
  顺手修掉 `Date.parse(value ?? 0)` 的隐式巧合（V8 把 `"0"` 解析成 2000-01-01，不是 NaN）。
- 内容哈希统一走 `core/digest.js`（新增 `hashBytes`）：CLI 检查的文件哈希、产物去重、
  工具面哈希、导出包摘要不再各写 `createHash("sha256")`。
