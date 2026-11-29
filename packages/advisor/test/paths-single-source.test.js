// @ts-check
// 契约：**插件目录名只有一处权威**（`paths.js` 的 `PLUGIN_DIR` / `pluginDataDir`）。
//
// 以前账本、预算池、决策日志各自写死 `"advisor"`：改目录名要同时改三处，漏一处就会出现
// 「预算记在 A 目录、账本读 B 目录」的静默错位——数据看起来「丢了」，其实是写歪了。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { PLUGIN_DIR, pluginDataDir } from "../lib/paths.js";

const here = dirname(fileURLToPath(import.meta.url));
const libDir = join(here, "..", "lib");

test("pluginDataDir 就是 <dataRoot>/<PLUGIN_DIR>", () => {
  assert.equal(PLUGIN_DIR, "advisor");
  assert.equal(pluginDataDir("/tmp/data"), join("/tmp/data", "advisor"));
});

test('没有模块再自己拼 <home>"advisor" 或 join(home, "advisor")', () => {
  const offenders = [];
  for (const name of readdirSync(libDir)) {
    if (!name.endsWith(".js") || name === "client.js" || name === "paths.js") continue;
    const source = readFileSync(join(libDir, name), "utf8");
    if (/join\(\s*(options\.)?home\s*,\s*"advisor"\s*\)/u.test(source)) offenders.push(name);
  }
  assert.deepEqual(offenders, [], "目录名请从 paths.js 的 pluginDataDir 取");
});
