// @ts-check
// lib/store-io.js 的直接单测：存储层（布局 + 原子写 + blob + entries）不经过 files.js 的编排。
// 这条缝的意义是「布局只有一个所有者」：orphans.js 消费 `store.paths`，测试可以直接断言目录形状。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createStoreIo, errorCode, FILE_ERROR_CODES, hexOf, safeSegment } from "../lib/store-io.js";

const digest = (/** @type {Buffer} */ buffer) => createHash("sha256").update(buffer).digest("hex");

/** @param {string} home */
function ioAt(home) {
  return createStoreIo({ fs, home, now: () => 1_700_000_000_000, digest });
}

test("布局：三个子目录 + sessions 按 sessionId 归一（路径唯一来源）", async () => {
  const home = await fs.mkdtemp(join(tmpdir(), "srw-io-"));
  try {
    const io = ioAt(home);
    assert.equal(io.paths.home, home);
    assert.equal(io.paths.sessions, join(home, "sessions"));
    assert.equal(io.sessionDirOf("s/1"), join(home, "sessions", "s_1"));
    assert.equal(io.trashDirOf("s1", "a1"), join(home, "trash", "s1", "a1"));
    assert.equal(io.rescueDirOf("s1", "r1"), join(home, "rescues", "s1", "r1"));
    // blob 文件名按前两位分层（单层目录放几万个 blob 会拖慢 readdir）
    assert.equal(
      io.blobPathOf(`sha256:ab${"0".repeat(62)}`),
      join(home, "blobs", "ab", `ab${"0".repeat(62)}`),
    );
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("safeSegment / hexOf / errorCode：归一与提取", () => {
  assert.equal(safeSegment("a/b:c"), "a_b_c");
  assert.equal(safeSegment("."), "_");
  assert.equal(safeSegment(".."), "_");
  assert.equal(hexOf("sha256:ABCDEF"), "abcdef");
  assert.equal(hexOf("abcdef"), "abcdef");
  assert.equal(errorCode({ code: "ENOENT" }), "ENOENT");
  assert.equal(errorCode(new Error("x")), "");
  assert.equal(FILE_ERROR_CODES.trashNotFound, "session-rewind/trash-not-found");
});

test("ensureReady + 原子写：meta.json 可读，写失败会落在 .tmp 之外", async () => {
  const home = await fs.mkdtemp(join(tmpdir(), "srw-io-"));
  try {
    const io = ioAt(home);
    await io.ensureReady();
    const meta = await io.readJson(io.paths.meta);
    assert.equal(meta.version, 1);
    assert.equal(typeof meta.createdAt, "number");
    // 原子写：成功后不留下临时兄弟文件
    await io.writeJsonAtomic(join(home, "probe.json"), { ok: true });
    assert.deepEqual(await io.readJson(join(home, "probe.json")), { ok: true });
    const leftovers = (await fs.readdir(home)).filter((name) => name.includes(".tmp"));
    assert.deepEqual(leftovers, []);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("blob：putBlob 内容寻址、readBlob 取回、缺失返回 null", async () => {
  const home = await fs.mkdtemp(join(tmpdir(), "srw-io-"));
  try {
    const io = ioAt(home);
    const { hash, bytes } = await io.putBlob(Buffer.from("hello"));
    assert.match(hash, /^sha256:[0-9a-f]{64}$/u);
    assert.equal(bytes, 5);
    assert.equal((await io.readBlob(hash))?.toString(), "hello");
    assert.equal(await io.readBlob(`sha256:${"0".repeat(64)}`), null);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("entries：append 后 read 能拿到，坏行跳过但不丢其它行", async () => {
  const home = await fs.mkdtemp(join(tmpdir(), "srw-io-"));
  try {
    const io = ioAt(home);
    await io.ensureReady();
    await io.appendEntry("s1", {
      v: 1,
      sessionId: "s1",
      anchorSeq: 5,
      path: "a.txt",
      existedBefore: true,
      beforeHash: null,
      afterHash: "sha256:aa",
      mode: 420,
      bytes: 1,
      beforeBytes: 0,
      tool: "write",
      callId: null,
      time: 1_700_000_000_000,
    });
    // 手写一条坏行：解析要跳过它，而不是让整个读失败
    await fs.appendFile(io.entriesFileOf("s1"), "{not json\n");
    const entries = await io.readEntries("s1");
    assert.equal(entries.length, 1);
    assert.equal(entries[0].path, "a.txt");
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
