// @ts-check
// 契约：**locale 里没有「没人用」的键**（`meta` 子树例外，那是宿主读的插件身份）。
//
// 为什么：locale 是双语的（zh/en 成对维护），多一个键要维护两遍，而且它不会报错——
// 只会在翻译、校对、体积上白花力气。第 126 轮就这么清掉了一个（`btw.answer.questionHeading`，
// 两年前的重启文案改版后留下的）。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/**
 * 由**宿主**读取、本仓库代码不会引用它的命名空间。
 * 目前只有 `meta`（插件 title/description，设置页与插件列表用）。
 */
const HOST_CONSUMED = ["meta."];

/** 摊平一个 locale 对象成点号键。 @param {Record<string, any>} table @param {string} [prefix] @returns {string[]} */
function flatten(table, prefix = "") {
  /** @type {string[]} */
  const out = [];
  for (const [key, value] of Object.entries(table)) {
    if (value !== null && typeof value === "object")
      out.push(...flatten(value, `${prefix}${key}.`));
    else out.push(`${prefix}${key}`);
  }
  return out;
}

test("locale 里的键都在该包代码/测试里被引用过", () => {
  /** @type {string[]} */
  const problems = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    const zhPath = join(root, "packages", pkg, "locale", "zh.json");
    if (!existsSync(zhPath)) continue;
    const keys = flatten(JSON.parse(readFileSync(zhPath, "utf8")));
    /** @type {string} */
    let corpus = "";
    for (const dir of ["lib", "test"]) {
      const abs = join(root, "packages", pkg, dir);
      if (!existsSync(abs)) continue;
      for (const file of readdirSync(abs, { recursive: true })) {
        if (typeof file === "string" && file.endsWith(".js")) {
          corpus += readFileSync(join(abs, file), "utf8");
        }
      }
    }
    for (const key of keys) {
      if (HOST_CONSUMED.some((prefix) => key.startsWith(prefix))) continue;
      const last = key.split(".").pop() ?? key;
      if (!corpus.includes(key) && !corpus.includes(last))
        problems.push(`${pkg}: locale 键「${key}」没人引用`);
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});
