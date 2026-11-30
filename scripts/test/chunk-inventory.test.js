// @ts-check
// **chunk 清单与实现的对账守卫**（ADR 0030 收口）。
//
// 为什么需要：client 半已经拆成 16 片 chunk，文档里那张清单表是「下一个 agent 的地图」。
// 地图一过期就开始骗人（多一个没登记的，读者以为不存在；少一个已删的，读者去找空文件）。
// 这条守卫把「ADR 0030 的清单表」与「lib/ 下真实存在的 client.*.js」对账。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const LIB = join(ROOT, "packages", "projects", "lib");
const ADR = join(ROOT, "docs", "adr", "0030-client-half-chunk-split.md");

/** ADR 清单表里登记的 chunk 文件名（表格行以 `| \`client.` 开头）。 */
function registeredChunks() {
  const text = readFileSync(ADR, "utf8");
  // 表格被格式化工具对齐过（列内补空格），所以 `|` 前允许任意空白。
  const rows = [...text.matchAll(/\| `(client\.[A-Za-z0-9._-]+\.js)`\s+\|/gu)].map((m) => m[1]);
  return new Set(rows);
}

/** 磁盘上真实存在的 chunk。 */
function actualChunks() {
  return readdirSync(LIB)
    .filter((name) => /^client\.[A-Za-z0-9._-]+\.js$/u.test(name))
    .map((name) => name)
    .sort();
}

test("ADR 0030 的 chunk 清单与 lib/ 实际文件一致（多一个/少一个都红）", () => {
  const registered = registeredChunks();
  const actual = new Set(actualChunks());
  /** @type {string[]} */
  const problems = [];
  for (const name of actual) {
    if (!registered.has(name))
      problems.push(`未登记：${name}（新增 chunk 要写进 ADR 0030 的清单表）`);
  }
  for (const name of registered) {
    if (!actual.has(name)) problems.push(`已删除仍登记：${name}（删 chunk 要同步清单表）`);
  }
  assert.deepEqual(problems, []);
});
