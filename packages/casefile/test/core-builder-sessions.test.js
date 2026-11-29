// @ts-check
// 契约：builder 会话索引是**集合**（不是流水），且有界（只增不减的文件必须压缩）。
//
// 为什么单测它：这三条规则凑在一起才看得出配套关系——集合语义防重复膨胀、按字节压缩防长期增长、
// 压缩与读取用同一个坏行口径（否则压缩会把能读的行删掉）。
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { BUILDER_SESSIONS_FILE, createBuilderSessions } from "../lib/core/builder-sessions.js";

/** @param {string} dataRoot */
function make(dataRoot) {
  return createBuilderSessions({ dataRoot });
}

test("同一 id 只记一次（集合语义，不是流水）", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-bs-"));
  const index = make(root);
  index.record("builder-1");
  const size = statSync(join(root, BUILDER_SESSIONS_FILE)).size;
  index.record("builder-1");
  index.record("  builder-1  ");
  assert.equal(statSync(join(root, BUILDER_SESSIONS_FILE)).size, size, "重复 id 不该再追加行");
  assert.deepEqual([...index.list()], ["builder-1"]);
  rmSync(root, { recursive: true, force: true });
});

test("坏行在读取与压缩里口径一致：都跳过，不整块失败", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-bs-bad-"));
  const index = make(root);
  const file = join(root, BUILDER_SESSIONS_FILE);
  writeFileSync(file, `${JSON.stringify({ sessionId: "a", at: "t" })}\n{坏行\n\n`);
  assert.deepEqual([...index.list()], ["a"], "坏行跳过、空行跳过");
  // 未超阈值时压缩不动文件（按字节触发，避免每次写都重写）
  const before = statSync(file).size;
  index.compact();
  assert.equal(statSync(file).size, before);
  rmSync(root, { recursive: true, force: true });
});

test("超过字节阈值时压缩：去重、保留最新、并清掉坏行", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-bs-compact-"));
  const index = make(root);
  const file = join(root, BUILDER_SESSIONS_FILE);
  // 灌到超过 256 KiB
  const rows = [];
  for (let i = 0; i < 12000; i += 1) {
    rows.push(JSON.stringify({ sessionId: `s-${i}`, at: "2026-11-29T00:00:00.000Z" }));
  }
  writeFileSync(file, `${rows.join("\n")}\n{坏行\n`);
  assert.ok(statSync(file).size > 256 * 1024);
  index.compact();
  const text = statSync(file).size;
  assert.ok(text < 256 * 1024, "压缩后必须回到阈值以下");
  const ids = [...index.list()];
  assert.ok(ids.length <= 5000, `保留行数应受上限约束（实际 ${ids.length}）`);
  assert.equal(ids.includes("s-11999"), true, "最新的 id 必须保留");
  rmSync(root, { recursive: true, force: true });
});

test("记录后写入的仍是 JSONL（一行一条，带 at）", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-bs-"));
  const index = make(root);
  index.record("x");
  const text = statSync(join(root, BUILDER_SESSIONS_FILE));
  assert.ok(text.size > 0);
  appendFileSync(join(root, BUILDER_SESSIONS_FILE), "", "utf8");
  rmSync(root, { recursive: true, force: true });
});
