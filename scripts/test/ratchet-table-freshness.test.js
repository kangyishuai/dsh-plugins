// @ts-check
// 契约：`tasks.md §2 复杂度棘轮` 表里写的行数，**必须与该文件当前的真实行数一致**。
//
// 为什么需要：那张表是「哪些文件超限、现在多大、往哪个方向治理」的唯一入口。数字一旦过期，
// 读者会以为「18,781 已经是最新」，于是下一轮又按旧基线讨论（第 190 轮实测发现 R-1 写着 18,781、
// 实际 18,580，差了 201 行）。数字腐烂不会报错，只会让人做出错的决定。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

test("§2 棘轮表的行数与真实文件一致", () => {
  const tasks = readFileSync(join(root, "docs", "architecture", "tasks.md"), "utf8");
  const start = tasks.indexOf("## 2. 复杂度棘轮");
  assert.ok(start >= 0, "找不到 §2 复杂度棘轮");
  const nextSection = tasks.indexOf("\n## ", start + 1);
  const section = tasks.slice(start, nextSection === -1 ? undefined : nextSection);

  /** @type {Array<{ rel: string, claimed: number }>} */
  const rows = [...section.matchAll(/^\|\s*R-\d+\s*\|\s*`([^`]+)`\s*\|\s*([\d,]+)\s*\|/gmu)].map(
    (match) => ({ rel: String(match[1]), claimed: Number(String(match[2]).replace(/,/gu, "")) }),
  );
  assert.ok(rows.length >= 10, `只解析到 ${rows.length} 行，正则可能失效`);

  const drift = [];
  for (const { rel, claimed } of rows) {
    const text = readFileSync(join(root, rel), "utf8");
    // 与 `wc -l` 同口径：文件末尾有换行时，行数 = 换行数
    const actual = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    if (actual !== claimed) drift.push(`${rel}: 表里 ${claimed}，实际 ${actual}`);
  }
  assert.deepEqual(drift, [], `§2 棘轮表的数字已过期，请按当前实测更新：\n${drift.join("\n")}`);
});
