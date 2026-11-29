// @ts-check
// 契约：诊断容器是**纯逻辑**（不 import 宿主包），且它的四个「记录」方法口径各不相同：
// 中止不算失败、被取代不算跳过、失败只改 lastSkip 不改计数。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { createDiagnostics, initialCounters } from "../lib/diagnostics.js";

const root = join(import.meta.dirname, "..");

test("markAbort 计 aborted 但不动 failed/skipped（中止不是失败）", () => {
  const diag = createDiagnostics();
  diag.markAbort(new Error("timeout"), 30_000);
  assert.equal(diag.counters.aborted, 1);
  assert.equal(diag.counters.failed, 0);
  assert.equal(diag.counters.skipped, 0);
  assert.equal(diag.lastSkip?.kind, "timeout");
});

test("markSuperseded 不动任何计数，只写 lastSkip", () => {
  const diag = createDiagnostics();
  diag.markSuperseded();
  assert.equal(diag.lastSkip?.kind, "superseded");
  for (const key of ["skipped", "aborted", "failed"]) {
    assert.equal(diag.counters[key], 0, `${key} 不该被 superseded 影响`);
  }
});

test("markFailure 只写 lastSkip；markSkip 额外计 skipped", () => {
  const diag = createDiagnostics();
  diag.markFailure("boom");
  assert.equal(diag.counters.skipped, 0);
  diag.markSkip("paused", "user paused");
  assert.equal(diag.counters.skipped, 1);
  assert.equal(diag.lastSkip?.reason, "user paused");
});

test("所有原因统一截断到 160 字并带时间戳（面板一行放不下整段错误）", () => {
  const diag = createDiagnostics();
  diag.markFailure("x".repeat(500));
  assert.equal(diag.lastSkip?.reason.length, 160);
  assert.equal(typeof diag.lastSkip?.at, "number");
});

test("容器不 import 宿主包（可脱离宿主单测）", () => {
  const source = readFileSync(join(root, "lib", "diagnostics.js"), "utf8");
  const imports = [...source.matchAll(/from "([^"]+)"/gu)].map((match) => match[1]);
  assert.deepEqual(
    imports,
    ["./abort-reason.js"],
    `只该依赖纯逻辑模块（实际：${imports.join(", ")}）`,
  );
});

test("初始计数覆盖诊断面板用到的每个键", () => {
  const counters = initialCounters();
  for (const key of [
    "generated",
    "shown",
    "hidden",
    "skipped",
    "failed",
    "aborted",
    "superseded",
    "budgetEscalations",
  ]) {
    assert.equal(typeof counters[key], "number", `${key} 必须在初值里`);
  }
});
