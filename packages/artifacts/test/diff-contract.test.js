// @ts-check
// `artifacts/diff`（v0.3 版本差异）的契约层测试：信封、错误码、缺省版本、计数口径。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CONTRACT, createArtifactLibrary } from "../lib/library.js";
import { createArtifactStore } from "../lib/store.js";

async function makeLibrary() {
  const root = await mkdtemp(join(tmpdir(), "dsh-artifacts-diff-"));
  const store = createArtifactStore({ root });
  return {
    store,
    library: createArtifactLibrary({ store }),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

/**
 * 建一个三版本文本工件：v1 两行、v2 改第二行、v3 追加一行。
 * @param {any} store
 */
async function seed(store) {
  const created = await store.create({ title: "Diff me", html: "a\nb" });
  await store.append(created.id, { html: "a\nB" });
  await store.append(created.id, { html: "a\nB\nc" });
  return created.id;
}

test("diff：缺省比较 latest 与前一版，信封带 contract 与计数", async () => {
  const lib = await makeLibrary();
  try {
    const id = await seed(lib.store);
    const result = await lib.library.diff({ id });
    assert.equal(result.ok, true);
    assert.equal(result.contract, CONTRACT);
    assert.equal(result.from, 2);
    assert.equal(result.to, 3);
    assert.equal(result.added, 1);
    assert.equal(result.removed, 0);
    assert.equal(result.truncated, false);
    assert.ok(Array.isArray(result.hunks) && result.hunks.length >= 1);
    const plus = result.hunks.flatMap((/** @type {any} */ hunk) =>
      hunk.lines.filter((/** @type {any} */ line) => line.kind === "+"),
    );
    assert.deepEqual(
      plus.map((/** @type {any} */ line) => line.text),
      ["c"],
    );
  } finally {
    await lib.cleanup();
  }
});

test("diff：显式 from/to 生效，且改行体现在 -/+ 两侧", async () => {
  const lib = await makeLibrary();
  try {
    const id = await seed(lib.store);
    const result = await lib.library.diff({ id, from: 1, to: 2 });
    assert.equal(result.ok, true);
    const lines = result.hunks.flatMap((/** @type {any} */ hunk) => hunk.lines);
    assert.ok(lines.some((/** @type {any} */ line) => line.kind === "-" && line.text === "b"));
    assert.ok(lines.some((/** @type {any} */ line) => line.kind === "+" && line.text === "B"));
  } finally {
    await lib.cleanup();
  }
});

test("diff：from === to 时 identical，且不读正文以外的开销（hunks 空）", async () => {
  const lib = await makeLibrary();
  try {
    const id = await seed(lib.store);
    const result = await lib.library.diff({ id, from: 3, to: 3 });
    assert.equal(result.ok, true);
    assert.equal(result.identical, true);
    assert.deepEqual(result.hunks, []);
  } finally {
    await lib.cleanup();
  }
});

test("diff：缺 id / 未知 id / 未知版本 → 对应错误码（不抛异常）", async () => {
  const lib = await makeLibrary();
  try {
    const noId = await lib.library.diff({});
    assert.equal(noId.ok, false);
    assert.equal(noId.code, "artifacts/invalid");

    const unknown = await lib.library.diff({ id: "no-such-id" });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.code, "artifacts/not-found");

    const id = await seed(lib.store);
    const badVersion = await lib.library.diff({ id, from: 1, to: 99 });
    assert.equal(badVersion.ok, false);
    assert.equal(badVersion.code, "artifacts/not-found");
  } finally {
    await lib.cleanup();
  }
});

test("diff：二进制工件拒绝（artifacts/unsupported），不返回乱码文本", async () => {
  const lib = await makeLibrary();
  try {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const created = await lib.store.create({ title: "Img", kind: "image", data: png });
    await lib.store.append(created.id, { kind: "image", data: png });
    const result = await lib.library.diff({ id: created.id });
    assert.equal(result.ok, false);
    assert.equal(result.code, "artifacts/unsupported");
  } finally {
    await lib.cleanup();
  }
});
