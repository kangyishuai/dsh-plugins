// @ts-check
// 契约：`docs/architecture/audit-*.md`「一眼看数」表里的数字，必须与仓库现状一致。
//
// 为什么：审计文档的用途是「不必重新扫描就能判断治理到哪一步」。数字一旦过期，它就从
// 「结论」退化成「传闻」——读者会引着 622 去跟别人说现状，而实际已经是 624。
// 这与第 191 轮给棘轮表加守卫是同一条判据：**凡是文档里抄了机器可算的数字，都该有一条反向守卫。**
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { countTests } from "../test-counts-report.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const AUDIT = join(root, "docs", "architecture", "audit-2026-11-30.md");

/** 从审计表里取某一行的第一个数字。 @param {string} text @param {string} label */
function claimed(text, label) {
  const line = text.split("\n").find((row) => row.startsWith(`| ${label}`));
  assert.ok(line !== undefined, `审计文档里找不到「${label}」这一行`);
  const match = /^\|[^|]+\|\s*([\d,]+)/u.exec(line);
  assert.ok(match !== null, `「${label}」这一行没有可解析的数字：${line}`);
  return Number(String(match[1]).replace(/,/gu, ""));
}

test("审计文档的关键数字与仓库现状一致", () => {
  const text = readFileSync(AUDIT, "utf8");

  // 源文件数 = 架构检查最后一行报的数字（唯一权威）
  const output = execFileSync("node", ["scripts/check-architecture.mjs"], {
    cwd: root,
    encoding: "utf8",
  });
  const scanned = /(\d+) 个源文件/u.exec(output);
  assert.ok(scanned !== null, "架构检查没有输出「N 个源文件」");
  assert.equal(claimed(text, "源文件（架构检查覆盖）"), Number(scanned[1]), "源文件数已过期");

  // 契约守卫 = scripts/test 下的测试文件数
  assert.equal(
    claimed(text, "契约守卫"),
    readdirSync(join(root, "scripts", "test")).filter((name) => name.endsWith(".test.js")).length,
    "契约守卫文件数已过期",
  );

  // 包内测试文件数
  let inPackage = 0;
  for (const name of readdirSync(join(root, "packages"))) {
    const dir = join(root, "packages", name, "test");
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    inPackage += entries.filter(
      (entry) => entry.endsWith(".test.js") && statSync(join(dir, entry)).isFile(),
    ).length;
  }
  assert.equal(claimed(text, "包内测试"), inPackage, "包内测试文件数已过期");

  // 跨包规范副本概念数
  const concepts = readFileSync(join(root, "docs", "architecture", "cross-cutting.md"), "utf8");
  const ids = new Set(
    [...concepts.matchAll(/<!-- canonical:start ([a-z0-9-]+) -->/gu)].map((m) => m[1]),
  );
  assert.equal(claimed(text, "跨包规范副本"), ids.size, "跨包概念数已过期");

  // ADR 篇数
  assert.equal(
    claimed(text, "ADR"),
    readdirSync(join(root, "docs", "adr")).filter((name) => /^00\d\d-.*\.md$/u.test(name)).length,
    "ADR 篇数已过期",
  );

  // 发布包数
  assert.equal(
    claimed(text, "发布包"),
    readdirSync(join(root, "packages")).filter((name) => {
      try {
        return statSync(join(root, "packages", name, "package.json")).isFile();
      } catch {
        return false;
      }
    }).length,
    "发布包数已过期",
  );
});

// 审计表里「全部用例」「契约守卫用例」「规则数」也必须有守卫：这三项此前只靠人工维护，
// 已经漂移过（2,798 vs 2,884、49/265 vs 57/305、16 条 vs 17 条）。
test("审计文档的用例数与规则数一致", () => {
  const text = readFileSync(AUDIT, "utf8");
  const report = countTests();
  const guardLine = text.split("\n").find((row) => row.startsWith("| 契约守卫"));
  const pair = /(\d+) 个文件 \/ ([\d,]+) 用例/u.exec(guardLine ?? "");
  assert.ok(pair !== null, "契约守卫行缺少「N 个文件 / M 用例」");
  assert.equal(
    Number(String(pair[2]).replace(/,/gu, "")),
    report.scriptCases,
    "契约守卫用例数已过期",
  );
  assert.equal(claimed(text, "全部用例"), report.totalCases, "全部用例数已过期");
  const ruleIds = new Set(
    [
      ...readFileSync(join(root, "scripts", "check-architecture.mjs"), "utf8").matchAll(
        /"ARCH(\d{3})"/gu,
      ),
    ].map((match) => String(match[1])),
  );
  assert.equal(claimed(text, "机器可执行规则"), ruleIds.size, "ARCH 规则数已过期");
});
