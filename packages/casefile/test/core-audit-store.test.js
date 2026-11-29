// @ts-check
// 契约：审计落盘是**一个模块**管两种审计（项目内 / 数据根级），且口径完全一致。
//
// 为什么单测它：原先两种审计的写法与读法在 store 里各抄一份（连坏行容错都抄两遍）。形状复制不会报错，
// 只会让两边的容错口径慢慢分叉——比如一边跳过坏行、另一边整块抛错，而「审计是取证面」要求它们行为一致。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createAuditStore } from "../lib/core/audit-store.js";

/** @param {string} dataRoot */
function makeStore(dataRoot) {
  return createAuditStore({
    dataRoot,
    projectDir: (id) => join(dataRoot, "projects", id),
  });
}

test("项目内与数据根级审计：写入带 at 时间戳、读回顺序一致", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-audit-"));
  const store = makeStore(root);
  store.audit("demo", { action: "a1" });
  store.audit("demo", { action: "a2" });
  store.auditRoot({ action: "r1" });
  const project = store.readAudit("demo");
  assert.deepEqual(
    project.map((row) => row.action),
    ["a1", "a2"],
  );
  assert.equal(typeof project[0].at, "string");
  assert.deepEqual(
    store.readAuditRoot().map((row) => row.action),
    ["r1"],
  );
  rmSync(root, { recursive: true, force: true });
});

test("坏行跳过：两种审计的容错口径一致（审计是取证面，不能整块失败）", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-audit-bad-"));
  const store = makeStore(root);
  const projectFile = join(root, "projects", "demo", "audit.jsonl");
  mkdirSync(join(root, "projects", "demo"), { recursive: true });
  writeFileSync(projectFile, `${JSON.stringify({ action: "ok1" })}\n{坏行\n`);
  writeFileSync(join(root, "audit.jsonl"), `${JSON.stringify({ action: "ok2" })}\n{坏行\n`);
  assert.deepEqual(
    store.readAudit("demo").map((row) => row.action),
    ["ok1"],
  );
  assert.deepEqual(
    store.readAuditRoot().map((row) => row.action),
    ["ok2"],
  );
  // 写侧仍是 append：不覆盖已有行
  store.audit("demo", { action: "ok3" });
  assert.equal(readFileSync(projectFile, "utf8").includes("ok3"), true);
  rmSync(root, { recursive: true, force: true });
});

test("缺少审计文件时读回空数组（不是抛错）", () => {
  const root = mkdtempSync(join(tmpdir(), "casefile-audit-missing-"));
  const store = makeStore(root);
  assert.deepEqual(store.readAudit("nope"), []);
  assert.deepEqual(store.readAuditRoot(), []);
  rmSync(root, { recursive: true, force: true });
});
