// @ts-check
// 契约：客户端那份「自适应格式化」（tokens / 耗时）必须与 `lib/format.js` **行为等价**。
//
// 为什么客户端会有副本：client 是浏览器 classic script，不能 import host 模块。
// 而这份格式化直接决定面板上的数字长什么样——两处漂移时不会报错，只会让「旁问」面板和
// 复盘报表对同一次调用显示不同的数字。这里按**行为**对账（同一组输入 → 同一组输出），
// 允许各自重构，只锁结果。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

import { formatDuration, formatTokens } from "../lib/format.js";

const clientSource = readFileSync(join(import.meta.dirname, "..", "lib", "client.js"), "utf8");

/** 从 client 源码里抠出「自适应格式化」那一段并求值（该段自包含：TOKEN_UNITS + 两个 helper + 两个函数）。 */
function clientFormatters() {
  const start = clientSource.indexOf("    const oneDecimal =");
  const endMarker = "    }\n\n    // ---- 输入 / 回执的纯逻辑";
  const end = clientSource.indexOf(endMarker);
  assert.ok(start >= 0 && end > start, "client.js 里找不到自适应格式化段");
  const snippet = `${clientSource.slice(start, end)}  }\n`;
  /** @type {{ formatTokens?: (value: unknown) => string, formatDuration?: (value: unknown) => string }} */
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(
    `${snippet}\nthis.formatTokens = formatTokens;\nthis.formatDuration = formatDuration;`,
    sandbox,
  );
  return /** @type {any} */ (sandbox);
}

const client = clientFormatters();

const TOKEN_CASES = [
  0,
  1,
  999,
  1000,
  1234,
  999_999,
  1_000_000,
  1_234_567,
  999_999_999,
  1e12,
  null,
  -5,
];
const DURATION_CASES = [
  0,
  1,
  999,
  1000,
  1234,
  59_000,
  59_960,
  60_000,
  90_000,
  3_599_000,
  5_400_000,
  null,
  -1,
];

test("formatTokens：客户端与 host 对同一组输入给同样的字符串", () => {
  for (const value of TOKEN_CASES) {
    assert.equal(
      client.formatTokens(value),
      formatTokens(value),
      `formatTokens(${String(value)}) 两处不一致`,
    );
  }
});

test("formatDuration：客户端与 host 对同一组输入给同样的字符串", () => {
  for (const value of DURATION_CASES) {
    assert.equal(
      client.formatDuration(value),
      formatDuration(value),
      `formatDuration(${String(value)}) 两处不一致`,
    );
  }
});
