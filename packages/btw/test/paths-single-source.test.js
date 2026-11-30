// @ts-check
// 契约：插件目录名（`btw`）**只在 `paths.js` 出现一次**。
//
// 为什么：目录名原在 `paths.js` 与 `settings.js` 各写一份。改目录名时漏改一处不会报错，
// 只会让「设置写进 A 目录、历史读 B 目录」——数据看着「丢了」，其实是写歪了。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { btwRoot, historyFile, PLUGIN_DIR } from "../lib/paths.js";
import { settingsPath } from "../lib/settings.js";

const here = dirname(fileURLToPath(import.meta.url));
const libDir = join(here, "..", "lib");

test("PLUGIN_DIR 是目录名的唯一权威，路径助手都由它推导", () => {
  assert.equal(PLUGIN_DIR, "btw");
  assert.equal(btwRoot("/data"), "/data/btw");
  assert.equal(settingsPath("/data"), "/data/btw/settings.json");
  assert.ok(historyFile("/data", "s1")?.startsWith("/data/btw/"));
});

test('其它 lib 文件不许再出现字面量 "btw" 作为目录名', () => {
  /** @type {string[]} */
  const offenders = [];
  for (const name of readdirSync(libDir)) {
    // client 半（含 chunk）允许出现 `/btw`（那是命令文本）；这里只查领域模块。
    if (!name.endsWith(".js") || name === "paths.js") continue;
    if (/^client(\.[A-Za-z0-9._-]+)?\.js$/u.test(name)) continue;
    const source = readFileSync(join(libDir, name), "utf8");
    // 只找「当作路径片段用」的形态：join(..., "btw") 或 "/btw" 字面量
    if (/join\([^)]*"btw"/u.test(source) || /"\/btw"/u.test(source)) offenders.push(name);
  }
  assert.deepEqual(offenders, [], `这些文件自己拼了插件目录名：${offenders.join(", ")}`);
});
