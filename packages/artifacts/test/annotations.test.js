// @ts-check
// 批注（v0.3）纯逻辑 + 存储 + 契约三层测试。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  ANNOTATION_LIMITS,
  appendNote,
  normalizeNotes,
  removeNote,
  summarizeNotes,
} from "../lib/annotations.js";
import { CONTRACT, createArtifactLibrary } from "../lib/library.js";
import { createArtifactStore } from "../lib/store.js";

async function makeLibrary() {
  const root = await mkdtemp(join(tmpdir(), "dsh-artifacts-notes-"));
  const store = createArtifactStore({ root });
  return {
    root,
    store,
    library: createArtifactLibrary({ store }),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

test("appendNote：去空白、截断作者、拒绝空文本与非法版本", () => {
  const ok = appendNote([], { version: 2, text: "  好  ", author: "x".repeat(200), now: 5 });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.notes[0], {
    version: 2,
    text: "好",
    createdAt: 5,
    author: "x".repeat(80),
  });

  const empty = appendNote([], { version: 1, text: "   " });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, "artifacts/invalid");

  const badVersion = appendNote([], { version: 0, text: "hi" });
  assert.equal(badVersion.ok, false);
  assert.equal(badVersion.code, "artifacts/invalid");
});

test("appendNote：单条超长与条数上限都回 artifacts/too-large", () => {
  const tooLong = appendNote([], { version: 1, text: "x".repeat(ANNOTATION_LIMITS.maxText + 1) });
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, "artifacts/too-large");

  const full = Array.from({ length: ANNOTATION_LIMITS.maxCount }, () => ({
    version: 1,
    text: "n",
    createdAt: 1,
    author: "",
  }));
  const overflow = appendNote(full, { version: 1, text: "n" });
  assert.equal(overflow.ok, false);
  assert.equal(overflow.code, "artifacts/too-large");
});

test("normalizeNotes：坏条目丢弃，不抛异常", () => {
  const notes = normalizeNotes([
    { version: 1, text: "ok" },
    null,
    { version: 0, text: "bad-version" },
    { version: 2, text: "   " },
    { version: 3, text: "x".repeat(600) },
  ]);
  assert.equal(notes.length, 2);
  assert.equal(notes[1].text.length, ANNOTATION_LIMITS.maxText);
});

test("removeNote：越界给 not-found，命中则返回被删条目", () => {
  const notes = normalizeNotes([
    { version: 1, text: "a" },
    { version: 2, text: "b" },
  ]);
  const bad = removeNote(notes, 9);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "artifacts/not-found");
  const good = removeNote(notes, 0);
  assert.equal(good.ok, true);
  assert.equal(good.removed.text, "a");
  assert.equal(good.notes.length, 1);
});

test("summarizeNotes：只给条数与最近一条", () => {
  assert.deepEqual(summarizeNotes([]), { count: 0, latest: null });
  const notes = normalizeNotes([
    { version: 1, text: "a" },
    { version: 2, text: "b" },
  ]);
  assert.equal(summarizeNotes(notes).count, 2);
  const summary = summarizeNotes(notes);
  assert.equal(summary.latest?.text, "b");
});

test("契约 annotate：追加/删除/未知 id，且 notes.json 落盘", async () => {
  const lib = await makeLibrary();
  try {
    const created = await lib.store.create({ title: "Notes", html: "v1" });
    const added = await lib.library.annotate({ id: created.id, version: 1, text: "第一版的看法" });
    assert.equal(added.ok, true);
    assert.equal(added.contract, CONTRACT);
    assert.equal(added.notes.count, 1);
    assert.equal(added.note.version, 1);

    const again = await lib.library.annotate({ id: created.id, text: "默认落在最新版" });
    assert.equal(again.ok, true);
    assert.equal(again.notes.count, 2);

    const raw = await readFile(join(lib.root, "artifacts", created.id, "notes.json"), "utf8");
    const onDisk = JSON.parse(raw);
    assert.equal(onDisk.length, 2);

    const removed = await lib.library.annotate({ id: created.id, action: "remove", index: 0 });
    assert.equal(removed.ok, true);
    assert.equal(removed.removed.text, "第一版的看法");
    assert.equal(removed.notes.count, 1);

    const unknown = await lib.library.annotate({ id: "nope", text: "x" });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.code, "artifacts/not-found");
  } finally {
    await lib.cleanup();
  }
});

test("notes.json 损坏：报 failed 且**不覆盖**原文件", async () => {
  const lib = await makeLibrary();
  try {
    const created = await lib.store.create({ title: "Broken notes", html: "v1" });
    const path = join(lib.root, "artifacts", created.id, "notes.json");
    await writeFile(path, "{ not json", "utf8");
    const result = await lib.library.annotate({ id: created.id, text: "should not overwrite" });
    assert.equal(result.ok, false);
    assert.equal(result.code, "artifacts/failed");
    const raw = await readFile(path, "utf8");
    assert.equal(raw, "{ not json", "损坏文件必须原样保留，不能被覆盖");
  } finally {
    await lib.cleanup();
  }
});
