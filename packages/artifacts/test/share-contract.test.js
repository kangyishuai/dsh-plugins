// @ts-check
// `artifacts/share`（v0.3 加密分享）契约层：往返、错误码、文件名与正文边界。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { decryptShare } from "../lib/encrypted-share.js";
import { CONTRACT, createArtifactLibrary } from "../lib/library.js";
import { createArtifactStore } from "../lib/store.js";

async function makeLibrary() {
  const root = await mkdtemp(join(tmpdir(), "dsh-artifacts-share-"));
  const store = createArtifactStore({ root });
  return {
    root,
    store,
    library: createArtifactLibrary({ store }),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

/** @param {string} html */
function payloadOf(html) {
  const match =
    /<script type="application\/json" id="dsh-artifact-payload">([\s\S]*?)<\/script>/u.exec(html);
  assert.ok(match, "生成的 HTML 缺少 payload");
  return JSON.parse(/** @type {RegExpExecArray} */ (match)[1]);
}

test("share：口令模式往返（HTML 里的 payload 能用同一口令解开）", async () => {
  const lib = await makeLibrary();
  try {
    const created = await lib.store.create({ title: "Share Me", html: "<h1>secret</h1>" });
    const result = await lib.library.share({
      id: created.id,
      mode: "password",
      password: "a-good-password",
      iterations: 100_000,
    });
    assert.equal(result.ok, true);
    assert.equal(result.contract, CONTRACT);
    assert.equal(result.mode, "password");
    assert.match(result.filename, /\.encrypted\.html$/u);
    assert.ok(result.bytes > 100);
    const decoded = await decryptShare(payloadOf(result.html), { password: "a-good-password" });
    assert.deepEqual(decoded, { ok: true, plaintext: "<h1>secret</h1>" });
  } finally {
    await lib.cleanup();
  }
});

test("share：链接模式返回 key，可用它解密", async () => {
  const lib = await makeLibrary();
  try {
    const created = await lib.store.create({ title: "Link", kind: "markdown", content: "# hi" });
    const result = await lib.library.share({ id: created.id, mode: "link" });
    assert.equal(result.ok, true);
    assert.equal(typeof result.key, "string");
    const decoded = await decryptShare(payloadOf(result.html), { key: result.key });
    assert.deepEqual(decoded, { ok: true, plaintext: "# hi" });
  } finally {
    await lib.cleanup();
  }
});

test("share：未知 id / 未知版本 / 二进制工件 → 对应错误码", async () => {
  const lib = await makeLibrary();
  try {
    const unknown = await lib.library.share({ id: "nope", mode: "link" });
    assert.equal(unknown.code, "artifacts/not-found");

    const noId = await lib.library.share({ mode: "link" });
    assert.equal(noId.code, "artifacts/invalid");

    const created = await lib.store.create({ title: "Bad ver", html: "v1" });
    const badVersion = await lib.library.share({ id: created.id, version: 99, mode: "link" });
    assert.equal(badVersion.code, "artifacts/not-found");

    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const image = await lib.store.create({ title: "Pic", kind: "image", data: png });
    const unsupported = await lib.library.share({ id: image.id, mode: "link" });
    assert.equal(unsupported.code, "artifacts/unsupported");
  } finally {
    await lib.cleanup();
  }
});

test("share：弱口令被拒（不静默降级成弱加密）", async () => {
  const lib = await makeLibrary();
  try {
    const created = await lib.store.create({ title: "Weak", html: "<p>x</p>" });
    const result = await lib.library.share({
      id: created.id,
      mode: "password",
      password: "short",
      iterations: 100_000,
    });
    assert.equal(result.ok, false);
    assert.match(String(result.message), /at least 8/u);
  } finally {
    await lib.cleanup();
  }
});
