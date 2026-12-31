// @ts-check
// 契约（两个方向）：
// 1. **README 里提到的每个 DSH 版本都必须有对应的 `docs/runtime/<版本>.md`** ——
//    「在 rc.6 上验证过」这种话如果没有勘察记录，就是无法复核的承诺。
// 2. **每个 `docs/runtime/*.md` 都必须被别处链接** —— 没人链接的勘察记录等于丢了。
//
// 为什么：这两条都是「文档与证据」的关系，且都是人工维护。版本号写错一位（rc.5 → rc.6）
// 不会有任何检查报错，而它直接影响用户「能不能在我的版本上用」的判断。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scanDshVersionReferences } from "../lib/dsh-version.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** `docs/runtime/` 下已有的版本号。 */
function documentedVersions() {
  return new Set(
    readdirSync(join(root, "docs", "runtime"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.replace(".md", "")),
  );
}

/** 被 git 跟踪的 Markdown 全文。 */
function markdownCorpus() {
  const files = execFileSync("git", ["ls-files", "*.md"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  return files.map((file) => [file, readFileSync(join(root, file), "utf8")]);
}

test("README 里提到的 DSH 版本都有勘察记录", () => {
  const documented = documentedVersions();
  /** @type {string[]} */
  const problems = [];
  for (const [file, text] of markdownCorpus()) {
    if (!file.startsWith("packages/") && !file.startsWith("README")) continue;
    if (!/README/.test(file)) continue;
    for (const reference of scanDshVersionReferences(text)) {
      if (!reference.valid || !documented.has(reference.version))
        problems.push(
          `${file}: 提到 ${reference.version}，但没有 docs/runtime/${reference.version}.md`,
        );
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("每个 runtime 勘察记录都被别处引用（没有孤儿文档）", () => {
  const documented = documentedVersions();
  assert.ok(documented.size >= 3, `只找到 ${documented.size} 份勘察记录，解析可能失效`);
  const corpus = markdownCorpus();
  /** @type {string[]} */
  const orphans = [];
  for (const version of documented) {
    const name = `${version}.md`;
    const referenced = corpus.some(
      ([file, text]) => file !== `docs/runtime/${name}` && text.includes(`runtime/${name}`),
    );
    if (!referenced) orphans.push(name);
  }
  assert.deepEqual(orphans, [], `这些勘察记录没有任何地方链接：${orphans.join(", ")}`);
});
