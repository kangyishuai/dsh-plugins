---
"@kangyishuai/dsh-advisor": patch
---

内部整理（无行为变化，除加载期降级）：**数据模型层**（RPC 返回值归一化与解释 / 设置草稿比较合并 /
金额与计数格式化 / 路由与回执解析，49 个纯函数，1,196 行）搬进同包 chunk
`lib/client.advisor-model.js`（ADR 0030 Stage 6g）。`client.js` 3,358 → 2,455 行（净 −903）。

按第 9 条铁律的正确切法：先扫副作用（`ctx.` / `React.useEffect` / `addEventListener`）排除，
只搬纯函数；13 个被设置分节共用的常量留在 client、chunk 用 deps 取；
client 侧用运行时解析的函数表（`deferredChunkTable`）接线，避免 stub 固化。

验证：`pnpm probe:client-chunk --plugin advisor` → 三片全 true；advisor 单测 264 pass；
**`pnpm smoke:advisor` 16 PASS / 0 FAIL**；`pnpm verify` V=0。
