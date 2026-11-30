// @ts-check
// **chunk 清单与实现的对账守卫**（ADR 0030）。
//
// 为什么需要：client 半已经按 ADR 0030 拆成多片 chunk（projects 16 片 + advisor 2 片 …），
// 文档里那张清单是「下一个 agent 的地图」。地图一过期就开始骗人（多一个没登记的，读者以为不存在；
// 少一个已删的，读者去找空文件）。这条守卫把 ADR 0030 里出现的 chunk 名与磁盘上的实际文件双向对账。
//
// 覆盖面：**所有包的 `lib/client.*.js`**（跨插件推广后不再只盯 projects）。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const ADR = join(ROOT, "docs", "adr", "0030-client-half-chunk-split.md");
// 只认真正的 chunk：`client.<name>.js`，且排除测试文件（`client.test.js` 之类）。
const CHUNK_NAME = /^client\.(?!test\.)[A-Za-z0-9._-]+\.js$/u;

/**
 * 文档里作为**示例**出现的文件名（命名规则讲解 / 代码片段），不是真实登记。
 * 新增示例名要加到这里并注明出处。
 */
const DOC_EXAMPLE_NAMES = new Set(["client.settings.js"]);

/** ADR 0030 正文/表格里出现的 chunk 名（反引号包住的文件名，可能带 `lib/` 前缀）。 */
function registeredChunks() {
  const text = readFileSync(ADR, "utf8");
  const rows = [...text.matchAll(/`(?:lib\/)?(client\.[A-Za-z0-9._-]+\.js)`/gu)]
    .map((m) => m[1])
    .filter((name) => CHUNK_NAME.test(name) && !DOC_EXAMPLE_NAMES.has(name));
  return new Set(rows);
}

/** 所有包 `lib/` 下真实存在的 chunk 文件名。 */
function actualChunks() {
  /** @type {Set<string>} */
  const out = new Set();
  for (const pkg of readdirSync(join(ROOT, "packages"), { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const lib = join(ROOT, "packages", pkg.name, "lib");
    if (!existsSync(lib)) continue;
    for (const name of readdirSync(lib)) {
      if (CHUNK_NAME.test(name)) out.add(name);
    }
  }
  return out;
}

test("ADR 0030 里提到的 chunk 与各包 lib/ 实际文件一致（多一个/少一个都红）", () => {
  const registered = registeredChunks();
  const actual = actualChunks();
  /** @type {string[]} */
  const problems = [];
  for (const name of actual) {
    if (!registered.has(name)) problems.push(`未登记：${name}（新增 chunk 要写进 ADR 0030）`);
  }
  for (const name of registered) {
    if (!actual.has(name)) problems.push(`已删除仍登记：${name}（删 chunk 要同步 ADR 0030）`);
  }
  assert.deepEqual(problems, []);
});
