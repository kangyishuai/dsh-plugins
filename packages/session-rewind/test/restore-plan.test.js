// @ts-check
// lib/restore-plan.js 的直接单测：计划层是**纯计算**（读 entries + 读现场），
// 不需要真的跑一次回溯，也不需要经过 files.js 的编排。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createRestorePlan } from "../lib/restore-plan.js";
import { createStoreIo } from "../lib/store-io.js";

const digest = (/** @type {Buffer} */ buffer) => createHash("sha256").update(buffer).digest("hex");
const sha = (/** @type {string} */ text) => `sha256:${digest(Buffer.from(text))}`;

/** 造一套「存储 + 计划」；cwd 是会话工作目录。 */
async function fixture() {
  const home = await fs.mkdtemp(join(tmpdir(), "srw-plan-"));
  const cwd = await fs.mkdtemp(join(tmpdir(), "srw-cwd-"));
  const io = createStoreIo({ fs, home, now: () => 1_700_000_000_000, digest });
  const options = { maxFileBytes: 8 * 1024 * 1024 };
  const planner = createRestorePlan({ fs, home, options, io });
  return { home, cwd, io, planner, options };
}

/** @param {string} cwd @param {string} rel @param {string} text */
async function write(cwd, rel, text) {
  await fs.mkdir(join(cwd, ...rel.split("/").slice(0, -1)), { recursive: true });
  await fs.writeFile(join(cwd, rel), text);
}

/**
 * @param {string} sessionId @param {string} rel @param {{before: string|null, after: string|null, anchorSeq?: number}} state
 */
async function entry(/** @type {any} */ io, sessionId, rel, state) {
  await io.appendEntry(sessionId, {
    v: 1,
    sessionId,
    anchorSeq: state.anchorSeq ?? 1,
    path: rel,
    existedBefore: state.before !== null,
    beforeHash: state.before === null ? null : sha(state.before),
    afterHash: state.after === null ? null : sha(state.after),
    mode: 420,
    bytes: (state.after ?? state.before ?? "").length,
    beforeBytes: (state.before ?? "").length,
    tool: "write",
    callId: null,
    time: 1_700_000_000_000,
  });
}

test("normalizeQuery：位置参数与对象参数两种形式", () => {
  // normalizeQuery 是纯函数，用不到 io；给个最小替身（类型上按 any 处理）
  const fx = createRestorePlan({ fs, home: "/tmp/x", options: {}, io: /** @type {any} */ ({}) });
  assert.deepEqual(fx.normalizeQuery("s1", 7), { sessionId: "s1", targetSeq: 7, cwd: undefined });
  assert.deepEqual(fx.normalizeQuery({ sessionId: "s1", targetSeq: 3, cwd: "/w" }), {
    sessionId: "s1",
    targetSeq: 3,
    cwd: "/w",
  });
  // 非法 seq 回落 0；缺 sessionId 归一成空串（调用方据此判「没有查询」）
  assert.deepEqual(fx.normalizeQuery({ targetSeq: -1 }), {
    sessionId: "",
    targetSeq: 0,
    cwd: undefined,
  });
});

test("planRestoreShell：不可用计划的外壳形状固定", () => {
  const shell = createRestorePlan({
    fs,
    home: "/tmp/x",
    options: {},
    io: /** @type {any} */ ({}),
  }).planRestoreShell();
  assert.equal(shell.available, false);
  assert.deepEqual(shell.restore, []);
  assert.deepEqual(shell.actions, []);
  assert.equal(shell.totalBytes, 0);
});

test("planRestore：外部修改进 conflicts（就地拒绝），代理删除的按记录重建", async () => {
  const fx = await fixture();
  try {
    await entry(fx.io, "s1", "tracked.txt", { before: "a", after: "b" });
    await entry(fx.io, "s1", "changed.txt", { before: "x", after: "y" });
    await entry(fx.io, "s1", "deleted-by-agent.txt", { before: "gone", after: null });
    await write(fx.cwd, "tracked.txt", "b");
    await write(fx.cwd, "changed.txt", "somebody-else");
    const plan = await fx.planner.planRestore({ sessionId: "s1", cwd: fx.cwd, targetSeq: 0 });
    assert.equal(plan.available, false, "有冲突时整体不可恢复");
    assert.deepEqual(plan.conflicts, [{ path: "changed.txt", reason: "modified-externally" }]);
    // 正常可还原 + 被代理删掉的（deleted:true 表示按记录重建）
    assert.ok(plan.restore.some((item) => item.path === "tracked.txt"));
    const rebuilt = plan.restore.find((item) => item.path === "deleted-by-agent.txt");
    assert.equal(rebuilt?.deleted, true);
  } finally {
    await fs.rm(fx.home, { recursive: true, force: true });
    await fs.rm(fx.cwd, { recursive: true, force: true });
  }
});

test("planRestore：记录里的文件已经不存在 → conflicts（missing），不当成可重建", async () => {
  const fx = await fixture();
  try {
    // 目标态是存在的（after 有值），但现在磁盘上没有这个文件：这是现场缺失，需要人工确认
    await entry(fx.io, "s1", "gone.txt", { before: "keep", after: "new" });
    const plan = await fx.planner.planRestore({ sessionId: "s1", cwd: fx.cwd, targetSeq: 0 });
    assert.deepEqual(plan.conflicts, [{ path: "gone.txt", reason: "missing" }]);
    assert.equal(plan.available, false);
  } finally {
    await fs.rm(fx.home, { recursive: true, force: true });
    await fs.rm(fx.cwd, { recursive: true, force: true });
  }
});

test("summarize：便宜的预览（不读现场）与 plan 的结论一致", async () => {
  const fx = await fixture();
  try {
    await entry(fx.io, "s1", "a.txt", { before: "1", after: "2" });
    await write(fx.cwd, "a.txt", "2");
    const preview = await fx.planner.summarize({ sessionId: "s1", cwd: fx.cwd, targetSeq: 0 });
    const plan = await fx.planner.planRestore({ sessionId: "s1", cwd: fx.cwd, targetSeq: 0 });
    // summarize 只看 entries（不读现场）：回答了「有没有东西可回溯 + 影响面多大」
    assert.equal(preview.tracked, true);
    assert.equal(preview.fileCount, 1);
    assert.equal(preview.anchorCount, 1);
    assert.equal(preview.available, true);
    // plan 才读现场：这里文件内容等于 after，所以列进 restore
    assert.equal(plan.available, true);
    assert.deepEqual(
      plan.restore.map((item) => item.path),
      ["a.txt"],
    );
  } finally {
    await fs.rm(fx.home, { recursive: true, force: true });
    await fs.rm(fx.cwd, { recursive: true, force: true });
  }
});
