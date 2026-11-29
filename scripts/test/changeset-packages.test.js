// @ts-check
// 契约：**待发版说明（`.changeset/*.md`）里写的包名必须是真实存在的发布包**。
//
// 为什么：包名打错（例如把 `dsh-session-delete` 写成 `dsh-sessiondel`）在本地毫无症状——
// `pnpm verify` 全绿、PR 也能合，直到 `changesets/action` 在发版时才发现，而那时已经在发版流程里了
// （要么整轮 release 失败，要么那个包被静默跳过、版本号不推进）。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const BUMP_TYPES = ["patch", "minor", "major"];

/** 从 `packages/<dir>/package.json` 收集登记的包名（= 可发布包）。 */
function publishedNames() {
  /** @type {Set<string>} */
  const names = new Set();
  for (const dir of readdirSync(join(root, "packages"))) {
    const path = join(root, "packages", dir, "package.json");
    if (!existsSync(path)) continue;
    names.add(String(JSON.parse(readFileSync(path, "utf8")).name));
  }
  return names;
}

test("每个 changeset 的包名与 bump 类型都合法", () => {
  const known = publishedNames();
  assert.ok(known.size >= 8, `只找到 ${known.size} 个包名，解析可能失效`);
  /** @type {string[]} */
  const problems = [];
  const dir = join(root, ".changeset");
  for (const file of readdirSync(dir).filter(
    (name) => name.endsWith(".md") && name !== "README.md",
  )) {
    const text = readFileSync(join(dir, file), "utf8");
    const frontmatter = /^---\n([\s\S]*?)\n---/u.exec(text);
    if (!frontmatter) {
      problems.push(`${file}: 没有 frontmatter（发版时会被 changesets 忽略）`);
      continue;
    }
    const entries = [...frontmatter[1].matchAll(/"([^"]+)":\s*([a-z]+)/gu)];
    if (entries.length === 0) {
      problems.push(`${file}: frontmatter 里没有任何包`);
      continue;
    }
    for (const [, name, bump] of entries) {
      if (!known.has(String(name))) problems.push(`${file}: 未知包名「${name}」`);
      if (!BUMP_TYPES.includes(String(bump))) problems.push(`${file}: 未知 bump 类型「${bump}」`);
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("每个 changeset 都有非空正文（否则发版日志里是一条空白）", () => {
  /** @type {string[]} */
  const problems = [];
  const dir = join(root, ".changeset");
  for (const file of readdirSync(dir).filter(
    (name) => name.endsWith(".md") && name !== "README.md",
  )) {
    const text = readFileSync(join(dir, file), "utf8");
    const body = text.replace(/^---\n[\s\S]*?\n---\n/u, "").trim();
    if (body.length === 0) problems.push(`${file}: 正文为空`);
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});
