// @ts-check
// lib/health.js 的接口契约：只在四个注入依赖之上工作（dataRoot / refreshHost / note / logger 不再是必需）。
// 这个测试不经过 createOperations、不构造宿主 ctx —— 抽模块的全部意义就是这条缝。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createHealth } from "../lib/health.js";

/** @param {{ list?: boolean }} [options] */
async function fixture(options = {}) {
  const dataRoot = await mkdtemp(join(tmpdir(), "dsh-health-module-"));
  await mkdir(join(dataRoot, "sessions"), { recursive: true });
  await mkdir(join(dataRoot, "session-trash"), { recursive: true });
  const notes = /** @type {any[]} */ ([]);
  const caps = {
    tier: "api",
    checks: options.list === false ? {} : { "persistence.list": true },
    services: {
      persistence: options.list === false ? undefined : { list: async () => [] },
      sessions: { store: new Map() },
      workspace: undefined,
    },
  };
  const health = createHealth({
    dataRoot,
    refreshHost: () => caps,
    note: async (/** @type {any} */ entry) => {
      notes.push(entry);
      return { ok: true };
    },
  });
  return { dataRoot, health, notes, dispose: () => rm(dataRoot, { recursive: true, force: true }) };
}

test("scanHealth：宿主没有 persistence.list 时明确报不可用（不假装空体检）", async () => {
  const fx = await fixture({ list: false });
  try {
    const report = await fx.health.scanHealth();
    assert.equal(report.ok, false);
    assert.match(report.reason ?? "", /sessionPersistence\.list/u);
    assert.deepEqual(report.findings, []);
    assert.equal(report.inventory, null);
  } finally {
    await fx.dispose();
  }
});

test("scanHealth：空数据根得到零计数与空 findings（workspace 存储缺失只报一条 info）", async () => {
  const fx = await fixture();
  try {
    const report = /** @type {any} */ (await fx.health.scanHealth());
    assert.equal(report.ok, true);
    assert.equal(report.inventory.stored, 0);
    assert.equal(report.inventory.trash, 0);
    assert.equal(report.cleanable.total, 0);
    // workspace.json 不存在：只报告「无法读取」，仍然是 info 级、不算失败
    assert.ok(report.findings.every((/** @type {any} */ item) => item.severity === "info"));
  } finally {
    await fx.dispose();
  }
});

test("cleanHealth：没有可清理项时不写审计之外的副作用，并返回回执", async () => {
  const fx = await fixture();
  try {
    const result = await fx.health.cleanHealth({ classes: ["archived", "pinned", "workspace"] });
    assert.equal(result.ok, true);
    assert.equal(result.total, 0);
    assert.deepEqual(result.cleaned, { archived: 0, pinned: 0, workspace: 0 });
    assert.equal(typeof result.receiptId, "string");
    // 审计留痕：一次 health 记录
    assert.equal(fx.notes.length, 1);
    assert.equal(fx.notes[0].action, "health");
  } finally {
    await fx.dispose();
  }
});
