// @ts-check
// 契约：仓库里每一篇 `docs/architecture/audit-*.md` 都必须**从 README 链到**，且至少写清
// 「七条工程属性」与「仍未收口」两个小节。
//
// 为什么：验收审计是「治理到哪一步」的唯一结论页。它一旦没人链、或者被删掉某节，就会变成
// 一份没人读的孤立文档——等于把结论丢进抽屉（本仓库已经发生过：B-5 因为索引与任务池不同步，
// 被反复重新讨论了一轮）。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const archDir = join(root, "docs", "architecture");

test("每个 audit-*.md 都被 README 链接，且含必需小节", () => {
  const audits = readdirSync(archDir).filter((name) => /^audit-.*\.md$/u.test(name));
  assert.ok(audits.length >= 1, "仓库里应当至少有一篇验收审计");
  const readme = readFileSync(join(archDir, "README.md"), "utf8");
  const problems = [];
  for (const name of audits) {
    if (!readme.includes(name)) problems.push(`${name} 没有被 docs/architecture/README.md 链接`);
    const text = readFileSync(join(archDir, name), "utf8");
    for (const heading of ["## 七条工程属性 → 证据", "## 仍未收口"]) {
      if (!text.includes(heading)) problems.push(`${name} 缺少小节「${heading}」`);
    }
  }
  assert.deepEqual(problems, [], problems.join("；"));
});
