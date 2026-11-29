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
