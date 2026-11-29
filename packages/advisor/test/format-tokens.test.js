// @ts-check
// 契约：成本行里的 token 数只有 K/M 两档，不允许出现 `1234.0k` 这种「该进位没进位」的字面量。
//
// 背景（2026-11-30，B-8）：这里原先只有 `>=1000 → x.xk` 一档，1.2M tokens 会渲染成 `1234.0k`。
// `btw/lib/format.js` 用同一套分档口径（K/M/B/T）；两个包不共享运行时依赖（ADR 0025），各留一份。
import assert from "node:assert/strict";
import { test } from "node:test";

import { formatTokens } from "../lib/format.js";

test("formatTokens：<1000 原样、k 档一位小数、>=1e6 进位到 M", () => {
  assert.equal(formatTokens(0), "0");
  assert.equal(formatTokens(999), "999");
  assert.equal(formatTokens(1234), "1.2k");
  assert.equal(formatTokens(1_234_567), "1.2M");
  // 关键回归：1.2M 不允许渲染成 1234.0k
  assert.notEqual(formatTokens(1_234_567), "1234.0k");
});

test("formatTokens：坏输入按 0（不显示 NaN）", () => {
  assert.equal(formatTokens(undefined), "0");
  assert.equal(formatTokens("abc"), "0");
  assert.equal(formatTokens(-5), "0");
});
