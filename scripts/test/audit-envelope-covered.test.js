// @ts-check
// 契约（ADR 0027）：**审计记录的最小信封** —— 每条记录至少带 `action` 与时间戳（`ts` 或 `time`）。
//
// 「结果指示」不做统一要求：`session-delete` 用 `result`、`session-rewind` 用各动作自有字段
// （`failed` / `restored` / `trashed` …）。强行统一要改名 + 迁移取证数据，ADR 0027 明确不做。
//
// 跨包排障要能按同一组字段筛（谁、何时、做了什么、成没成）；字段名完全统一需要迁移历史文件，
// 而审计是取证面——迁移出错就是销毁证据。所以只锁「最小信封」，不改名。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createAudit as createDeleteAudit } from "../../packages/session-delete/lib/audit.js";
import { createAuditLog } from "../../packages/session-rewind/lib/audit.js";

/** @param {Record<string, any>} record @returns {string[]} 缺失的信封字段 */
function missingEnvelope(record) {
  const missing = [];
  if (typeof record.action !== "string" || record.action === "") missing.push("action");
  const hasTime = typeof record.ts === "string" || typeof record.time === "number";
  if (!hasTime) missing.push("ts|time");
  return missing;
}

test("session-rewind：新写入的审计记录带最小信封（含 ts）", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "envelope-rewind-"));
  const fs = await import("node:fs/promises");
  const log = createAuditLog({ fs, home, io: { ensureReady: async () => {} } });
  await log.appendAudit({ action: "rewind", id: "a1", sessionId: "s1", time: 1, mode: "chat" });
  const [record] = await log.readAudit({ limit: 1 });
  assert.deepEqual(missingEnvelope(record), [], `记录缺信封：${JSON.stringify(record)}`);
  assert.equal(typeof record.ts, "string", "新记录必须同时带 ts（ADR 0027）");
  assert.equal(record.time, 1, "历史字段 time 保留，不改名");
  await rm(home, { recursive: true, force: true });
});

test("session-delete：写入的审计条目带最小信封", async () => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), "envelope-delete-"));
  const audit = createDeleteAudit(dataRoot);
  const result = await audit.append({ action: "trash", result: "ok", sessionId: "s1" });
  assert.equal(result.ok, true);
  const [record] = await audit.read(1);
  assert.deepEqual(missingEnvelope(record), [], `条目缺信封：${JSON.stringify(record)}`);
  assert.equal(record.action, "trash");
  assert.equal(record.result, "ok");
  await rm(dataRoot, { recursive: true, force: true });
});
