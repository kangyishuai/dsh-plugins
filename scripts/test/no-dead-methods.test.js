// @ts-check
// 契约：**服务类里不许留「零调用的方法」**（除了显式声明为 Remote 的）。
//
// 为什么：T13 那轮「删 11 条无人调的 Remote 声明（方法保留）」留下了一个 31 行的
// `projects.threadStats()`——声明删了、实现忘了删，全仓再无人调用，文档却还在描述它。
// 这类死代码看起来像活代码，只有靠机械扫描才能发现（第 106 轮手动扫出来的）。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** 全仓源码文本（包 + scripts），用于统计调用点。 */
function corpus() {
  const files = execFileSync("git", ["ls-files", "packages", "scripts"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter((name) => /\.(js|mjs)$/u.test(name));
  return files.map((name) => [name, readFileSync(join(root, name), "utf8")]);
}

/**
 * 不计入「零调用」的方法：生命周期钩子、Web 框架约定的入口、被字符串派发的。
 * 新增时请写明为什么它不是死代码。
 */
const ALLOWED = new Set([
  // 宿主要求的 service 生命周期方法（由 Cordis 按名字调用）。
  "start",
  "stop",
  "dispose",
  "apply",
]);

test("服务类里没有零调用的方法（Remote 与生命周期钩子除外）", () => {
  const sources = corpus();
  /** @type {string[]} */
  const dead = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    const libDir = join(root, "packages", pkg, "lib");
    /** @type {string[]} */
    let libs;
    try {
      libs = readdirSync(libDir).filter(
        (name) => name.endsWith(".js") && !name.endsWith("client.js"),
      );
    } catch {
      continue;
    }
    for (const lib of libs) {
      const rel = `packages/${pkg}/lib/${lib}`;
      const src = readFileSync(join(root, rel), "utf8");
      if (!/class /u.test(src)) continue;
      for (const match of src.matchAll(/^ {2}(?:async )?([a-zA-Z0-9_$]+)\([^)]*\) \{$/gmu)) {
        const name = match[1];
        if (name === "constructor" || ALLOWED.has(name)) continue;
        if (new RegExp(`declareRemote\\(\\w+,\\s*"${name}"\\)`, "u").test(src)) continue;
        // 统计全仓调用点：普通调用 `name(` 与可选调用 `name?.(` 都算。
        const callPattern = new RegExp(`\\b${name}\\s*\\??\\.?\\s*\\(`, "gu");
        let refs = 0;
        for (const [, text] of sources) refs += (text.match(callPattern) ?? []).length;
        if (refs <= 1) dead.push(`${rel}: ${name}`);
      }
    }
  }
  assert.deepEqual(
    dead,
    [],
    `这些方法零调用（删掉，或加进本测试的 ALLOWED 并说明用途）：\n${dead.join("\n")}`,
  );
});
