// @ts-check
// lib/capture.js 的直接单测：捕获层是**安全护栏最密**的一层（跳过原因、大小上限、二进制、逃逸路径），
// 不经过 files.js 的编排也能逐条验证——每条护栏都必须留下可解释的 skipped entry。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createCapture } from "../lib/capture.js";
import { SKIP_REASONS } from "../lib/reasons.js";
import { createStoreIo } from "../lib/store-io.js";

const digest = (/** @type {Buffer} */ buffer) => createHash("sha256").update(buffer).digest("hex");
const ENTRY_VERSION = 1;

/** @param {{ maxFileBytes?: number, blocked?: boolean, pruneEvery?: number }} [over] */
async function fixture(over = {}) {
  const home = await fs.mkdtemp(join(tmpdir(), "srw-capture-"));
  const cwd = await fs.mkdtemp(join(tmpdir(), "srw-capture-cwd-"));
  const io = createStoreIo({ fs, home, now: () => 1_700_000_000_000, digest });
  const state = { captureBlocked: over.blocked === true, lastPruneAt: 0, writesSincePrune: 0 };
  const pruned = /** @type {number[]} */ ([]);
  const capture = createCapture({
    fs,
    home,
    options: { maxFileBytes: over.maxFileBytes ?? 1024, pruneEvery: over.pruneEvery ?? 0 },
    now: () => 1_700_000_000_000,
    logger: { warn() {} },
    state,
    io,
    entryVersion: ENTRY_VERSION,
    prune: async () => {
      pruned.push(Date.now());
    },
  });
  return { home, cwd, io, state, capture, pruned };
}

/** @param {any} fx @param {any} input */
async function change(fx, input) {
  return fx.capture.recordChange({
    sessionId: "s1",
    cwd: fx.cwd,
    anchorSeq: 3,
    tool: "write",
    callId: "c1",
    ...input,
  });
}

test("recordChange：正常写入记 before/after 哈希，entries 可读回", async () => {
  const fx = await fixture();
  try {
    const result = await change(fx, {
      path: "src/a.txt",
      beforeContent: "old",
      afterContent: "new",
    });
    assert.equal(result.ok, true);
    assert.equal(result.entry.path, "src/a.txt");
    assert.match(result.entry.beforeHash, /^sha256:[0-9a-f]{64}$/u);
    assert.match(result.entry.afterHash, /^sha256:[0-9a-f]{64}$/u);
    const entries = await fx.io.readEntries("s1");
    assert.equal(entries.length, 1);
  } finally {
    await fs.rm(fx.home, { recursive: true, force: true });
    await fs.rm(fx.cwd, { recursive: true, force: true });
  }
});

test("recordChange：缺 sessionId / 逃逸路径 / .git 都落 skipped entry（有原因可查）", async () => {
  const fx = await fixture();
  try {
    // 缺 sessionId 属于调用方错误：类型上仍按 any 传入，验证运行时拒绝
    const noSession = await fx.capture.recordChange(
      /** @type {any} */ ({ path: "a.txt", afterContent: "x" }),
    );
    assert.equal(noSession.ok, false);
    assert.equal(noSession.reason, SKIP_REASONS.invalidPath);

    const outside = await change(fx, { path: "../escape.txt", afterContent: "x" });
    assert.equal(outside.reason, SKIP_REASONS.outsideCwd);

    const excluded = await change(fx, { path: ".git/config", afterContent: "x" });
    assert.equal(excluded.reason, SKIP_REASONS.excluded);
    assert.equal(excluded.entry.skipped, SKIP_REASONS.excluded);
  } finally {
    await fs.rm(fx.home, { recursive: true, force: true });
    await fs.rm(fx.cwd, { recursive: true, force: true });
  }
});

test("recordChange：超过大小上限 / 二进制内容 / 不可解码都各自带原因", async () => {
  const fx = await fixture({ maxFileBytes: 8 });
  try {
    const tooLarge = await change(fx, {
      path: "big.txt",
      beforeContent: "",
      afterContent: "x".repeat(64),
    });
    assert.equal(tooLarge.reason, SKIP_REASONS.tooLarge);

    const binary = await change(fx, {
      path: "bin.dat",
      beforeContent: "",
      afterContent: Buffer.from([0x00, 0x01, 0x02]),
    });
    assert.equal(binary.reason, SKIP_REASONS.binary);

    // 内容为 undefined（读不出来）→ unreadable
    const unreadable = await change(fx, { path: "unknown.txt" });
    assert.equal(unreadable.reason, SKIP_REASONS.unreadable);
  } finally {
    await fs.rm(fx.home, { recursive: true, force: true });
    await fs.rm(fx.cwd, { recursive: true, force: true });
  }
});

test("recordChange：捕获闸关闭时直接拒绝（存储写满）", async () => {
  const fx = await fixture({ blocked: true });
  try {
    const result = await change(fx, { path: "a.txt", afterContent: "x" });
    assert.equal(result.ok, false);
    assert.equal(result.reason, SKIP_REASONS.storageFull);
  } finally {
    await fs.rm(fx.home, { recursive: true, force: true });
    await fs.rm(fx.cwd, { recursive: true, force: true });
  }
});

test("recordChange：写到第 N 条时通知编排层做自动清理", async () => {
  const fx = await fixture({ pruneEvery: 1 });
  try {
    await change(fx, { path: "a.txt", beforeContent: "", afterContent: "x" });
    assert.equal(fx.pruned.length, 1, "达到 pruneEvery 后应通知清理");
    assert.equal(fx.state.writesSincePrune, 0, "计数归零");
  } finally {
    await fs.rm(fx.home, { recursive: true, force: true });
    await fs.rm(fx.cwd, { recursive: true, force: true });
  }
});
