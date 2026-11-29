// client 半（宿主要求的单文件 classic script）结构报告：**只读**，不做任何修改。
//
// 为什么需要：B-3「client 能不能拆文件」是待确认的产品决策，但决策需要数据：
// 每个 client.js 有多大、其中多少个函数已经大到「不拆文件也该在文件内组件化」。
// 拆分文件与否另说，这份报告让「哪块最该先处理」可量化、可对比（跑一次就是快照）。
//
// 用法：pnpm report:client-halves
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dirname, "..");
const BIG_FUNCTION_LINES = 200;

/**
 * 抽出一个文件里所有函数声明及其体量。
 * @param {string} text
 * @returns {Array<{ name: string, size: number }>}
 */
function functionsOf(text) {
  const lines = text.split("\n");
  /** @type {Array<{ name: string, size: number }>} */
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^\s*(?:async )?function ([A-Za-z0-9_$]+)\(/u.exec(lines[i]);
    if (!match) continue;
    let depth = 0;
    let started = false;
    let end = i;
    for (let j = i; j < lines.length; j += 1) {
      depth += (lines[j].match(/\{/g) ?? []).length - (lines[j].match(/\}/g) ?? []).length;
      if (lines[j].includes("{")) started = true;
      if (started && depth <= 0) {
        end = j;
        break;
      }
    }
    out.push({ name: match[1], size: end - i + 1 });
  }
  return out;
}

/** @type {Array<{ pkg: string, lines: number, big: Array<{ name: string, size: number }> }>} */
const rows = [];
for (const pkg of readdirSync(join(REPO, "packages"))) {
  const file = join(REPO, "packages", pkg, "lib", "client.js");
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  const lines = text.split("\n").length;
  const big = functionsOf(text)
    .filter((fn) => fn.size >= BIG_FUNCTION_LINES)
    .sort((a, b) => b.size - a.size);
  rows.push({ pkg, lines, big });
}
rows.sort((a, b) => b.lines - a.lines);

let totalLines = 0;
let totalBig = 0;
for (const row of rows) totalLines += row.lines;
for (const row of rows) totalBig += row.big.length;

console.log("client 半结构报告（单文件 classic script，不可拆文件）\n");
console.log("| 包 | 行数 | ≥200 行的函数 | 最大的三个 |");
console.log("| --- | --- | --- | --- |");
for (const row of rows) {
  const top = row.big
    .slice(0, 3)
    .map((fn) => `${fn.name}(${fn.size})`)
    .join(" · ");
  console.log(`| ${row.pkg} | ${row.lines} | ${row.big.length} | ${top || "—"} |`);
}
console.log(`\n合计 ${totalLines} 行 / ${totalBig} 个 ≥${BIG_FUNCTION_LINES} 行的函数`);
