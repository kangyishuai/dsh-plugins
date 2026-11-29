// @ts-check
// 契约：**每个「设置文件」模块都必须声明结构版本，并把它写进默认值与归一回执**。
//
// 为什么：没有 schemaVersion 时，「旧文件里的旧默认值」和「用户显式选择的值」无法区分——
// 改默认值就等于改用户设置（btw / next-step 都踩过，于是补了版本号与迁移）。这条测试让
// 新插件一开始就带上版本号，也防止已有插件把版本号删掉。
//
// 判定口径：文件里出现 `SETTINGS_FILE` 的 `lib/settings.js` 才算「设置文件模块」。
// （projects 的设置存在自己的 store 里，不走设置文件，因此不在本契约范围内。）
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** @returns {Array<{ plugin: string, source: string }>} */
function settingsFileModules() {
  /** @type {Array<{ plugin: string, source: string }>} */
  const modules = [];
  for (const plugin of readdirSync(join(root, "packages"))) {
    const rel = join(root, "packages", plugin, "lib", "settings.js");
    let source;
    try {
      source = readFileSync(rel, "utf8");
    } catch {
      continue;
    }
    if (!source.includes("SETTINGS_FILE")) continue;
    modules.push({ plugin, source });
  }
  return modules;
}

test("每个设置文件模块都声明 SETTINGS_SCHEMA_VERSION", () => {
  const modules = settingsFileModules();
  assert.ok(modules.length >= 3, `只找到 ${modules.length} 个设置文件模块，判定口径可能失效`);
  const missing = modules
    .filter(({ source }) => !/export const SETTINGS_SCHEMA_VERSION = \d+;/u.test(source))
    .map(({ plugin }) => plugin);
  assert.deepEqual(missing, [], `这些插件没有声明设置结构版本：${missing.join(", ")}`);
});

test("默认设置里带 schemaVersion（读到旧文件时能补齐）", () => {
  for (const { plugin, source } of settingsFileModules()) {
    const block = /export const DEFAULT_SETTINGS = Object\.freeze\(\{([\s\S]*?)\n\}\);/u.exec(
      source,
    );
    if (block === null) continue; // 不是 freeze 形态的模块跳过（btw/next-step 用函数造默认值）
    assert.match(
      block[1],
      /schemaVersion:/u,
      `${plugin} 的 DEFAULT_SETTINGS 没有 schemaVersion 字段`,
    );
  }
});
