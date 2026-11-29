// @ts-check
// 契约：`artifacts` 的**跨插件错误码**必须与 `docs/plugin-conventions.md §8.4` 的表格一一对应。
//
// 为什么：这是本仓库唯一对外发布过的 Remote 契约（`artifacts/2`），
// 别的插件（projects 的 Library）会按 code 分支做降级。两端任何一侧变了而另一侧没变，
// 表现都是「调用方按旧 code 判断、走进了错误的降级分支」——本地测试全绿。

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** 实现里抛出的 `artifacts/<code>` 集合。 */
function emittedCodes() {
  const dir = join(root, "packages", "artifacts", "lib");
  /** @type {string[]} */
  const files = readdirSync(dir, { recursive: true })
    .filter(
      (name) => typeof name === "string" && name.endsWith(".js") && !name.endsWith("client.js"),
    )
    .map((name) => String(name));
  /** @type {Set<string>} */
  const codes = new Set();
  for (const file of files) {
    const source = readFileSync(join(dir, file), "utf8");
    for (const match of source.matchAll(/"(artifacts\/[a-z-]+)"/gu)) codes.add(String(match[1]));
  }
  return codes;
}

/** §8.4 表格里声明的错误码（只取表格行，避免把方法名当成错误码）。 */
function documentedCodes() {
  const source = readFileSync(join(root, "docs", "plugin-conventions.md"), "utf8");
  // 只取 §8.4「错误码与降级」这一节：区段外还有方法名表格，格式相同、语义不同。
  const section = /### 8\.4[\s\S]*?(?=\n#{2,3} |$)/u.exec(source)?.[0] ?? "";
  /** @type {Set<string>} */
  const codes = new Set();
  for (const match of section.matchAll(/^\|\s*`(artifacts\/[a-z-]+)`\s*\|/gmu)) {
    codes.add(String(match[1]));
  }
  return codes;
}

test("artifacts 的错误码与 §8.4 表格双向一致", () => {
  const emitted = emittedCodes();
  const documented = documentedCodes();
  assert.ok(emitted.size >= 6, `实现里只找到 ${emitted.size} 个错误码，解析可能失效`);
  assert.ok(documented.size >= 6, `文档里只找到 ${documented.size} 个错误码，解析可能失效`);
  const undocumented = [...emitted].filter((code) => !documented.has(code));
  const unimplemented = [...documented].filter((code) => !emitted.has(code));
  assert.deepEqual(
    { undocumented, unimplemented },
    { undocumented: [], unimplemented: [] },
    `实现有但文档没写：${undocumented.join(", ") || "(无)"}；文档有但实现没发：${unimplemented.join(", ") || "(无)"}`,
  );
});
