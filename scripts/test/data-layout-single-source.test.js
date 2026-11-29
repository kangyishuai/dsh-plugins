// @ts-check
// 契约：**目录名只在 `paths.js` 里出现一次**（每个插件包各自的数据布局）。
//
// 为什么：目录名（`artifacts/`、`artifacts-trash/`、`session-trash/` …）是数据布局的一部分。
// 同一个名字写在两个文件里时，改布局漏改一处**不会报错**——只会让「读 A 目录、写 B 目录」，
// 用户看到的是「数据没了」。第 59 轮（advisor）、第 81 轮（btw）都是这个模式。
//
// 判定口径：把 `paths.js` 里以 `join(<...>, "名字")` 形式出现的目录名当成**该包的布局词表**，
// 然后检查其它 host 文件有没有再用 `join(..., "同一个名字")` 手拼。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** 从一个文件里抽出 `join(<...>, "x")` 形式用到的目录名。 @param {string} text */
function joinedNames(text) {
  /** @type {Set<string>} */
  const names = new Set();
  for (const match of text.matchAll(/join\(\s*[^,)]+,\s*"([a-z][a-z0-9-]+)"/gu)) {
    names.add(String(match[1]));
  }
  return names;
}

/**
 * 该包的布局词表：`join(..., "x")` 里的字面量 + `PLUGIN_DIR` 的值 + 由它派生的
 * `` `${PLUGIN_DIR}<后缀>` `` 形式（例如 `artifacts-trash`）。
 * @param {string} text
 * @returns {Set<string>}
 */
function layoutNames(text) {
  const names = joinedNames(text);
  const pluginDir = /export const PLUGIN_DIR = "([a-z][a-z0-9-]+)";/u.exec(text);
  if (pluginDir !== null) {
    names.add(String(pluginDir[1]));
    for (const match of text.matchAll(/`\$\{PLUGIN_DIR\}([a-z-]*)`/gu)) {
      names.add(`${pluginDir[1]}${String(match[1])}`);
    }
  }
  return names;
}

test("其它 host 文件不许手拼 paths.js 已经拥有的目录名", () => {
  /** @type {string[]} */
  const offenders = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    const libDir = join(root, "packages", pkg, "lib");
    /** @type {string[]} */
    let files;
    try {
      files = readdirSync(libDir, { recursive: true }).filter(
        (name) => typeof name === "string" && name.endsWith(".js"),
      );
    } catch {
      continue;
    }
    if (!files.includes("paths.js")) continue;
    const names = layoutNames(readFileSync(join(libDir, "paths.js"), "utf8"));
    if (names.size === 0) continue;
    for (const name of files) {
      if (name === "paths.js" || name.endsWith("client.js")) continue;
      const source = readFileSync(join(libDir, name), "utf8");
      for (const used of joinedNames(source)) {
        if (names.has(used)) offenders.push(`${pkg}/lib/${name}: "${used}"`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `这些文件手拼了 paths.js 已有的目录名（布局改名时会漏改）：${offenders.join(", ")}`,
  );
});
