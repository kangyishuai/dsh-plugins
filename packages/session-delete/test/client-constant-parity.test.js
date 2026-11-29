// @ts-check
// client 半与 host 半的手抄常量对照：**批量分块大小**。
//
// host 的 `MAX_BATCH_IDS`（200）是防御性硬上限；client 的 `BATCH_CHUNK` 决定界面每次请求
// 发多少条。两边只要「client ≤ host 上限」就不会被整单拒绝；但如果 client 的块大小漂移到
// 超过上限，用户会看到「全选后点了没反应」。这条测试锁住两个数的一致性。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { BATCH_CHUNK, MAX_BATCH_IDS } from "../lib/batch.js";

const here = dirname(fileURLToPath(import.meta.url));
const clientSource = readFileSync(join(here, "..", "lib", "client.js"), "utf8");

test("批量分块：client 的 BATCH_CHUNK 与 host 一致", () => {
  const match = /(?:var|let|const)\s+BATCH_CHUNK\s*=\s*(\d+)/u.exec(clientSource);
  assert.ok(match, "client.js 里找不到 BATCH_CHUNK");
  assert.equal(Number(match[1]), BATCH_CHUNK);
});

test("批量分块必须小于 host 的防御性上限（否则整单会被拒）", () => {
  assert.ok(BATCH_CHUNK > 0 && BATCH_CHUNK <= MAX_BATCH_IDS);
});
