// @ts-check
// files.js 单测（core 组）：存储布局 / 路径安全 / before 捕获 / entry 记录（files.js 前三组）。
// 共享测试桩见 `test/helpers/files-harness.mjs`。
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SKIP_REASONS, safeRelativePath } from "../lib/files.js";
import { makeStore } from "./helpers/files-harness.mjs";

test("safeRelativePath: 接受 cwd 内路径并归一化成 POSIX 相对路径", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "session-rewind-path-"));
  const cwd = path.join(root, "work");
  const inside = safeRelativePath(cwd, "src/app.ts");
  assert.deepEqual(inside.ok, true);
  assert.equal(inside.ok && inside.relPath, "src/app.ts");
  assert.equal(inside.ok && inside.absPath, path.join(cwd, "src/app.ts"));
  const absolute = safeRelativePath(cwd, path.join(cwd, "a", "b.txt"));
  assert.equal(absolute.ok && absolute.relPath, "a/b.txt");
  const dotted = safeRelativePath(cwd, "./src/../src/x.ts");
  assert.equal(dotted.ok && dotted.relPath, "src/x.ts");
  await rm(root, { recursive: true, force: true });
});

test("safeRelativePath: 拒绝逃逸、.git、node_modules 与空输入", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "session-rewind-path-"));
  const cwd = path.join(root, "work");
  assert.deepEqual(safeRelativePath(cwd, "../outside.txt"), {
    ok: false,
    reason: SKIP_REASONS.outsideCwd,
  });
  assert.deepEqual(safeRelativePath(cwd, "/etc/passwd"), {
    ok: false,
    reason: SKIP_REASONS.outsideCwd,
  });
  assert.deepEqual(safeRelativePath(cwd, ".git/config"), {
    ok: false,
    reason: SKIP_REASONS.excluded,
  });
  assert.deepEqual(safeRelativePath(cwd, "a/node_modules/x/y.js"), {
    ok: false,
    reason: SKIP_REASONS.excluded,
  });
  assert.deepEqual(safeRelativePath(cwd, ""), { ok: false, reason: SKIP_REASONS.invalidPath });
  assert.deepEqual(safeRelativePath(cwd, "a\0b"), { ok: false, reason: SKIP_REASONS.invalidPath });
  assert.deepEqual(safeRelativePath(cwd, "."), { ok: false, reason: SKIP_REASONS.invalidPath });
  await rm(root, { recursive: true, force: true });
});

test("resolveWorkspacePath: 跳过符号链接，拒绝通过符号链接逃逸", async () => {
  const { root, cwd, store } = await makeStore();
  const outside = path.join(root, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, "secret.txt"), "secret");
  await symlink(path.join(outside, "secret.txt"), path.join(cwd, "link.txt"));
  await symlink(outside, path.join(cwd, "linkdir"));
  const linkedFile = await store.resolveWorkspacePath(cwd, "link.txt");
  assert.deepEqual(linkedFile, { ok: false, reason: SKIP_REASONS.symlink });
  const linkedDir = await store.resolveWorkspacePath(cwd, "linkdir/secret.txt");
  assert.equal(linkedDir.ok, false);
  assert.equal(linkedDir.ok === false && linkedDir.reason, SKIP_REASONS.outsideCwd);
  const created = await store.resolveWorkspacePath(cwd, "new/nested/file.txt");
  assert.equal(created.ok, true);
  assert.equal(created.ok && created.existed, false);
  await rm(root, { recursive: true, force: true });
});

test("captureBefore: 区分新建与改动，保留权限位", async () => {
  const { root, cwd, store } = await makeStore();
  const existing = path.join(cwd, "mode.txt");
  await writeFile(existing, "content");
  await chmod(existing, 0o640);
  const captured = await store.captureBefore(cwd, "mode.txt");
  assert.equal(captured.ok, true);
  assert.equal(captured.ok && captured.existedBefore, true);
  assert.equal(captured.ok && captured.text, "content");
  assert.equal(captured.ok && captured.mode, 0o640);
  const created = await store.captureBefore(cwd, "brand-new.txt");
  assert.equal(created.ok, true);
  assert.equal(created.ok && created.existedBefore, false);
  assert.equal(created.ok && created.content, null);
  await rm(root, { recursive: true, force: true });
});

test("recordChange: 写入 before/after blob 与 entry（含删除）", async () => {
  const { root, cwd, store } = await makeStore();
  const created = await store.recordChange({
    sessionId: "session-a",
    cwd,
    anchorSeq: 5,
    tool: "write",
    callId: "call-1",
    path: "a.txt",
    beforeContent: null,
    afterContent: "hello",
  });
  assert.equal(created.ok, true);
  assert.equal(created.ok && created.entry.existedBefore, false);
  assert.equal(created.ok && created.entry.beforeHash, null);
  assert.equal(created.ok && created.entry.bytes, 5);
  assert.match(String(created.ok && created.entry.afterHash), /^sha256:/);
  const afterBlob = await store.readBlob(created.ok ? created.entry.afterHash : null);
  assert.equal(afterBlob?.toString("utf8"), "hello");

  const updated = await store.recordChange({
    sessionId: "session-a",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "call-2",
    path: "a.txt",
    beforeContent: "hello",
    afterContent: "hello world",
    mode: 0o600,
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.ok && updated.entry.existedBefore, true);
  assert.equal(updated.ok && updated.entry.mode, 0o600);

  const deleted = await store.recordChange({
    sessionId: "session-a",
    cwd,
    anchorSeq: 7,
    tool: "apply_patch",
    callId: "call-3",
    path: "b.txt",
    beforeContent: "bye",
    afterContent: null,
  });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.ok && deleted.entry.afterHash, null);

  const entries = await store.entriesForSession("session-a");
  assert.equal(entries.length, 3);
  assert.deepEqual(
    entries.map((entry) => entry.path),
    ["a.txt", "a.txt", "b.txt"],
  );
  assert.equal(entries[0].anchorSeq, 5);
  assert.equal(entries[2].anchorSeq, 7);
  await rm(root, { recursive: true, force: true });
});

test("recordChange: 超过 8 MiB 上限时 skip 并记录原因", async () => {
  const { root, cwd, store } = await makeStore({ maxFileBytes: 8 });
  const result = await store.recordChange({
    sessionId: "session-size",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "call-size",
    path: "big.txt",
    beforeContent: null,
    afterContent: "0123456789",
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, SKIP_REASONS.tooLarge);
  const entries = await store.entriesForSession("session-size");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].skipped, SKIP_REASONS.tooLarge);
  await rm(root, { recursive: true, force: true });
});

test("recordChange: 含 NUL 的内容按二进制跳过", async () => {
  const { root, cwd, store } = await makeStore();
  const result = await store.recordChange({
    sessionId: "session-bin",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "call-bin",
    path: "bin.dat",
    beforeContent: Buffer.from([0, 1, 2, 3]),
    afterContent: Buffer.from([0, 4]),
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, SKIP_REASONS.binary);
  await writeFile(path.join(cwd, "bin.dat"), Buffer.from([0, 1, 2, 3]));
  const captured = await store.captureBefore(cwd, "bin.dat");
  assert.equal(captured.ok, false);
  assert.equal(captured.ok === false && captured.reason, SKIP_REASONS.binary);
  await rm(root, { recursive: true, force: true });
});

test("recordChange: 拒绝 cwd 外的路径，但落一条 skipped entry（AUD-REW-04）", async () => {
  const { root, cwd, store } = await makeStore();
  const result = await store.recordChange({
    sessionId: "session-escape",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "call-escape",
    path: "../escape.txt",
    beforeContent: null,
    afterContent: "nope",
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, SKIP_REASONS.outsideCwd);
  const entries = await store.entriesForSession("session-escape");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].skipped, SKIP_REASONS.outsideCwd);
  assert.equal(entries[0].path, "../escape.txt");
  await rm(root, { recursive: true, force: true });
});
