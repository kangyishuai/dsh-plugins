---
"@kangyishuai/dsh-projects": patch
---

内部整理（无行为变化）：ADR 0030 拆分路线**收口**。

- `ProjectDetail` 剩余部分整理成有分区的「接线」形态（三个状态 hook → 各 chunk 的 ctx →
  元素产出（按依赖顺序）→ 渲染），新增接线总览注释；
- ADR 0030 增加**收口小节**：16 片 chunk 的清单表 + 「新增一个 chunk 的标准动作」6 步 +
  全程沉淀的三条铁律；
- 新增守卫 `scripts/test/chunk-inventory.test.js`：ADR 0030 的 chunk 清单表与 `lib/client.*.js`
  实际文件**双向对账**（负向验证过：加一个未登记 chunk 立即红）。

最终数字：`client.js` 18,765 → 8,047 行（−54.2%），16 片 chunk，真机 16/16 通过、`data-slot-error` = 0。
