// @ts-check
// files.js 单测（trash 组）：回收站 / 救援点 / 写入安全 / usage / prune（files.js 收尾组）。
// 共享测试桩见 `test/helpers/files-harness.mjs`。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as defaultFs from "node:fs/promises";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createFileStore, FILE_ERROR_CODES, MAX_FILE_BYTES, SKIP_REASONS } from "../lib/files.js";
import { assertText, listTree, makeStore } from "./helpers/files-harness.mjs";

test("回收站: listTrash / restoreTrash 往返，且不覆盖已存在文件", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "new.txt"), "x");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "write",
    callId: "c1",
    path: "new.txt",
    beforeContent: null,
    afterContent: "x",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-trash" });
  await assert.rejects(readFile(path.join(cwd, "new.txt"), "utf8"), /ENOENT/);

  const trash = await store.listTrash({ sessionId: "s" });
  assert.equal(trash.length, 1);
  const restored = await store.restoreTrash({ sessionId: "s", cwd, auditId: "audit-trash" });
  assert.deepEqual(restored.restored, ["new.txt"]);
  await assertText(path.join(cwd, "new.txt"), "x");

  // 再放一次，然后占用目标路径 -> 拒绝覆盖
  await rm(path.join(cwd, "new.txt"));
  await writeFile(path.join(cwd, "new.txt"), "x");
  await store.recordChange({
    sessionId: "s2",
    cwd,
    anchorSeq: 5,
    tool: "write",
    callId: "c2",
    path: "new.txt",
    beforeContent: null,
    afterContent: "x",
  });
  const plan2 = await store.planRestore({ sessionId: "s2", targetSeq: 5, cwd });
  await store.applyRestore({ sessionId: "s2", cwd, plan: plan2, auditId: "audit-trash-2" });
  await writeFile(path.join(cwd, "new.txt"), "occupied");
  const blocked = await store.restoreTrash({ sessionId: "s2", cwd, auditId: "audit-trash-2" });
  assert.deepEqual(blocked.restored, []);
  assert.deepEqual(
    blocked.failed.map((item) => item.path),
    ["new.txt"],
  );
  await assertText(path.join(cwd, "new.txt"), "occupied");
  await rm(root, { recursive: true, force: true });
});

test("救援点: restoreRescue 先存 rescue-of-rescue 再写回", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "a.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "a.txt",
    beforeContent: "v0",
    afterContent: "v1",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  const applied = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan,
    auditId: "audit-rescue-restore",
  });
  await assertText(path.join(cwd, "a.txt"), "v0");

  // 之后再改一次，然后从救援点恢复
  await writeFile(path.join(cwd, "a.txt"), "v9");
  const rescueId = String(applied.rescueId);
  const restored = await store.restoreRescue({ sessionId: "s", cwd, rescueId });
  assert.deepEqual(restored.restored, ["a.txt"]);
  assert.deepEqual(restored.failed, []);
  assert.notEqual(restored.safetyRescueId, rescueId);
  await assertText(path.join(cwd, "a.txt"), "v1");
  assert.equal((await store.listRescues({ sessionId: "s" })).length, 2);

  const missing = await store.restoreRescue({ sessionId: "s", cwd, rescueId: "nope" }).then(
    () => "resolved",
    (/** @type {any} */ error) => error.code,
  );
  assert.equal(missing, FILE_ERROR_CODES.rescueNotFound);
  await rm(root, { recursive: true, force: true });
});

test("写入安全: 父目录被换成指向工作区外的 symlink 时 applyRestore 拒绝（AUD-REW-05）", async () => {
  const { root, cwd, store } = await makeStore();
  await mkdir(path.join(cwd, "sub"), { recursive: true });
  await writeFile(path.join(cwd, "sub", "f.txt"), "after-content");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "sub/f.txt",
    beforeContent: "before-content",
    afterContent: "after-content",
  });
  // 计划制定之后（或之前）把父目录换成指向工作区外的符号链接：外部 f.txt 内容与 afterHash 相同。
  const outside = path.join(root, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, "f.txt"), "after-content");
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.deepEqual(plan.conflicts, []);
  assert.deepEqual(
    plan.actions.map((item) => item.action),
    ["restore"],
  );
  await rm(path.join(cwd, "sub"), { recursive: true, force: true });
  await symlink(outside, path.join(cwd, "sub"));

  const result = await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-linkdir" });
  assert.deepEqual(result.restored, []);
  assert.deepEqual(
    result.failed.map((item) => item.path),
    ["sub/f.txt"],
  );
  assert.match(result.failed[0].reason, /outside-cwd/u);
  // 工作区外那个文件没有被改写。
  await assertText(path.join(outside, "f.txt"), "after-content");
  await rm(root, { recursive: true, force: true });
});

test("写入安全: 目标自身是 symlink 时 applyRestore 拒绝（AUD-REW-05）", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "f.txt"), "after-content");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "f.txt",
    beforeContent: "before-content",
    afterContent: "after-content",
  });
  const outside = path.join(root, "outside.txt");
  await writeFile(outside, "after-content");
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  // 先把救援点建好（此时目标还是普通文件），再把目标换成 symlink 复用救援点应用。
  const rescue = await store.createRescue({ sessionId: "s", cwd, plan });
  await rm(path.join(cwd, "f.txt"));
  await symlink(outside, path.join(cwd, "f.txt"));

  const result = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan,
    auditId: "audit-linkfile",
    rescueId: rescue.rescueId,
  });
  assert.deepEqual(result.restored, []);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].reason, /symlink/u);
  await assertText(outside, "after-content");
  await rm(root, { recursive: true, force: true });
});

test("写入安全: 父目录 symlink 逃逸时 restoreRescue 拒绝（AUD-REW-05）", async () => {
  const { root, cwd, store } = await makeStore();
  await mkdir(path.join(cwd, "sub"), { recursive: true });
  await writeFile(path.join(cwd, "sub", "f.txt"), "after-content");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "sub/f.txt",
    beforeContent: "before-content",
    afterContent: "after-content",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  const applied = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan,
    auditId: "audit-rescue-link",
  });
  assert.deepEqual(applied.restored, ["sub/f.txt"]);
  await assertText(path.join(cwd, "sub", "f.txt"), "before-content");

  // 恢复救援点之前把父目录换成工作区外的 symlink。
  const outside = path.join(root, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, "f.txt"), "outside-content");
  await rm(path.join(cwd, "sub"), { recursive: true, force: true });
  await symlink(outside, path.join(cwd, "sub"));

  const rescueId = String(applied.rescueId);
  const restored = await store.restoreRescue({ sessionId: "s", cwd, rescueId });
  assert.deepEqual(restored.restored, []);
  assert.deepEqual(
    restored.failed.map((item) => item.path),
    ["sub/f.txt"],
  );
  assert.match(restored.failed[0].reason, /outside-cwd/u);
  await assertText(path.join(outside, "f.txt"), "outside-content");
  await rm(root, { recursive: true, force: true });
});

test("写入安全: 父目录 symlink 逃逸时 restoreTrash 拒绝（AUD-REW-05）", async () => {
  const { root, cwd, store } = await makeStore();
  await mkdir(path.join(cwd, "sub"), { recursive: true });
  await writeFile(path.join(cwd, "sub", "new.txt"), "created");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "write",
    callId: "c1",
    path: "sub/new.txt",
    beforeContent: null,
    afterContent: "created",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-trash-link" });
  await assert.rejects(readFile(path.join(cwd, "sub", "new.txt"), "utf8"), /ENOENT/);

  const outside = path.join(root, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, "new.txt"), "outside-content");
  await rm(path.join(cwd, "sub"), { recursive: true, force: true });
  await symlink(outside, path.join(cwd, "sub"));

  const restored = await store.restoreTrash({ sessionId: "s", cwd, auditId: "audit-trash-link" });
  assert.deepEqual(restored.restored, []);
  assert.deepEqual(
    restored.failed.map((item) => item.path),
    ["sub/new.txt"],
  );
  assert.match(restored.failed[0].reason, /outside-cwd/u);
  await assertText(path.join(outside, "new.txt"), "outside-content");
  await rm(root, { recursive: true, force: true });
});

test("usage: 统计字节数、entry、blob、trash 与 rescues", async () => {
  const { root, cwd, store } = await makeStore();
  const empty = await store.usage();
  assert.equal(empty.entries, 0);
  assert.equal(empty.sessions, 0);
  await writeFile(path.join(cwd, "a.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "write",
    callId: "c1",
    path: "a.txt",
    beforeContent: null,
    afterContent: "v1",
  });
  const usage = await store.usage();
  assert.equal(usage.entries, 1);
  assert.equal(usage.sessions, 1);
  assert.equal(usage.blobs, 1);
  assert.equal(usage.blobBytes, 2);
  assert.ok(usage.bytes > 0);
  assert.equal(usage.overSoftCap, false);
  await rm(root, { recursive: true, force: true });
});

test("prune: 保留最近 anchor / rescue / trash 操作并清理无引用 blob", async () => {
  const { root, cwd, store } = await makeStore({
    maxAnchors: 2,
    maxRescues: 1,
    maxTrashOps: 1,
    pruneEvery: 0,
  });
  for (let anchor = 1; anchor <= 4; anchor++) {
    const content = `v${anchor}`;
    await writeFile(path.join(cwd, `f${anchor}.txt`), content);
    await store.recordChange({
      sessionId: "s",
      cwd,
      anchorSeq: anchor,
      tool: "write",
      callId: `c${anchor}`,
      path: `f${anchor}.txt`,
      beforeContent: null,
      afterContent: content,
    });
  }
  assert.equal((await store.entriesForSession("s")).length, 4);

  // 两次「新建文件 -> 回收站」操作：各生成一个救援点 + 一个回收站操作
  for (let index = 1; index <= 2; index++) {
    const name = `new-${index}.txt`;
    const content = `n${index}`;
    await writeFile(path.join(cwd, name), content);
    const hash = `sha256:${createHash("sha256").update(content).digest("hex")}`;
    /** @type {any} */
    const plan = {
      available: true,
      tracked: true,
      sessionId: "s",
      targetSeq: 4,
      cwd,
      restore: [],
      trash: [{ path: name, bytes: content.length }],
      skipped: [],
      conflicts: [],
      warnings: [],
      totalBytes: content.length,
      actions: [
        {
          path: name,
          action: "trash",
          beforeHash: null,
          afterHash: hash,
          currentHash: hash,
          bytes: content.length,
          mode: null,
          anchorSeq: 4,
        },
      ],
    };
    await store.applyRestore({ sessionId: "s", cwd, plan, auditId: `audit-${index}` });
  }
  assert.equal((await store.listRescues({ sessionId: "s" })).length, 2);
  assert.equal((await store.listTrash({ sessionId: "s" })).length, 2);

  const report = await store.prune({ sessionId: "s" });
  assert.ok(report.removedAnchors >= 2);
  const anchors = new Set((await store.entriesForSession("s")).map((entry) => entry.anchorSeq));
  assert.equal(anchors.size, 2);
  assert.equal(anchors.has(3), true);
  assert.equal(anchors.has(4), true);
  assert.equal((await store.listRescues({ sessionId: "s" })).length, 1);
  assert.equal((await store.listTrash({ sessionId: "s" })).length, 1);

  // 被丢弃 anchor 的 blob 不再被引用 -> GC 掉（只剩 f3/f4 两个 blob）
  let blobCount = 0;
  for (const prefix of await readdir(store.paths.blobs).catch(() => [])) {
    blobCount += (await readdir(path.join(store.paths.blobs, prefix))).length;
  }
  assert.equal(blobCount, 2);
  assert.equal(report.captureBlocked, false);
  await rm(root, { recursive: true, force: true });
});

test("prune: 软上限无法满足时暂停新捕获（storage-full）", async () => {
  const { root, cwd, store } = await makeStore({ softCapBytes: 1, pruneEvery: 0 });
  await writeFile(path.join(cwd, "a.txt"), "payload");
  const first = await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "c1",
    path: "a.txt",
    beforeContent: null,
    afterContent: "payload",
  });
  assert.equal(first.ok, true);
  const report = await store.prune({});
  assert.equal(report.overSoftCap, true);
  assert.equal(report.captureBlocked, true);
  assert.equal(store.isStorageFull(), true);
  const blocked = await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "edit",
    callId: "c2",
    path: "a.txt",
    beforeContent: "payload",
    afterContent: "payload2",
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.ok === false && blocked.reason, SKIP_REASONS.storageFull);
  await rm(root, { recursive: true, force: true });
});

test("原子写: 恢复后工作区与数据目录里没有残留临时文件", async () => {
  const { root, home, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "a.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "a.txt",
    beforeContent: "v0",
    afterContent: "v1",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-atomic" });
  const workspace = await listTree(cwd);
  const data = await listTree(home);
  for (const entry of [...workspace, ...data]) {
    assert.equal(/\.tmp-/.test(entry), false, `unexpected temp file: ${entry}`);
  }
  await assertText(path.join(cwd, "a.txt"), "v0");
  await rm(root, { recursive: true, force: true });
});

test("recordChange: 捕获失败的路径也落 skipped entry，预览按原因报数（AUD-REW-04）", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(root, "outside.txt"), "x");
  await symlink(path.join(root, "outside.txt"), path.join(cwd, "link.txt"));
  const failed = await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 2,
    tool: "write",
    callId: "c-link",
    path: "link.txt",
    existedBefore: true,
    beforeContent: "x",
    afterContent: "y",
    skipReason: SKIP_REASONS.symlink,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.ok === false && failed.reason, SKIP_REASONS.symlink);
  const entries = await store.entriesForSession("s");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].skipped, SKIP_REASONS.symlink);
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 2, cwd });
  assert.deepEqual(plan.skipped, [{ path: "link.txt", reason: SKIP_REASONS.symlink }]);
  assert.ok(plan.actions.length === 0 && plan.conflicts.length === 0);
  const warning = plan.warnings.find((item) => item.code === "files-skipped");
  assert.ok(warning && /symlink: 1/u.test(warning.message), warning?.message);
  await rm(root, { recursive: true, force: true });
});

test("planRestore: 当前文件超过上限时记为 too-large、不整块读（AUD-REW-12）", async () => {
  const { root, cwd, store } = await makeStore({ maxFileBytes: 64 });
  await writeFile(path.join(cwd, "log.txt"), "small");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "c-log",
    path: "log.txt",
    beforeContent: null,
    afterContent: "small",
  });
  // 外部把被追踪文件写成超过上限的大小：恢复计划不能整块读，也不能把它当普通改动。
  await writeFile(path.join(cwd, "log.txt"), "x".repeat(200));
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 1, cwd });
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.conflicts.length, 0);
  assert.deepEqual(plan.skipped, [{ path: "log.txt", reason: SKIP_REASONS.tooLarge }]);
  assert.equal(plan.available, false);
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: 计划后文件被写成超大时救援点失败、一个字节都不动（AUD-REW-12）", async () => {
  const { root, cwd, store } = await makeStore({ maxFileBytes: 64 });
  const filePath = path.join(cwd, "f.txt");
  await writeFile(filePath, "old");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "c-1",
    path: "f.txt",
    beforeContent: "old",
    afterContent: "new",
  });
  await writeFile(filePath, "new");
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 1, cwd });
  assert.equal(plan.actions.length, 1);
  // 计划与执行之间被外部写大：救援点复制不了原内容，必须整体失败（不能部分写）。
  await writeFile(filePath, "y".repeat(200));
  await assert.rejects(
    () => store.applyRestore({ sessionId: "s", cwd, plan }),
    (error) => /** @type {any} */ (error).code === FILE_ERROR_CODES.rescueFailed,
  );
  assert.equal(await readFile(filePath, "utf8"), "y".repeat(200));
  await rm(root, { recursive: true, force: true });
});

test("restoreRescue: 救援点内容超过上限时拒绝写出（AUD-REW-12）", async () => {
  const { root, cwd, store } = await makeStore({ maxFileBytes: 64 });
  const filePath = path.join(cwd, "f.txt");
  await writeFile(filePath, "v1");
  /** @type {any} */
  const plan = {
    available: true,
    tracked: true,
    sessionId: "s",
    targetSeq: 1,
    cwd,
    restore: [{ path: "f.txt", bytes: 2 }],
    trash: [],
    skipped: [],
    conflicts: [],
    warnings: [],
    totalBytes: 2,
    actions: [
      {
        path: "f.txt",
        action: "restore",
        beforeHash: null,
        afterHash: null,
        currentHash: null,
        bytes: 2,
        mode: null,
        anchorSeq: 0,
      },
    ],
  };
  const rescue = await store.createRescue({ sessionId: "s", cwd, plan });
  // 救援点内容被写大（模拟旧数据/被外部污染）：恢复时必须拒绝，而不是整块读进内存。
  await writeFile(path.join(rescue.dir, "files", "f.txt"), "z".repeat(200));
  const result = await store.restoreRescue({ sessionId: "s", cwd, rescueId: rescue.rescueId });
  assert.equal(result.restored.length, 0);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].reason, /limit/u);
  assert.equal(await readFile(filePath, "utf8"), "v1");
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: beforeApply 失败时丢弃救援点（AUD-REW-13）", async () => {
  const { root, cwd, store } = await makeStore();
  const filePath = path.join(cwd, "f.txt");
  await writeFile(filePath, "old");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "c-1",
    path: "f.txt",
    beforeContent: "old",
    afterContent: "new",
  });
  await writeFile(filePath, "new");
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 1, cwd });
  await assert.rejects(
    () =>
      store.applyRestore({
        sessionId: "s",
        cwd,
        plan,
        beforeApply: () => {
          throw new Error("marker boom");
        },
      }),
    /marker boom/u,
  );
  assert.equal(await readFile(filePath, "utf8"), "new");
  // 救援点不能留下「一次从未发生过的回溯」的幽灵副本。
  assert.deepEqual(await store.listRescues({ sessionId: "s" }), []);
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: 新建文件进回收站后收回被创建的空目录（AUD-REW-15）", async () => {
  const { root, cwd, store } = await makeStore();
  await mkdir(path.join(cwd, "newdir", "nested"), { recursive: true });
  await writeFile(path.join(cwd, "newdir", "nested", "a.txt"), "hi");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "c-1",
    path: "newdir/nested/a.txt",
    beforeContent: null,
    afterContent: "hi",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 1, cwd });
  const result = await store.applyRestore({ sessionId: "s", cwd, plan });
  assert.deepEqual(result.trashed, ["newdir/nested/a.txt"]);
  assert.deepEqual(result.removedDirs, ["newdir/nested", "newdir"]);
  await assert.rejects(() => defaultFs.stat(path.join(cwd, "newdir")), /ENOENT/u);
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: 目录里还有其它文件时不收回目录（AUD-REW-15）", async () => {
  const { root, cwd, store } = await makeStore();
  await mkdir(path.join(cwd, "keep"), { recursive: true });
  await writeFile(path.join(cwd, "keep", "a.txt"), "hi");
  await writeFile(path.join(cwd, "keep", "other.txt"), "keep me");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "c-1",
    path: "keep/a.txt",
    beforeContent: null,
    afterContent: "hi",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 1, cwd });
  const result = await store.applyRestore({ sessionId: "s", cwd, plan });
  assert.deepEqual(result.removedDirs, []);
  assert.equal(await readFile(path.join(cwd, "keep", "other.txt"), "utf8"), "keep me");
  await rm(root, { recursive: true, force: true });
});

test("restoreTrash: 恢复前先建 rescue-of-rescue（AUD-REW-08）", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "n.txt"), "created");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "c-1",
    path: "n.txt",
    beforeContent: null,
    afterContent: "created",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 1, cwd });
  await store.applyRestore({ sessionId: "s", cwd, plan });
  const trashed = await store.listTrash({ sessionId: "s" });
  assert.equal(trashed.length, 1);
  assert.equal(trashed[0].totalBytes, 7);
  const restored = await store.restoreTrash({ sessionId: "s", cwd, auditId: trashed[0].id });
  assert.deepEqual(restored.restored, ["n.txt"]);
  assert.ok(typeof restored.safetyRescueId === "string" && restored.safetyRescueId.length > 0);
  const rescues = await store.listRescues({ sessionId: "s" });
  assert.ok(rescues.some((item) => item.id === restored.safetyRescueId));
  assert.equal(await readFile(path.join(cwd, "n.txt"), "utf8"), "created");
  await rm(root, { recursive: true, force: true });
});

test("clearTrash: dryRun 只报影响面，确认后才永久删除（AUD-REW-08 / ADR 0002）", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "n.txt"), "created");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "c-1",
    path: "n.txt",
    beforeContent: null,
    afterContent: "created",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 1, cwd });
  await store.applyRestore({ sessionId: "s", cwd, plan });
  const [op] = await store.listTrash({ sessionId: "s" });
  const preview = await store.clearTrash({ sessionId: "s", auditId: op.id, dryRun: true });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.files, 1);
  assert.deepEqual(preview.paths, ["n.txt"]);
  assert.equal((await store.listTrash({ sessionId: "s" })).length, 1);
  const cleared = await store.clearTrash({ sessionId: "s", auditId: op.id });
  assert.equal(cleared.dryRun, false);
  assert.equal(cleared.files, 1);
  assert.deepEqual(await store.listTrash({ sessionId: "s" }), []);
  await rm(root, { recursive: true, force: true });
});

test("回收站: 不存在的操作 id 用 trash-not-found，而不是 files-failed（复审 N4）", async () => {
  const { root, cwd, store } = await makeStore();
  await assert.rejects(
    () => store.restoreTrash({ sessionId: "s", cwd, auditId: "missing-trash" }),
    (error) => {
      assert.equal(/** @type {any} */ (error).code, FILE_ERROR_CODES.trashNotFound);
      assert.match(String(/** @type {any} */ (error).message), /missing-trash/u);
      return true;
    },
  );
  await assert.rejects(
    () => store.clearTrash({ sessionId: "s", auditId: "missing-trash" }),
    (error) => {
      assert.equal(/** @type {any} */ (error).code, FILE_ERROR_CODES.trashNotFound);
      return true;
    },
  );
  await rm(root, { recursive: true, force: true });
});

test("collectGarbage: 清掉无引用 blob，保留有引用内容（AUD-REW-24）", async () => {
  const { root, cwd, store } = await makeStore();
  const home = store.home;
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "c-1",
    path: "a.txt",
    beforeContent: null,
    afterContent: "kept",
  });
  const [entry] = await store.entriesForSession("s");
  assert.equal(typeof entry.afterHash, "string");
  const referenced = store.blobPathOf(/** @type {string} */ (entry.afterHash));
  const orphanDir = path.join(home, "blobs", "ff");
  await mkdir(orphanDir, { recursive: true });
  const orphan = path.join(orphanDir, `${"0".repeat(62)}ff`);
  await writeFile(orphan, "garbage");
  const gc = await store.collectGarbage();
  assert.equal(gc.removedBlobs, 1);
  assert.ok(gc.bytesFreed > 0);
  await assert.rejects(() => defaultFs.stat(orphan), /ENOENT/u);
  assert.ok((await readFile(referenced)).length > 0);
  await rm(root, { recursive: true, force: true });
});

test("collectGarbage: entries 读失败时 fail-closed，不删任何 blob（复审 N10）", async () => {
  const { root, cwd, store } = await makeStore();
  const home = store.home;
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "c-1",
    path: "a.txt",
    beforeContent: null,
    afterContent: "kept",
  });
  const orphanDir = path.join(home, "blobs", "ff");
  await mkdir(orphanDir, { recursive: true });
  const orphan = path.join(orphanDir, `${"0".repeat(62)}ff`);
  await writeFile(orphan, "garbage");
  // 把 entries.jsonl 换成目录：stat 成功、readFile 报 EISDIR → readEntries 抛错。
  const entriesFile = path.join(home, "sessions", "s", "entries.jsonl");
  await rm(entriesFile, { force: true });
  await mkdir(entriesFile, { recursive: true });

  const gc = await store.collectGarbage();
  assert.equal(gc.removedBlobs, 0, "读不到 entries 时不能把 blob 当无引用删除");
  assert.equal(gc.bytesFreed, 0);
  assert.equal(gc.skipped, "entries-unreadable");
  const unreadable = gc.unreadableSessions ?? [];
  assert.equal(unreadable.length, 1);
  assert.equal(unreadable[0].sessionId, "s");
  assert.ok((await readFile(orphan)).length > 0, "fail-closed：孤儿 blob 也保留，宁可下次再清");
  await rm(root, { recursive: true, force: true });
});

test("默认上限与常量导出", () => {
  assert.equal(MAX_FILE_BYTES, 8 * 1024 * 1024);
  const store = createFileStore({ home: path.join(tmpdir(), "session-rewind-constants-unused") });
  assert.equal(store.options.maxFileBytes, MAX_FILE_BYTES);
  assert.equal(store.options.maxAnchors, 20);
  assert.equal(store.options.maxRescues, 5);
  assert.equal(store.options.maxTrashOps, 20);
  assert.equal(store.options.softCapBytes, 1024 * 1024 * 1024);
  assert.equal(store.options.pruneEvery, 50);
});
