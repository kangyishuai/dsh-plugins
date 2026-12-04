// @ts-check
// 契约：架构地图 §2.1 里列出的模块文件**必须真实存在**，且**行数与磁盘一致**。
//
// 为什么：ARCH016 守的是反方向（每个 lib 文件都要被列出来）；但「列了但文件已经不存在」
// 没人查——地图上留着一个删掉的模块，会让并行 agent 按旧结构去找位置（「这个文件在哪？」
// 或更糟：以为某能力还在、去改它）。删除模块时最容易被忘掉的一步就是同步地图。
//
// 行数这条是 2026-12-01 补的：整张表的行数已经漂移（大多 ±1，个别差几十行）——读者会
// 按它判断「这个文件多大 / 还能不能再加」，而漂移没有任何守卫会喊。现在由本用例机械核对。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** README §2.1 里每个包列出的模块文件名。 */
function listedModules() {
  const doc = readFileSync(join(root, "docs", "architecture", "README.md"), "utf8");
  const section = /## 2\.1[\s\S]*?(?=\n## 2\.2|\n## 3)/u.exec(doc)?.[0] ?? "";
  /** @type {Array<{ pkg: string, names: string[] }>} */
  const out = [];
  for (const block of section.split(/### /u).slice(1)) {
    const pkg = block.split("（")[0].trim().split("\n")[0];
    if (pkg === "") continue;
    const names = [
      ...new Set([...block.matchAll(/`([\w./-]+\.js)`/gu)].map((match) => String(match[1]))),
    ];
    out.push({ pkg, names });
  }
  return out;
}

test("§2.1 列出的模块文件都存在（删除模块时地图要同步）", () => {
  const listed = listedModules();
  assert.ok(listed.length >= 8, `只解析到 ${listed.length} 个包小节，解析可能失效`);
  /** @type {string[]} */
  const problems = [];
  for (const { pkg, names } of listed) {
    const libDir = join(root, "packages", pkg, "lib");
    if (!existsSync(libDir)) {
      problems.push(`§2.1 有 ${pkg} 小节，但 packages/${pkg}/lib 不存在`);
      continue;
    }
    /** @type {string[]} */
    const libFiles = readdirSync(libDir, { recursive: true })
      .filter((name) => typeof name === "string" && name.endsWith(".js"))
      .map((name) => String(name));
    for (const name of names) {
      if (!libFiles.includes(name))
        problems.push(`${pkg}: §2.1 列了 ${name}，但 lib 里没有这个文件`);
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

/** §2.1 表格行里 `| 行数 | \`file.js\` |` 的声明值。 */
function listedSizes() {
  const doc = readFileSync(join(root, "docs", "architecture", "README.md"), "utf8");
  const section = /## 2\.1[\s\S]*?(?=\n## 2\.2|\n## 3)/u.exec(doc)?.[0] ?? "";
  /** @type {Array<{ pkg: string, name: string, size: number }>} */
  const out = [];
  let pkg = "";
  for (const line of section.split("\n")) {
    const heading = /^### ([a-z][a-z0-9-]*)/u.exec(line);
    if (heading) {
      pkg = String(heading[1]);
      continue;
    }
    const row = /^\|\s*(\d+)\s*\|\s*`([\w./-]+\.js)`/u.exec(line);
    if (!row || pkg === "") continue;
    out.push({ pkg, name: String(row[2]), size: Number(row[1]) });
  }
  return out;
}

test("§2.1 表格里的行数与磁盘一致（搬迁后要同步地图）", () => {
  const rows = listedSizes();
  assert.ok(rows.length >= 40, `只解析到 ${rows.length} 行带行数的模块行，解析可能失效`);
  /** @type {string[]} */
  const problems = [];
  for (const { pkg, name, size } of rows) {
    const path = join(root, "packages", pkg, "lib", name);
    if (!existsSync(path)) continue; // 文件本身由上一个用例负责
    const actual = readFileSync(path, "utf8").split("\n").length - 1;
    if (actual !== size) problems.push(`${pkg}/${name}: 表里 ${size}，实际 ${actual}`);
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

/** README §2.2 里列出的工具链共享模块文件名。 */
function listedToolchainModules() {
  const doc = readFileSync(join(root, "docs", "architecture", "README.md"), "utf8");
  const section = /## 2\.2[\s\S]*?(?=\n## 2\.2|\n## 3)/u.exec(doc)?.[0] ?? "";
  return [
    ...new Set(
      [...section.matchAll(/\|\s*`([\w./-]+\.mjs)`\s*\|/gu)].map((match) => String(match[1])),
    ),
  ];
}

test("§2.2 工具链共享模块清单与 scripts/lib 双向一致", () => {
  const listed = listedToolchainModules();
  assert.ok(listed.length >= 20, `只解析到 ${listed.length} 个模块，§2.2 解析可能失效`);
  const libDir = join(root, "scripts", "lib");
  const actual = readdirSync(libDir)
    .filter((name) => name.endsWith(".mjs"))
    .sort();
  const missing = actual.filter((name) => !listed.includes(name));
  const extra = listed.filter((name) => !actual.includes(name));
  assert.deepEqual(
    { missing, extra },
    { missing: [], extra: [] },
    `§2.2 与 scripts/lib 目录不一致：\n缺登记: ${missing.join(", ")}\n已删除: ${extra.join(", ")}`,
  );
});
