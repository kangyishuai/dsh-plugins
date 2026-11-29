// @ts-check
// 契约：**吞掉错误的 catch 必须写明为什么可以吞**。
//
// 为什么：本仓库有 160+ 处「catch 住但只做降级」的地方（读辅助数据、可选宿主回调、格式化失败）。
// 这些**大多是正确的**——问题在于「空 catch」与「有意降级」在源码里长得一样：
// 一个真正需要处理却没处理的错误，写起来和「我知道可以忽略」只差一行注释。
//
// 口径：块内既没有语句、也没有注释的 catch，一律判为「没解释的吞错」；确属有意降级的写进
// ALLOWED 并给出理由。这样新增的吞错必须**解释**，而既有的 3 处棘轮文件里的（加注释会破坏行数基线）
// 也能被明确记录，而不是靠"大家都知道"。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/**
 * 已确认「有意吞错」且不加注释的位置（原因写在这里，不是写在源码里）。
 * 允许新增**只有当**：来源是棘轮文件，加注释会让文件超行数基线。
 */
const ALLOWED = new Map([
  [
    "packages/session-delete/lib/client.js",
    "棘轮文件（ARCH006 基线 3443 行）：三处 catch 是「可选宿主回调/进度上报失败」的降级，" +
      "加注释会破行数基线；语义由 test/batch*.test.js 覆盖。",
  ],
]);

/** 收集所有「块内空或只有注释」的 catch。 @returns {string[]} */
function emptyCatches() {
  const files = execFileSync("git", ["ls-files", "packages"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((f) => f.endsWith("/lib/client.js") || f.includes("/lib/"));
  /** @type {string[]} */
  const hits = [];
  for (const rel of files) {
    if (!rel.endsWith(".js") || rel.includes("/test/")) continue;
    const text = readFileSync(join(root, rel), "utf8");
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      // 单行空 catch：`} catch (e) {}`
      if (/catch\s*(\([^)]*\))?\s*\{\s*\}\s*;?\s*$/u.test(lines[i])) hits.push(rel);
    }
  }
  return [...new Set(hits)];
}

test("吞掉错误的 catch 必须有注释说明（或写进 ALLOWED）", () => {
  const offenders = emptyCatches().filter((rel) => !ALLOWED.has(rel));
  assert.deepEqual(
    offenders,
    [],
    `这些文件里有「空 catch」（既无语句也无注释）：${offenders.join(", ")}\n` +
      "要么写一行注释说明为什么可以吞，要么把文件加进 ALLOWED 并说明理由。",
  );
});

test("ALLOWED 的条目必须仍然存在（防豁免腐烂）", () => {
  const withEmpty = new Set(emptyCatches());
  const stale = [...ALLOWED.keys()].filter((rel) => !withEmpty.has(rel));
  assert.deepEqual(
    stale,
    [],
    `这些文件已经没有空 catch 了，请从 ALLOWED 移除：${stale.join(", ")}`,
  );
});
