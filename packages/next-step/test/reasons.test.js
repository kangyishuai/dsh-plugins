// @ts-check
// reason 词表的**机械约束**：代码里出现的每个 reason 字面量都必须属于 `lib/reasons.js` 的三组之一，
// 且必须落在**声明它的模块**对应的那一组里（gates → SKIP、turn-dispatch → NO_CONSIDER、
// service → FAILURE）。拼错一个词、或把失败原因写进跳过闸，都会在这里红。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { FAILURE_REASONS, NO_CONSIDER_REASONS, SKIP_REASONS } from "../lib/reasons.js";

const here = dirname(fileURLToPath(import.meta.url));
const libDir = join(here, "..", "lib");

/** @param {string} name @returns {Set<string>} */
function reasonsIn(name) {
  const source = readFileSync(join(libDir, name), "utf8");
  return new Set([...source.matchAll(/reason: "([a-z0-9-]+)"/gu)].map((m) => m[1]));
}

/** @param {readonly string[]} list @returns {Set<string>} */
const setOf = (list) => new Set(list);

test("gates.js 只发 SKIP_REASONS 里的原因", () => {
  const extra = [...reasonsIn("gates.js")].filter((r) => !setOf(SKIP_REASONS).has(r));
  assert.deepEqual(extra, [], `gates.js 出现了词表外的跳过原因：${extra.join(", ")}`);
});

test("turn-dispatch.js 只发 NO_CONSIDER_REASONS 里的原因", () => {
  const extra = [...reasonsIn("turn-dispatch.js")].filter(
    (r) => !setOf(NO_CONSIDER_REASONS).has(r),
  );
  assert.deepEqual(extra, [], `turn-dispatch.js 出现了词表外的原因：${extra.join(", ")}`);
});

test("service.js 只发 FAILURE_REASONS 里的原因", () => {
  const extra = [...reasonsIn("service.js")].filter((r) => !setOf(FAILURE_REASONS).has(r));
  assert.deepEqual(extra, [], `service.js 出现了词表外的失败原因：${extra.join(", ")}`);
});

test("三组语义不同，不能合并：SKIP 与 NO_CONSIDER 必须互斥", () => {
  const skip = setOf(SKIP_REASONS);
  const overlap = NO_CONSIDER_REASONS.filter((r) => skip.has(r));
  assert.deepEqual(
    overlap,
    [],
    `「不出卡的结论」和「没做判定」不能共用同一个词：${overlap.join(", ")}`,
  );
});

test("三组词表本身不重复", () => {
  for (const [name, list] of [
    ["SKIP_REASONS", SKIP_REASONS],
    ["NO_CONSIDER_REASONS", NO_CONSIDER_REASONS],
    ["FAILURE_REASONS", FAILURE_REASONS],
  ]) {
    assert.equal(new Set(list).size, list.length, `${name} 有重复项`);
  }
});
