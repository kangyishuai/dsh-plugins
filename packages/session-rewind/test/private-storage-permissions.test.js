// @ts-check
// POSIX 权限回归：插件自有目录 0700、私有新文件 0600，工作区恢复与副本保持源 mode。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as defaultFs from "node:fs/promises";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createFileStore } from "../lib/files.js";

const SKIP_POSIX = process.platform === "win32" ? "POSIX permission bits only" : false;

/** @param {string} target */
async function modeOf(target) {
  return (await stat(target)).mode & 0o777;
}

/**
 * 权限断言固定 umask 022；否则 umask 077 会让「漏传 mode」的 0600 用例假通过。
 * @template T
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
async function withUmask022(task) {
  const previous = process.umask(0o022);
  try {
    return await task();
  } finally {
    process.umask(previous);
  }
}

test(
  "ensureReady: existing root, fixed subdirs and nested subtrees are tightened to 0700",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const root = await mkdtemp(path.join(tmpdir(), "srw-perm-existing-"));
      try {
        const home = path.join(root, "session-rewind");
        const dirs = [
          home,
          path.join(home, "blobs"),
          path.join(home, "sessions"),
          path.join(home, "trash"),
          path.join(home, "rescues"),
          path.join(home, "blobs", "ab"),
          path.join(home, "sessions", "s1"),
          path.join(home, "trash", "s1"),
          path.join(home, "trash", "s1", "a1"),
          path.join(home, "trash", "s1", "a1", "files"),
          path.join(home, "trash", "s1", "a1", "files", "nested"),
          path.join(home, "rescues", "s1"),
          path.join(home, "rescues", "s1", "r1"),
          path.join(home, "rescues", "s1", "r1", "files"),
        ];
        for (const dir of dirs) await mkdir(dir, { recursive: true });
        for (const dir of dirs) await chmod(dir, 0o755);
        const outside = path.join(root, "outside");
        await mkdir(outside);
        await chmod(outside, 0o755);
        await symlink(outside, path.join(home, "sessions", "linked"), "dir");
        await writeFile(path.join(home, "meta.json"), '{"version":1,"createdAt":1}\n');
        await chmod(path.join(home, "meta.json"), 0o644);

        const store = createFileStore({ dataRoot: root });
        await store.init();

        for (const dir of dirs) {
          assert.equal(
            await modeOf(dir),
            0o700,
            `${path.relative(home, dir) || "."} should be 0700`,
          );
        }
        assert.equal(await modeOf(outside), 0o755, "a symlinked outside dir must not be touched");
        assert.equal(
          await readFile(path.join(home, "meta.json"), "utf8"),
          '{"version":1,"createdAt":1}\n',
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);

test(
  "ensureReady refuses a symlinked data root without chmod on its target",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const root = await mkdtemp(path.join(tmpdir(), "srw-perm-root-link-"));
      try {
        const home = path.join(root, "session-rewind");
        const outside = path.join(root, "outside");
        await mkdir(outside);
        await chmod(outside, 0o755);
        await symlink(outside, home, "dir");
        const store = createFileStore({ dataRoot: root });
        await assert.rejects(store.init(), /refusing symlinked private storage directory/u);
        assert.equal(await modeOf(outside), 0o755);
        assert.deepEqual(await readdir(outside), []);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);

test(
  "ensureReady refuses symlinked fixed subdirs without touching their targets",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      for (const name of ["blobs", "sessions", "trash", "rescues"]) {
        const root = await mkdtemp(path.join(tmpdir(), `srw-perm-${name}-link-`));
        try {
          const home = path.join(root, "session-rewind");
          await mkdir(home, { recursive: true });
          const outside = path.join(root, "outside");
          await mkdir(outside);
          await chmod(outside, 0o755);
          await symlink(outside, path.join(home, name), "dir");
          const store = createFileStore({ dataRoot: root });
          await assert.rejects(
            store.init(),
            /refusing symlinked private storage directory/u,
            `${name} symlink must be refused`,
          );
          assert.equal(await modeOf(outside), 0o755, `${name} symlink target must stay 0755`);
          assert.deepEqual(await readdir(outside), [], `${name} symlink target must stay empty`);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      }
    }),
);

test(
  "private writes refuse a symlinked parent directory",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const root = await mkdtemp(path.join(tmpdir(), "srw-perm-parent-link-"));
      try {
        const home = path.join(root, "session-rewind");
        const cwd = path.join(root, "work");
        await mkdir(cwd, { recursive: true });
        const store = createFileStore({ dataRoot: root });
        await store.init();

        const outside = path.join(root, "outside");
        await mkdir(outside);
        await chmod(outside, 0o755);
        await symlink(outside, path.join(home, "sessions", "s"), "dir");
        await writeFile(path.join(cwd, "a.txt"), "v1");
        await assert.rejects(
          store.recordChange({
            sessionId: "s",
            cwd,
            anchorSeq: 1,
            tool: "write",
            callId: "c1",
            path: "a.txt",
            beforeContent: null,
            afterContent: "v1",
          }),
          /refusing symlinked private storage directory/u,
        );
        assert.equal(await modeOf(outside), 0o755);
        assert.deepEqual(await readdir(outside), []);

        const outsideBlob = path.join(root, "outside-blob");
        await mkdir(outsideBlob);
        await chmod(outsideBlob, 0o755);
        const digest = createHash("sha256").update("v1").digest("hex");
        await symlink(outsideBlob, path.join(home, "blobs", digest.slice(0, 2)), "dir");
        await assert.rejects(
          store.recordChange({
            sessionId: "s2",
            cwd,
            anchorSeq: 1,
            tool: "write",
            callId: "c2",
            path: "a.txt",
            beforeContent: null,
            afterContent: "v1",
          }),
          /refusing symlinked private storage directory/u,
        );
        assert.equal(await modeOf(outsideBlob), 0o755);
        assert.deepEqual(await readdir(outsideBlob), []);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);

test(
  "new private files are 0600 in 0700 dirs; restored workspace and copies keep source mode",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const root = await mkdtemp(path.join(tmpdir(), "srw-perm-new-"));
      try {
        const home = path.join(root, "session-rewind");
        const cwd = path.join(root, "work");
        await mkdir(cwd, { recursive: true });
        const store = createFileStore({ dataRoot: root });
        await store.init();

        assert.equal(await modeOf(home), 0o700);
        assert.equal(await modeOf(path.join(home, "blobs")), 0o700);
        assert.equal(await modeOf(path.join(home, "sessions")), 0o700);
        assert.equal(await modeOf(path.join(home, "trash")), 0o700);
        assert.equal(await modeOf(path.join(home, "rescues")), 0o700);
        assert.equal(await modeOf(path.join(home, "meta.json")), 0o600);

        const existing = path.join(cwd, "a.txt");
        await writeFile(existing, "v0\n");
        await chmod(existing, 0o644);
        const before = await store.captureBefore(cwd, "a.txt");
        assert.equal(before.ok && before.mode, 0o644);
        await store.recordChange({
          sessionId: "s",
          cwd,
          anchorSeq: 5,
          tool: "edit",
          callId: "c1",
          path: "a.txt",
          beforeContent: before.ok ? before.text : null,
          afterContent: "v1\n",
          mode: before.ok ? before.mode : null,
        });
        await writeFile(existing, "v1\n");
        await chmod(existing, 0o644);
        await store.recordChange({
          sessionId: "s",
          cwd,
          anchorSeq: 5,
          tool: "edit",
          callId: "c2",
          path: "a.txt",
          beforeContent: "v1\n",
          afterContent: "v2\n",
        });
        await writeFile(existing, "v2\n");
        await chmod(existing, 0o644);
        const created = path.join(cwd, "new.txt");
        await writeFile(created, "new\n");
        await chmod(created, 0o644);
        await store.recordChange({
          sessionId: "s",
          cwd,
          anchorSeq: 5,
          tool: "write",
          callId: "c3",
          path: "new.txt",
          beforeContent: null,
          afterContent: "new\n",
        });

        const sessionDir = path.join(home, "sessions", "s");
        assert.equal(await modeOf(sessionDir), 0o700);
        assert.equal(await modeOf(path.join(sessionDir, "meta.json")), 0o600);
        assert.equal(await modeOf(path.join(sessionDir, "entries.jsonl")), 0o600);
        const entries = await store.entriesForSession("s");
        const hash = entries.find((entry) => entry.afterHash?.startsWith("sha256:"))?.afterHash;
        assert.ok(hash, "recorded entry should reference a blob");
        const blob = store.blobPathOf(String(hash));
        assert.equal(await modeOf(path.dirname(blob)), 0o700);
        assert.equal(await modeOf(blob), 0o600);

        await store.appendAudit({ action: "rewind", id: "audit-perm", sessionId: "s" });
        assert.equal(await modeOf(path.join(home, "audit.jsonl")), 0o600);

        const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
        assert.equal(plan.available, true);
        const applied = await store.applyRestore({
          sessionId: "s",
          cwd,
          plan,
          auditId: "audit-perm",
        });
        assert.deepEqual(applied.restored, ["a.txt"]);
        assert.deepEqual(applied.trashed, ["new.txt"]);
        assert.equal(await modeOf(existing), 0o644);
        assert.equal(await readFile(existing, "utf8"), "v0\n");

        const trashDir = path.join(home, "trash", "s", "audit-perm");
        const trashedCopy = path.join(trashDir, "files", "new.txt");
        assert.equal(await modeOf(path.join(home, "trash", "s")), 0o700);
        assert.equal(await modeOf(trashDir), 0o700);
        assert.equal(await modeOf(path.join(trashDir, "files")), 0o700);
        assert.equal(await modeOf(path.join(trashDir, "manifest.json")), 0o600);
        assert.equal(await modeOf(trashedCopy), 0o644);

        const rescues = await store.listRescues({ sessionId: "s" });
        assert.equal(rescues.length, 1);
        const rescueDir = path.join(home, "rescues", "s", String(rescues[0].id));
        const rescuedCopy = path.join(rescueDir, "files", "a.txt");
        assert.equal(await modeOf(rescueDir), 0o700);
        assert.equal(await modeOf(path.join(rescueDir, "files")), 0o700);
        assert.equal(await modeOf(path.join(rescueDir, "manifest.json")), 0o600);
        assert.equal(await modeOf(rescuedCopy), 0o644);

        const restored = await store.restoreTrash({ sessionId: "s", cwd, auditId: "audit-perm" });
        assert.deepEqual(restored.restored, ["new.txt"]);
        assert.equal(await modeOf(created), 0o644);
        assert.equal(await readFile(created, "utf8"), "new\n");
        assert.equal(await modeOf(path.join(home, "audit.jsonl")), 0o600);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);

test("injected fs without chmod remains compatible", async () =>
  withUmask022(async () => {
    const root = await mkdtemp(path.join(tmpdir(), "srw-perm-nochmod-"));
    try {
      const home = path.join(root, "session-rewind");
      const cwd = path.join(root, "work");
      await mkdir(cwd, { recursive: true });
      const noChmod = /** @type {any} */ ({ ...defaultFs, chmod: undefined });
      const store = createFileStore({ dataRoot: root, fs: noChmod });
      await store.init();
      await writeFile(path.join(cwd, "a.txt"), "v1");
      const recorded = await store.recordChange({
        sessionId: "s",
        cwd,
        anchorSeq: 1,
        tool: "write",
        callId: "c1",
        path: "a.txt",
        beforeContent: null,
        afterContent: "v1",
      });
      assert.equal(recorded.ok, true);
      await store.appendAudit({ action: "rewind", id: "audit-nochmod", sessionId: "s" });
      assert.match(await readFile(path.join(home, "audit.jsonl"), "utf8"), /audit-nochmod/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }));
