// @ts-check
// lib/health.js 的接口契约：只在四个注入依赖之上工作（dataRoot / refreshHost / note / logger 不再是必需）。
// 这个测试不经过 createOperations、不构造宿主 ctx —— 抽模块的全部意义就是这条缝。
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createHealth } from "../lib/health.js";
import { beginOperation, listPending } from "../lib/journal.js";
import { entryDataDir, entryDir } from "../lib/trash.js";
import { fixture as opsFixture } from "./helpers.js";

const SKIP_POSIX = process.platform === "win32" ? "POSIX symlink/permission behavior only" : false;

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

test("scanHealth/recovery：条目 data 为 symlink 时不宣告存在、不跟随、不当作恢复完成", {
  skip: SKIP_POSIX,
}, async () => {
  const fx = await opsFixture();
  let outsideBase = "";
  try {
    const plan = await fx.ops.plan(fx.sessionId);
    const trashed = await fx.ops.trash(fx.sessionId, { digest: plan.digest });
    outsideBase = await mkdtemp(join(tmpdir(), "dsh-health-outside-"));
    const outsideData = join(outsideBase, "outside-data");
    await mkdir(outsideData);
    await chmod(outsideData, 0o755);
    const outsideFile = join(outsideData, "session.v4.jsonl.zstd");
    await writeFile(outsideFile, "outside\n");
    await chmod(outsideFile, 0o600);
    const dataDir = entryDataDir(fx.dataRoot, trashed.entryId);
    await rm(dataDir, { recursive: true, force: true });
    await symlink(outsideData, dataDir);

    // health：data/ 是符号链接 → 不宣告存在，报 trash-inconsistent，不跟随、不改外部目标。
    const scan = await fx.ops.scanHealth();
    assert.equal(scan.ok, true);
    const finding = scan.findings.find(
      (/** @type {any} */ item) => item.id === "trash-inconsistent",
    );
    assert.ok(finding, "data 为 symlink 必须报回收站不一致");
    assert.ok(finding.items.includes(trashed.entryId));
    assert.equal(await readFile(outsideFile, "utf8"), "outside\n");
    assert.equal((await stat(outsideFile)).mode & 0o777, 0o600);
    assert.equal((await stat(outsideData)).mode & 0o777, 0o755);

    // recovery：restore intent 的 data 是 symlink → 不能当作「数据已搬回」去收尾/删条目。
    const record = await beginOperation({
      dataRoot: fx.dataRoot,
      action: "restore",
      extra: {
        sessionId: fx.sessionId,
        entryId: trashed.entryId,
        operator: "ui",
      },
    });
    const summary = await fx.ops.recoverPending();
    assert.equal(summary.unresolved, 1, JSON.stringify(summary.results));
    const result = summary.results.find(
      (/** @type {any} */ item) => item.entryId === trashed.entryId,
    );
    assert.ok(result);
    assert.match(String(result.detail), /数据位置未知/u);
    assert.ok((await lstat(entryDir(fx.dataRoot, trashed.entryId))).isDirectory());
    assert.ok((await lstat(dataDir)).isSymbolicLink());
    assert.equal(existsSync(outsideFile), true);
    assert.equal(await readFile(outsideFile, "utf8"), "outside\n");
    assert.equal((await stat(outsideFile)).mode & 0o777, 0o600);
    assert.equal(
      (await listPending(fx.dataRoot)).some((item) => item.id === record.id),
      true,
      "无法解释的现场必须保留 journal 记录",
    );
    const receipts = await fx.ops.receipts(10);
    assert.equal(
      receipts.entries.some(
        (/** @type {any} */ entry) => entry.action === "restore" && entry.recovered === true,
      ),
      false,
      "不能把 symlink 现场补写成恢复完成回执",
    );
  } finally {
    await rm(fx.dataRoot, { recursive: true, force: true });
    if (outsideBase !== "") await rm(outsideBase, { recursive: true, force: true });
  }
});
