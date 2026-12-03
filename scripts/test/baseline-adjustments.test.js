// @ts-check
// 契约：ARCH006 的「新增功能增量」只能通过 `oversizeAdjustments` 登记，且每条都要写清
// 加了多少行、为什么、依据在哪。**没有登记的增长会立刻红**；登记项本身也不许含糊。
//
// 为什么需要这条通道：棘轮只许变小，但**新增功能**确实会让超限文件变长。要么留一条
// 显式、可审计的通道，要么规则会被绕过（默默改基线数字）。现在两者都不行：
// 增量必须登记，登记必须写理由，数字由 `baseline-tightness` 守卫盯住余量。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const baseline = JSON.parse(
  readFileSync(join(root, "scripts", "architecture-baseline.json"), "utf8"),
);

test("oversizeAdjustments：每条都有 delta/reason/adr/at，且文件本身在 oversize 里", () => {
  /** @type {string[]} */
  const problems = [];
  const adjustments = baseline.oversizeAdjustments ?? {};
  for (const [rel, rows] of Object.entries(adjustments)) {
    if (baseline.oversize?.[rel] === undefined) {
      problems.push(`${rel}: 不是超限文件，不需要登记增量`);
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      problems.push(`${rel}: 登记项必须是数组且至少一条`);
      continue;
    }
    for (const [index, row] of rows.entries()) {
      const label = `${rel}[${index}]`;
      if (!Number.isInteger(row?.delta) || row.delta <= 0) {
        problems.push(`${label}: delta 必须是正整数（加了多少行）`);
      }
      if (typeof row?.reason !== "string" || row.reason.length < 10) {
        problems.push(`${label}: reason 太短，写清「为什么这次增长是必要的」`);
      }
      if (typeof row?.adr !== "string" || row.adr.trim() === "") {
        problems.push(`${label}: 必须写明依据（ADR / tasks 小节 / 审计文档）`);
      }
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(String(row?.at ?? ""))) {
        problems.push(`${label}: at 必须是 YYYY-MM-DD`);
      }
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("累计增量不超过 200 行（通道不能被当成「随便加」）", () => {
  const total = Object.values(baseline.oversizeAdjustments ?? {}).reduce(
    (sum, rows) =>
      sum + (Array.isArray(rows) ? rows.reduce((s, r) => s + Number(r?.delta ?? 0), 0) : 0),
    0,
  );
  assert.ok(total <= 200, `累计登记增量 ${total} 行，超过 200 行的口子——该拆分了`);
});

test("functionSizeAdjustments：每条都有 delta/reason/adr/at，且函数本身在基线里", () => {
  /** @type {string[]} */
  const problems = [];
  const adjustments = baseline.functionSizeAdjustments ?? {};
  for (const [key, rows] of Object.entries(adjustments)) {
    if (baseline.functionSizes?.[key] === undefined) {
      problems.push(`${key}: 不在 functionSizes 基线里，不需要登记增量`);
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      problems.push(`${key}: 登记项必须是数组且至少一条`);
      continue;
    }
    for (const [index, row] of rows.entries()) {
      const label = `${key}[${index}]`;
      if (!Number.isInteger(row?.delta) || row.delta <= 0) {
        problems.push(`${label}: delta 必须是正整数（加了多少行）`);
      }
      if (typeof row?.reason !== "string" || row.reason.length < 10) {
        problems.push(`${label}: reason 太短，写清「为什么这次增长是必要的」`);
      }
      if (typeof row?.adr !== "string" || row.adr.trim() === "") {
        problems.push(`${label}: 必须写明依据（ADR / tasks 小节 / 审计文档）`);
      }
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(String(row?.at ?? ""))) {
        problems.push(`${label}: at 必须是 YYYY-MM-DD`);
      }
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});
