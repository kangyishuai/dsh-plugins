// @ts-check
// 契约：ARCH006 基线不能「松」——每个超限文件的行数基线，与实际行数相差不得超过阈值。
//
// 为什么：基线只挡「变大」，于是「文件变小了但没同步基线」会积累**余量**：今天 4,617 vs 实际 4,545
// 意味着有 72 行未被使用的额度——下一次有人往这个文件里加 50 行，ARCH006 不会红，而棘轮的实际意义
// （「只能变小」）已经被悄悄破坏。第 193 轮实测发现两处这样的余量（projects/service.js 松 72 行、
// smoke-projects.mjs 松 10 行）。
//
// 阈值取 25：一次合法改动里「先删后加」可能让基线短暂领先，但超过 25 行就说明没人回头收紧过。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const SLACK_LIMIT = 25;

test("ARCH006 基线没有被放任松动（余量 ≤ 25 行）", () => {
  const baseline = JSON.parse(
    readFileSync(join(root, "scripts", "architecture-baseline.json"), "utf8"),
  );
  /** @type {Record<string, number>} */
  const oversize = baseline.oversize ?? {};
  // 无效上限 = 基线 + 已登记的「新增功能增量」（见 baseline-adjustments 守卫）
  const adjustments = Object.fromEntries(
    Object.entries(baseline.oversizeAdjustments ?? {}).map(([rel, rows]) => [
      rel,
      Array.isArray(rows) ? rows.reduce((sum, row) => sum + Number(row?.delta ?? 0), 0) : 0,
    ]),
  );
  const loose = [];
  for (const [rel, ceiling] of Object.entries(oversize)) {
    const effective = ceiling + (adjustments[rel] ?? 0);
    let actual = 0;
    const text = readFileSync(join(root, rel), "utf8");
    actual = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    const slack = effective - actual;
    if (slack > SLACK_LIMIT)
      loose.push(`${rel}: 基线 ${ceiling}，实际 ${actual}（余量 ${slack} 行）`);
    if (slack < 0) loose.push(`${rel}: 基线 ${ceiling} 比实际 ${actual} 还小（ARCH006 本应已红）`);
  }
  assert.deepEqual(loose, [], `这些基线需要收紧（只改小）：\n${loose.join("\n")}`);
});

test("ARCH018 函数基线没有被放任松动（余量 ≤ 25 行）", async () => {
  const { listCheckedFiles, listFunctions } = await import("../check-architecture.mjs");
  const baseline = JSON.parse(
    readFileSync(join(root, "scripts", "architecture-baseline.json"), "utf8"),
  );
  const ceiling = baseline.functionLineCeiling ?? 250;
  const sizes = baseline.functionSizes ?? {};
  const adjustments = Object.fromEntries(
    Object.entries(baseline.functionSizeAdjustments ?? {}).map(([key, rows]) => [
      key,
      Array.isArray(rows) ? rows.reduce((sum, row) => sum + Number(row?.delta ?? 0), 0) : 0,
    ]),
  );
  /** @type {Map<string, number>} */
  const actual = new Map();
  for (const rel of listCheckedFiles(root)) {
    const seen = new Map();
    for (const fn of listFunctions(readFileSync(join(root, rel), "utf8"))) {
      if (fn.lines < 0) continue;
      const occurrence = (seen.get(fn.name) ?? 0) + 1;
      seen.set(fn.name, occurrence);
      actual.set(`${rel}::${fn.name}${occurrence > 1 ? `#${occurrence}` : ""}`, fn.lines);
    }
  }
  /** @type {string[]} */
  const problems = [];
  for (const [key, baseLines] of Object.entries(sizes)) {
    const lines = actual.get(key);
    if (lines === undefined) {
      problems.push(`${key}: 基线里的函数已不存在，删掉这条`);
      continue;
    }
    if (lines > ceiling) {
      const effective = baseLines + (adjustments[key] ?? 0);
      if (effective - lines > SLACK_LIMIT) {
        problems.push(
          `${key}: 基线 ${baseLines}（+${adjustments[key] ?? 0}），实际 ${lines}，余量 ${effective - lines} 行`,
        );
      }
      if (lines > effective)
        problems.push(`${key}: 基线 ${baseLines} 比实际 ${lines} 还小（ARCH018 本应已红）`);
    } else {
      problems.push(`${key}: 实际 ${lines} 行已在上限内，把基线里这条删掉`);
    }
  }
  for (const [key, lines] of actual) {
    if (lines > ceiling && sizes[key] === undefined) {
      problems.push(`${key}: ${lines} 行超过上限 ${ceiling} 且未登记`);
    }
  }
  assert.deepEqual(problems, [], `这些函数基线需要收紧/登记：\n${problems.join("\n")}`);
});
