// 每个包的测试文件数与用例数快照：**只读**，不改任何文件。
//
// 为什么需要：`docs/testing/<plugin>.md` 里散落着大量「N pass / 0 fail」的历史数字，
// 它们记录的是**当时的实测**，随着批次增长必然与现状不符（本轮实测 advisor 的 233 与实际的 260
// 就差了 27）。与其逐个改历史记录，不如给出一条能随时重算的权威口径：
// 「当前数字 = `pnpm report:tests` 的输出；文档里的数字只当历史看」。
//
// 用法：pnpm report:tests
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dirname, "..");

/** 统计一个文件里的 `test(...)` / `it(...)` 声明数。 @param {string} text @returns {number} */
function casesOf(text) {
  return (text.match(/^\s*(?:test|it)\s*\(/gmu) ?? []).length;
}

const rows = [];
for (const pkg of readdirSync(join(REPO, "packages"))) {
  /** @type {string[]} */
  let files;
  try {
    files = readdirSync(join(REPO, "packages", pkg, "test")).filter((name) => name.endsWith(".js"));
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

const pad = (/** @type {string} */ text, /** @type {number} */ width) => text.padEnd(width);
let sumFiles = 0;
let sumCases = 0;
for (const row of rows) {
  sumFiles += row.files;
  sumCases += row.cases;
  console.log(`${pad(row.pkg, 16)} ${pad(`${row.files} 文件`, 12)} ${row.cases} 用例`);
}
console.log(`${pad("scripts", 16)} ${pad(`${scriptFiles.length} 文件`, 12)} ${scriptCases} 用例`);
console.log(
  `${pad("合计", 16)} ${pad(`${sumFiles + scriptFiles.length} 文件`, 12)} ${sumCases + scriptCases} 用例`,
);
