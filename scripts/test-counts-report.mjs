// @ts-check
// 每个包的测试文件数与用例数快照：**只读**，不改任何文件。
//
// 为什么需要：`docs/testing/<plugin>.md` 里散落着大量「N pass / 0 fail」的历史数字，
// 它们记录的是**当时的实测**，随着批次增长必然与现状不符。与其逐个改历史记录，
// 不如给出一条能随时重算的权威口径：「当前数字 = `pnpm report:tests` 的输出」。
//
// 用例计数被 `scripts/test/audit-numbers-freshness.test.js` 复用（审计文档的「全部用例」
// 与「契约守卫用例」两行），所以统计逻辑必须是一个可 import 的函数，而不是只有 CLI。
//
// 用法：pnpm report:tests
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "./lib/repo.mjs";

const REPO = join(import.meta.dirname, "..");

/** 统计一个文件里的 `test(...)` / `it(...)` 声明数。 @param {string} text @returns {number} */
function casesOf(text) {
  return (text.match(/^\s*(?:test|it)\s*\(/gmu) ?? []).length;
}

/**
 * 统计整个仓库的测试文件与用例数。
 * @returns {{
 *   rows: { pkg: string, files: number, cases: number }[],
 *   packageFiles: number,
 *   packageCases: number,
 *   scriptFiles: number,
 *   scriptCases: number,
 *   totalFiles: number,
 *   totalCases: number,
 * }}
 */
export function countTests() {
  /** @type {{ pkg: string, files: number, cases: number }[]} */
  const rows = [];
  for (const pkg of readdirSync(join(REPO, "packages"))) {
    /** @type {string[]} */
    let files;
    try {
      files = readdirSync(join(REPO, "packages", pkg, "test")).filter((name) =>
        name.endsWith(".js"),
      );
    } catch {
      continue;
    }
    /** @type {number} */
    let total = 0;
    for (const file of files) {
      total += casesOf(readFileSync(join(REPO, "packages", pkg, "test", file), "utf8"));
    }
    rows.push({ pkg, files: files.length, cases: total });
  }
  let scriptCases = 0;
  /** @type {string[]} */
  let scriptFiles = [];
  try {
    scriptFiles = readdirSync(join(REPO, "scripts", "test")).filter((name) =>
      name.endsWith(".test.js"),
    );
    for (const file of scriptFiles) {
      scriptCases += casesOf(readFileSync(join(REPO, "scripts", "test", file), "utf8"));
    }
  } catch {
    scriptFiles = [];
  }
  let packageFiles = 0;
  let packageCases = 0;
  for (const row of rows) {
    packageFiles += row.files;
    packageCases += row.cases;
  }
  return {
    rows,
    packageFiles,
    packageCases,
    scriptFiles: scriptFiles.length,
    scriptCases,
    totalFiles: packageFiles + scriptFiles.length,
    totalCases: packageCases + scriptCases,
  };
}

if (isMain(import.meta.url)) {
  const report = countTests();
  const pad = (/** @type {string} */ text, /** @type {number} */ width) => text.padEnd(width);
  for (const row of report.rows) {
    console.log(`${pad(row.pkg, 16)} ${pad(`${row.files} 文件`, 12)} ${row.cases} 用例`);
  }
  console.log(
    `${pad("scripts", 16)} ${pad(`${report.scriptFiles} 文件`, 12)} ${report.scriptCases} 用例`,
  );
  console.log(
    `${pad("合计", 16)} ${pad(`${report.totalFiles} 文件`, 12)} ${report.totalCases} 用例`,
  );
}
