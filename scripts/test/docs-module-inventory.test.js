// @ts-check
// 契约：架构地图 §2.1 里列出的模块文件**必须真实存在**。
//
// 为什么：ARCH016 守的是反方向（每个 lib 文件都要被列出来）；但「列了但文件已经不存在」
// 没人查——地图上留着一个删掉的模块，会让并行 agent 按旧结构去找位置（「这个文件在哪？」
// 或更糟：以为某能力还在、去改它）。删除模块时最容易被忘掉的一步就是同步地图。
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
  const section = /## 2\.1[\s\S]*?(?=\n## 3)/u.exec(doc)?.[0] ?? "";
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
