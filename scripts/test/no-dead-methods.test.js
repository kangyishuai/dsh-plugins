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

test("client 半的样式表里没有「只定义、从不使用」的键", () => {
  // 与「死方法」同一类问题：样式键定义了没人用，行数白占着，而且会让读的人以为那段 UI 还在。
  // projects/client.js 第 115 轮就清掉了 3 个（threadChip 13 行、chipMeta、detailHead）。
  /** @type {string[]} */
  const dead = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    /** @type {string} */
    let source;
    try {
      source = readFileSync(join(root, "packages", pkg, "lib", "client.js"), "utf8");
    } catch {
      continue;
    }
    // chunk 里也能用 `deps.styles`（ADR 0030）：统计使用次数时要把同目录 chunk 一起算上，
    // 否则「样式键搬去被 chunk 使用」会被误判成死键（第 202 轮实测）。
    const libDir = join(root, "packages", pkg, "lib");
    let corpus = source;
    for (const name of readdirSync(libDir)) {
      if (/^client\.[A-Za-z0-9._-]+\.js$/u.test(name)) {
        corpus += `\n${readFileSync(join(libDir, name), "utf8")}`;
      }
    }
    const match = /(?:var|const|let) styles = \{/u.exec(source);
    if (!match) continue;
    const start = match.index + match[0].length;
    let depth = 1;
    let index = start;
    while (index < source.length && depth > 0) {
      if (source[index] === "{") depth += 1;
      else if (source[index] === "}") depth -= 1;
      index += 1;
    }
    const body = source.slice(start, index - 1);
    for (const key of [...body.matchAll(/(?:^|\n)\s{2,}([A-Za-z0-9_$-]+):\s*\{/gu)].map(
      (item) => item[1],
    )) {
      const refs = (corpus.match(new RegExp(`\\b${key}\\b`, "gu")) ?? []).length;
      if (refs <= 1) dead.push(`${pkg}/client.js: styles.${key}`);
    }
  }
  assert.deepEqual(dead, [], `这些样式键只定义、没人用（删掉能省行数）：${dead.join(", ")}`);
});
