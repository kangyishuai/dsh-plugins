// @ts-check
// 契约：**实现的每一条架构规则都要写进架构文档，反之亦然**。
//
// 为什么：`check-architecture.mjs` 里的规则是逐步加的（16 条里有一半是后续轮次补的），
// 而文档表格靠人工同步——漏写一条不会报错，代价是「并行 agent 按文档写代码、被第 N 条规则拦下」，
// 或者更糟：文档写了某条规则，实际检查器里根本没有。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** 检查器里实际会报的规则 ID（`report("error", "ARCH0xx", …)` 的第二个参数）。 */
function implemented() {
  const source = readFileSync(join(root, "scripts", "check-architecture.mjs"), "utf8");
  const ids = new Set();
  for (const match of source.matchAll(/report\(\s*"[a-z]+"\s*,\s*"(ARCH\d{3})"/gu)) {
    ids.add(String(match[1]));
  }
  return ids;
}

/** 文档表格里声明的规则 ID（`| ARCH0xx | …`）。 */
function documented() {
  const source = readFileSync(join(root, "docs", "architecture", "README.md"), "utf8");
  const ids = new Set();
  for (const match of source.matchAll(/^\|\s*(ARCH\d{3})\s*\|/gmu)) {
    ids.add(String(match[1]));
  }
  return ids;
}

test("检查器实现的规则与 README §3 表格里的规则完全一致", () => {
  const impl = implemented();
  const doc = documented();
  const missingInDoc = [...impl].filter((id) => !doc.has(id));
  const missingInCode = [...doc].filter((id) => !impl.has(id));
  assert.deepEqual(
    { missingInDoc, missingInCode },
    { missingInDoc: [], missingInCode: [] },
    `文档缺：${missingInDoc.join(", ") || "(无)"}；检查器缺：${missingInCode.join(", ") || "(无)"}`,
  );
  // 规则数量本身也是一个信号：突然变多意味着这一轮加了规则，应该同步更新「规则条数」的描述。
  assert.ok(impl.size >= 10, `只找到 ${impl.size} 条规则，解析逻辑可能失效`);
});

test("每条规则在检查器的单测里都被提到过", () => {
  const impl = implemented();
  const tests = readFileSync(join(root, "scripts", "test", "check-architecture.test.js"), "utf8");
  const missing = [...impl].filter((id) => !tests.includes(id));
  assert.deepEqual(
    missing,
    [],
    `这些规则在 check-architecture.test.js 里没有用例：${missing.join(", ")}`,
  );
});
