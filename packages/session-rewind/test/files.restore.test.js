// @ts-check
// files.js 单测（restore 组）：恢复计划与执行 / 冲突检测 / 回滚（files.js 恢复相关测试）。
// 共享测试桩见 `test/helpers/files-harness.mjs`。
import assert from "node:assert/strict";
import * as defaultFs from "node:fs/promises";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { CONFLICT_REASONS, FILE_ERROR_CODES } from "../lib/files.js";
import { assertText, listTree, makeFailingFs, makeStore } from "./helpers/files-harness.mjs";

test("planRestore: 每个 path 取锚点内最早的 before，新建文件进回收站", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "a.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 3,
    tool: "write",
    callId: "c1",
    path: "a.txt",
    beforeContent: null,
    afterContent: "v1",
  });
  await writeFile(path.join(cwd, "a.txt"), "v2");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c2",
    path: "a.txt",
    beforeContent: "v1",
    afterContent: "v2",
  });
  await writeFile(path.join(cwd, "b.txt"), "b");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 7,
    tool: "write",
    callId: "c3",
    path: "b.txt",
    beforeContent: null,
    afterContent: "b",
  });

  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.equal(plan.available, true);
  assert.equal(plan.tracked, true);
  assert.deepEqual(
    plan.restore.map((item) => item.path),
    ["a.txt"],
  );
  assert.deepEqual(
    plan.trash.map((item) => item.path),
    ["b.txt"],
  );
  assert.deepEqual(plan.conflicts, []);
  assert.equal(plan.actions.length, 2);
  assert.equal(plan.actions[0].beforeHash !== null, true);
  assert.equal(plan.actions[0].afterHash !== null, true);

  // targetSeq 3：a.txt 在 3 之后被创建 -> 也要移入回收站
  const earliest = await store.planRestore({ sessionId: "s", targetSeq: 3, cwd });
  assert.deepEqual(earliest.restore, []);
  assert.deepEqual(earliest.trash.map((item) => item.path).sort(), ["a.txt", "b.txt"]);

  // 位置参数形式同样可用
  const positional = await store.planRestore("s", 5);
  assert.deepEqual(
    positional.restore.map((item) => item.path),
    ["a.txt"],
  );
  await rm(root, { recursive: true, force: true });
});

test("planRestore: 无 entry 时 available=false，且计划阶段不写任何东西", async () => {
  const { root, home, cwd, store } = await makeStore();
  const empty = await store.planRestore({ sessionId: "nothing", targetSeq: 0, cwd });
  assert.equal(empty.available, false);
  assert.equal(empty.tracked, false);

  await writeFile(path.join(cwd, "a.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 1,
    tool: "write",
    callId: "c1",
    path: "a.txt",
    beforeContent: null,
    afterContent: "v1",
  });
  const before = await listTree(home);
  const workspaceBefore = await listTree(cwd);
  await store.planRestore({ sessionId: "s", targetSeq: 1, cwd });
  assert.deepEqual(await listTree(home), before);
  assert.deepEqual(await listTree(cwd), workspaceBefore);
  await rm(root, { recursive: true, force: true });
});

test("planRestore: 按目标状态判定 —— 只有「既不是 before 也不是 after」才是冲突", async () => {
  const { root, cwd, store } = await makeStore();
  // 记录：新建 modified.txt（after=v1），新建 missing.txt（after=m），删除 unexpected.txt
  //（before=u / after=null）。
  await writeFile(path.join(cwd, "modified.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 2,
    tool: "write",
    callId: "c1",
    path: "modified.txt",
    beforeContent: null,
    afterContent: "v1",
  });
  await writeFile(path.join(cwd, "missing.txt"), "m");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 2,
    tool: "write",
    callId: "c2",
    path: "missing.txt",
    beforeContent: null,
    afterContent: "m",
  });
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 2,
    tool: "apply_patch",
    callId: "c3",
    path: "unexpected.txt",
    beforeContent: "u",
    afterContent: null,
  });
  // 删除后又用不同内容重建：当前既不是 before(u) 也不是 after(不存在)。
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 2,
    tool: "apply_patch",
    callId: "c4",
    path: "deleted-recreated.txt",
    beforeContent: "z",
    afterContent: null,
  });

  // modified.txt 被外部改成第三种内容；missing.txt 被外部删掉（目标本来就是「不存在」）。
  await writeFile(path.join(cwd, "modified.txt"), "external");
  await rm(path.join(cwd, "missing.txt"));
  // unexpected.txt 被外部按 before 内容重新建出来（目标态 = before），应视为已满足。
  await writeFile(path.join(cwd, "unexpected.txt"), "u");
  await writeFile(path.join(cwd, "deleted-recreated.txt"), "different");

  const plan = await store.planRestore({ sessionId: "s", targetSeq: 2, cwd });
  assert.equal(plan.available, false);
  const byPath = new Map(plan.conflicts.map((conflict) => [conflict.path, conflict.reason]));
  assert.equal(byPath.get("modified.txt"), CONFLICT_REASONS.modifiedExternally);
  assert.equal(byPath.get("deleted-recreated.txt"), CONFLICT_REASONS.modifiedExternally);
  // 已满足的路径：不是冲突、也不需要动作。
  assert.equal(byPath.has("missing.txt"), false);
  assert.equal(byPath.has("unexpected.txt"), false);
  assert.deepEqual(plan.actions, []);
  await rm(root, { recursive: true, force: true });
});

test("planRestore/applyRestore: agent 删除的文件回溯时重建（AUD-REW-02）", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "victim.txt"), "precious");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "apply_patch",
    callId: "c1",
    path: "victim.txt",
    beforeContent: "precious",
    afterContent: null,
  });
  await rm(path.join(cwd, "victim.txt"));

  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.equal(plan.available, true);
  assert.deepEqual(plan.conflicts, []);
  assert.deepEqual(
    plan.restore.map((item) => [item.path, item.deleted === true]),
    [["victim.txt", true]],
  );
  assert.deepEqual(plan.actions[0].action, "restore");
  assert.equal(plan.actions[0].currentExists, false);

  const result = await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-deleted" });
  assert.deepEqual(result.restored, ["victim.txt"]);
  assert.deepEqual(result.failed, []);
  await assertText(path.join(cwd, "victim.txt"), "precious");
  await rm(root, { recursive: true, force: true });
});

test("planRestore/applyRestore: 未知父目录被删除后也能重建（mkdir -p）", async () => {
  const { root, cwd, store } = await makeStore();
  await mkdir(path.join(cwd, "nested", "deep"), { recursive: true });
  await writeFile(path.join(cwd, "nested", "deep", "f.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "apply_patch",
    callId: "c1",
    path: "nested/deep/f.txt",
    beforeContent: "v1",
    afterContent: null,
  });
  await rm(path.join(cwd, "nested"), { recursive: true, force: true });

  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.deepEqual(plan.conflicts, []);
  const result = await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-mkdir" });
  assert.deepEqual(result.restored, ["nested/deep/f.txt"]);
  await assertText(path.join(cwd, "nested", "deep", "f.txt"), "v1");
  await rm(root, { recursive: true, force: true });
});

test("planRestore/applyRestore: 重命名（delete + add）回溯后两个名字状态正确", async () => {
  const { root, cwd, store } = await makeStore();
  // apply_patch move：源删除 + 目标新增。
  await writeFile(path.join(cwd, "src.txt"), "moved-content");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "apply_patch",
    callId: "c1",
    path: "src.txt",
    beforeContent: "moved-content",
    afterContent: null,
  });
  await rm(path.join(cwd, "src.txt"));
  await writeFile(path.join(cwd, "dst.txt"), "moved-content");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "apply_patch",
    callId: "c1",
    path: "dst.txt",
    beforeContent: null,
    afterContent: "moved-content",
  });

  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.deepEqual(plan.conflicts, []);
  assert.deepEqual(plan.restore.map((item) => item.path).sort(), ["src.txt"]);
  assert.deepEqual(plan.trash.map((item) => item.path).sort(), ["dst.txt"]);

  const result = await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-rename" });
  assert.deepEqual(result.restored, ["src.txt"]);
  assert.deepEqual(result.trashed, ["dst.txt"]);
  assert.deepEqual(result.failed, []);
  await assertText(path.join(cwd, "src.txt"), "moved-content");
  await assert.rejects(readFile(path.join(cwd, "dst.txt"), "utf8"), /ENOENT/);
  // 旧名字内容进了回收站，可手动取回。
  const trash = await store.listTrash({ sessionId: "s" });
  assert.deepEqual(
    trash[0].paths.map((item) => item.path),
    ["dst.txt"],
  );
  await rm(root, { recursive: true, force: true });
});

test("planRestore: 外部删除的已改动文件报 missing 冲突、不重建（B2）", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "victim.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "victim.txt",
    beforeContent: "v0",
    afterContent: "v1",
  });
  // agent 改过、随后被**外部**删除：不是 agent 删除（afterHash 仍非空），不得静默复活。
  await rm(path.join(cwd, "victim.txt"));

  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.equal(plan.available, false);
  assert.deepEqual(plan.restore, []);
  assert.deepEqual(plan.actions, []);
  assert.deepEqual(
    plan.conflicts.map((item) => [item.path, item.reason]),
    [["victim.txt", CONFLICT_REASONS.missing]],
  );

  let code = "";
  try {
    await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-ext-delete" });
  } catch (error) {
    code = /** @type {any} */ (error).code;
  }
  assert.equal(code, FILE_ERROR_CODES.conflict);
  await assert.rejects(readFile(path.join(cwd, "victim.txt"), "utf8"), /ENOENT/);
  await rm(root, { recursive: true, force: true });
});

test("planRestore/applyRestore: 上次回溯自己移入回收站的文件仍可重建（B2 self-trashed）", async () => {
  const { root, cwd, store } = await makeStore();
  // anchor 5 创建 v1（目标 5 之前不存在），anchor 10 改成 v2。
  await writeFile(path.join(cwd, "F.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "write",
    callId: "c1",
    path: "F.txt",
    beforeContent: null,
    afterContent: "v1",
  });
  await writeFile(path.join(cwd, "F.txt"), "v2");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 10,
    tool: "edit",
    callId: "c2",
    path: "F.txt",
    beforeContent: "v1",
    afterContent: "v2",
  });

  // 先回溯到 5：F 被移入回收站（afterHash v2 落入 trash manifest）。
  const first = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.deepEqual(
    first.trash.map((item) => item.path),
    ["F.txt"],
  );
  await store.applyRestore({ sessionId: "s", cwd, plan: first, auditId: "audit-self-1" });
  await assert.rejects(readFile(path.join(cwd, "F.txt"), "utf8"), /ENOENT/);

  // 再回溯到 7：F 在目标 7 时应存在（anchor 5 已创建），且当前缺失是**上次回溯自己**造成的
  // -> 必须按 before 内容（v1）重建，而不是 missing 冲突。
  const second = await store.planRestore({ sessionId: "s", targetSeq: 7, cwd });
  assert.deepEqual(second.conflicts, []);
  assert.equal(second.available, true);
  assert.deepEqual(
    second.restore.map((item) => [item.path, item.deleted === true, item.note]),
    [["F.txt", true, "missing-because-trashed"]],
  );
  const result = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan: second,
    auditId: "audit-self-2",
  });
  assert.deepEqual(result.restored, ["F.txt"]);
  assert.deepEqual(result.failed, []);
  await assertText(path.join(cwd, "F.txt"), "v1");
  await rm(root, { recursive: true, force: true });
});

test("planRestore/applyRestore: 先回溯到后一轮，再回溯到更早一轮不被拒绝（AUD-REW-03）", async () => {
  const { root, cwd, store } = await makeStore();
  // turn1（anchor 5）改 A；turn2（anchor 10）新建 B。
  await writeFile(path.join(cwd, "A.txt"), "a-v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "A.txt",
    beforeContent: "a-v0",
    afterContent: "a-v1",
  });
  await writeFile(path.join(cwd, "B.txt"), "b");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 10,
    tool: "write",
    callId: "c2",
    path: "B.txt",
    beforeContent: null,
    afterContent: "b",
  });

  // 第一次：回溯到 10，新建的 B 进回收站。
  const first = await store.planRestore({ sessionId: "s", targetSeq: 10, cwd });
  assert.deepEqual(first.conflicts, []);
  const firstResult = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan: first,
    auditId: "audit-first",
  });
  assert.deepEqual(firstResult.trashed, ["B.txt"]);
  await assert.rejects(readFile(path.join(cwd, "B.txt"), "utf8"), /ENOENT/);

  // 第二次：往更早（5）。上一次回溯自己移走的 B 不能被当成「外部缺失」冲突。
  const second = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.deepEqual(second.conflicts, []);
  assert.equal(second.available, true);
  assert.deepEqual(
    second.restore.map((item) => item.path),
    ["A.txt"],
  );
  assert.deepEqual(second.trash, []);
  const secondResult = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan: second,
    auditId: "audit-second",
  });
  assert.deepEqual(secondResult.restored, ["A.txt"]);
  assert.deepEqual(secondResult.failed, []);
  await assertText(path.join(cwd, "A.txt"), "a-v0");
  // B 仍然是「目标之前不存在」的状态，没有被复活。
  await assert.rejects(readFile(path.join(cwd, "B.txt"), "utf8"), /ENOENT/);
  await rm(root, { recursive: true, force: true });
});

test("planRestore/applyRestore: 两次「只还原内容」的回溯都成功（AUD-REW-03）", async () => {
  const { root, cwd, store } = await makeStore();
  // turn1（anchor 5）改 A；turn2（anchor 10）改 C。
  await writeFile(path.join(cwd, "A.txt"), "a-v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "A.txt",
    beforeContent: "a-v0",
    afterContent: "a-v1",
  });
  await writeFile(path.join(cwd, "C.txt"), "c-v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 10,
    tool: "edit",
    callId: "c2",
    path: "C.txt",
    beforeContent: "c-v0",
    afterContent: "c-v1",
  });

  const first = await store.planRestore({ sessionId: "s", targetSeq: 10, cwd });
  assert.deepEqual(first.conflicts, []);
  await store.applyRestore({ sessionId: "s", cwd, plan: first, auditId: "audit-content-1" });
  await assertText(path.join(cwd, "C.txt"), "c-v0");
  await assertText(path.join(cwd, "A.txt"), "a-v1");

  // 第二次：C 当前等于它的 before（上次回溯的产物），不是 modified-externally。
  const second = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.deepEqual(second.conflicts, []);
  assert.equal(second.available, true);
  assert.deepEqual(
    second.restore.map((item) => item.path),
    ["A.txt"],
  );
  const secondResult = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan: second,
    auditId: "audit-content-2",
  });
  assert.deepEqual(secondResult.restored, ["A.txt"]);
  await assertText(path.join(cwd, "A.txt"), "a-v0");
  await assertText(path.join(cwd, "C.txt"), "c-v0");
  await rm(root, { recursive: true, force: true });
});

test("planRestore: 中间态（上次回溯留下的旧 before）不被当成外部改动", async () => {
  const { root, cwd, store } = await makeStore();
  // 同一文件在 anchor 5 与 10 各改一次：v0 -> v1 -> v2。
  await writeFile(path.join(cwd, "F.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "F.txt",
    beforeContent: "v0",
    afterContent: "v1",
  });
  await writeFile(path.join(cwd, "F.txt"), "v2");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 10,
    tool: "edit",
    callId: "c2",
    path: "F.txt",
    beforeContent: "v1",
    afterContent: "v2",
  });

  // 先回溯到 10 -> F 回到 v1（中间态，等于 anchor 10 的 before）。
  const first = await store.planRestore({ sessionId: "s", targetSeq: 10, cwd });
  await store.applyRestore({ sessionId: "s", cwd, plan: first, auditId: "audit-mid-1" });
  await assertText(path.join(cwd, "F.txt"), "v1");

  // 再回溯到 5：当前 v1 是本会话记录过的状态，应继续还原到 v0，而不是冲突拒绝。
  const second = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.deepEqual(second.conflicts, []);
  assert.equal(second.available, true);
  const result = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan: second,
    auditId: "audit-mid-2",
  });
  assert.deepEqual(result.failed, []);
  await assertText(path.join(cwd, "F.txt"), "v0");
  await rm(root, { recursive: true, force: true });
});

test("planRestore: 目标态已满足（全部 no-op）时不产生冲突，也不误报可用", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "A.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    path: "A.txt",
    beforeContent: "v0",
    afterContent: "v1",
  });
  const first = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  await store.applyRestore({ sessionId: "s", cwd, plan: first, auditId: "audit-noop-1" });
  await assertText(path.join(cwd, "A.txt"), "v0");

  // 再回溯到同一个目标：所有路径都等于目标态 -> 没有动作、没有冲突。
  const again = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.deepEqual(again.conflicts, []);
  assert.deepEqual(again.actions, []);
  assert.equal(again.tracked, true);
  assert.equal(again.available, false);
  await rm(root, { recursive: true, force: true });
});

test("summarize: 按目标给出 tracked/anchorCount/fileCount/totalBytes", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "a.txt"), "v1");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 2,
    tool: "write",
    callId: "c1",
    path: "a.txt",
    beforeContent: null,
    afterContent: "v1",
  });
  await writeFile(path.join(cwd, "b.txt"), "bb");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 4,
    tool: "write",
    callId: "c2",
    path: "b.txt",
    beforeContent: null,
    afterContent: "bb",
  });

  const all = await store.summarize("s", 0);
  assert.equal(all.tracked, true);
  assert.equal(all.anchorCount, 2);
  assert.equal(all.fileCount, 2);
  assert.equal(all.totalBytes, 4);
  assert.equal(all.available, true);

  const laterOnly = await store.summarize({ sessionId: "s", targetSeq: 4 });
  assert.equal(laterOnly.anchorCount, 1);
  assert.equal(laterOnly.fileCount, 1);

  const none = await store.summarize("missing", 0);
  assert.deepEqual(none, {
    tracked: false,
    anchorCount: 0,
    fileCount: 0,
    totalBytes: 0,
    available: false,
  });
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: 写回 before 内容 + 新建文件进回收站 + 生成救援点", async () => {
  const { root, cwd, store } = await makeStore();
  await writeFile(path.join(cwd, "a.txt"), "v1");
  await chmod(path.join(cwd, "a.txt"), 0o640);
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "a.txt",
    beforeContent: "v0",
    afterContent: "v1",
    mode: 0o640,
  });
  await writeFile(path.join(cwd, "a.txt"), "v2");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c2",
    path: "a.txt",
    beforeContent: "v1",
    afterContent: "v2",
  });
  await writeFile(path.join(cwd, "new.txt"), "x");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "write",
    callId: "c3",
    path: "new.txt",
    beforeContent: null,
    afterContent: "x",
  });

  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.equal(plan.available, true);
  const result = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan,
    auditId: "audit-1",
    audit: true,
  });
  assert.deepEqual(result.restored, ["a.txt"]);
  assert.deepEqual(result.trashed, ["new.txt"]);
  assert.deepEqual(result.failed, []);
  assert.equal(typeof result.rescueId, "string");
  // 同一 (anchor, path) 多次改动只保留最早的 before（设计 §1）
  await assertText(path.join(cwd, "a.txt"), "v0");
  assert.equal((await defaultFs.stat(path.join(cwd, "a.txt"))).mode & 0o777, 0o640);
  await assert.rejects(readFile(path.join(cwd, "new.txt"), "utf8"), /ENOENT/);

  const trash = await store.listTrash({ sessionId: "s" });
  assert.equal(trash.length, 1);
  assert.equal(trash[0].id, "audit-1");
  assert.deepEqual(
    trash[0].paths.map((item) => item.path),
    ["new.txt"],
  );
  await assertText(path.join(store.paths.trash, "s", "audit-1", "files", "new.txt"), "x");

  const rescues = await store.listRescues({ sessionId: "s" });
  assert.equal(rescues.length, 1);
  assert.equal(rescues[0].targetSeq, 5);
  assert.equal((await store.listRescues("s")).length, 1);
  const audit = await store.readAudit({ sessionId: "s" });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].id, "audit-1");
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: 缺省不写 audit.jsonl（由 service 统一写，避免重复）", async () => {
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
  const result = await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-no-audit" });
  assert.equal(result.trashed.length, 1);
  assert.deepEqual(await store.readAudit({ sessionId: "s" }), []);
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: beforeApply 在救援点之后、文件写入之前调用", async () => {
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
  /** @type {any} */
  let observed = null;
  const result = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan,
    auditId: "audit-hook",
    audit: true,
    beforeApply: async () => {
      observed = {
        rescues: await store.listRescues({ sessionId: "s" }),
        content: await readFile(path.join(cwd, "a.txt"), "utf8"),
      };
      return { markerSeq: 42, removedCount: 3, tokens: 100 };
    },
  });
  assert.equal(observed.rescues.length, 1);
  assert.equal(observed.content, "v1");
  assert.deepEqual(result.restored, ["a.txt"]);
  const audit = await store.readAudit({ sessionId: "s" });
  assert.equal(audit[0].markerSeq, 42);
  assert.equal(audit[0].removedCount, 3);
  assert.equal(audit[0].tokens, 100);
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: beforeApply 抛错时不写任何文件", async () => {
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
  await assert.rejects(
    store.applyRestore({
      sessionId: "s",
      cwd,
      plan,
      auditId: "audit-fail",
      beforeApply: async () => {
        throw new Error("marker append failed");
      },
    }),
    /marker append failed/,
  );
  await assertText(path.join(cwd, "a.txt"), "v1");
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: 救援点创建失败 -> 整体失败且一个字节都不动", async () => {
  const failingFs = makeFailingFs((file) => file.includes(`${path.sep}rescues${path.sep}`));
  const { root, cwd, store } = await makeStore({}, { fs: failingFs });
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
  let code = "";
  try {
    await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-rescue" });
  } catch (error) {
    code = /** @type {any} */ (error).code;
  }
  assert.equal(code, FILE_ERROR_CODES.rescueFailed);
  await assertText(path.join(cwd, "a.txt"), "v1");
  assert.deepEqual(await store.listRescues({ sessionId: "s" }), []);
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: 任一文件失败时用救援点回滚已应用的文件", async () => {
  const { root, cwd, store } = await makeStore();
  await mkdir(path.join(cwd, "sub"), { recursive: true });
  await writeFile(path.join(cwd, "a.txt"), "a-v2");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "a.txt",
    beforeContent: "a-v1",
    afterContent: "a-v2",
  });
  await writeFile(path.join(cwd, "sub", "b.txt"), "b-v2");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c2",
    path: "sub/b.txt",
    beforeContent: "b-v1",
    afterContent: "b-v2",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.equal(plan.actions.length, 2);

  // 计划之后、应用之前外部改动 b.txt -> 该文件在应用阶段失败，触发回滚。
  await writeFile(path.join(cwd, "sub", "b.txt"), "b-external");

  const result = await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-rollback" });
  assert.deepEqual(result.restored, []);
  assert.deepEqual(
    result.failed.map((item) => item.path),
    ["sub/b.txt"],
  );
  assert.deepEqual(result.rolledBack, ["a.txt"]);
  await assertText(path.join(cwd, "a.txt"), "a-v2");
  assert.equal(result.rollbackFailed.length, 0);
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: 回滚失败的文件列在 rollbackFailed 且保留救援点", async () => {
  const failingFs = makeFailingFs(
    (file) =>
      file.includes(`${path.sep}sub${path.sep}`) && !file.includes(`${path.sep}rescues${path.sep}`),
    (file) => file.includes(`${path.sep}rescues${path.sep}`) && file.endsWith(`${path.sep}a.txt`),
  );
  const { root, cwd, store } = await makeStore({}, { fs: failingFs });
  await mkdir(path.join(cwd, "sub"), { recursive: true });
  await writeFile(path.join(cwd, "a.txt"), "a-v2");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "a.txt",
    beforeContent: "a-v1",
    afterContent: "a-v2",
  });
  await writeFile(path.join(cwd, "sub", "b.txt"), "b-v2");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c2",
    path: "sub/b.txt",
    beforeContent: "b-v1",
    afterContent: "b-v2",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  const result = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan,
    auditId: "audit-rollback-fail",
  });
  assert.deepEqual(result.rolledBack, []);
  assert.deepEqual(
    result.rollbackFailed.map((item) => item.path),
    ["a.txt"],
  );
  assert.deepEqual(
    result.failed.map((item) => item.path),
    ["sub/b.txt"],
  );
  assert.equal(result.rescueId !== null, true);
  assert.equal((await store.listRescues({ sessionId: "s" })).length, 1);
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: 计划有冲突时整体拒绝（不创建救援点）", async () => {
  const { root, cwd, store } = await makeStore();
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
  await writeFile(path.join(cwd, "a.txt"), "external");
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  let code = "";
  try {
    await store.applyRestore({ sessionId: "s", cwd, plan, auditId: "audit-conflict" });
  } catch (error) {
    code = /** @type {any} */ (error).code;
  }
  assert.equal(code, FILE_ERROR_CODES.conflict);
  assert.deepEqual(await store.listRescues({ sessionId: "s" }), []);
  await assertText(path.join(cwd, "a.txt"), "external");
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: 覆盖 0644 文件后按捕获模式恢复为 0644", async () => {
  const { root, cwd, store } = await makeStore();
  const target = path.join(cwd, "host-created.txt");
  await writeFile(target, "version one\n");
  await chmod(target, 0o644);
  const before = await store.captureBefore(cwd, "host-created.txt");
  assert.equal(before.ok && before.existedBefore, true);
  assert.equal(before.ok && before.mode, 0o644);
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "write",
    callId: "c1",
    path: "host-created.txt",
    beforeContent: before.ok ? before.text : null,
    afterContent: "version two\n",
    mode: before.ok ? before.mode : null,
  });
  await writeFile(target, "version two\n");
  await chmod(target, 0o600);
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  assert.equal(plan.available, true);
  const result = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan,
    auditId: "audit-0644",
  });
  assert.deepEqual(result.restored, ["host-created.txt"]);
  assert.deepEqual(result.failed, []);
  await assertText(target, "version one\n");
  assert.equal((await defaultFs.stat(target)).mode & 0o777, 0o644);
  await rm(root, { recursive: true, force: true });
});

test("applyRestore/restoreTrash: 新建的 0644 文本文件在回收站往返后仍为 0644", async () => {
  const { root, cwd, store } = await makeStore();
  const target = path.join(cwd, "host-new.txt");
  await writeFile(target, "new\n");
  await chmod(target, 0o644);
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "write",
    callId: "c1",
    path: "host-new.txt",
    beforeContent: null,
    afterContent: "new\n",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  const result = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan,
    auditId: "audit-mode-trash",
  });
  assert.deepEqual(result.trashed, ["host-new.txt"]);
  const trashed = path.join(store.paths.trash, "s", "audit-mode-trash", "files", "host-new.txt");
  assert.equal((await defaultFs.stat(trashed)).mode & 0o777, 0o644);
  const restored = await store.restoreTrash({
    sessionId: "s",
    cwd,
    auditId: "audit-mode-trash",
  });
  assert.deepEqual(restored.restored, ["host-new.txt"]);
  await assertText(target, "new\n");
  assert.equal((await defaultFs.stat(target)).mode & 0o777, 0o644);
  await rm(root, { recursive: true, force: true });
});

test("applyRestore: 旧快照记录的 0600 文件权限按原值恢复", async () => {
  const { root, cwd, store } = await makeStore();
  const target = path.join(cwd, "legacy.txt");
  await writeFile(target, "v1\n");
  await chmod(target, 0o644);
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c1",
    path: "legacy.txt",
    beforeContent: "v0\n",
    afterContent: "v1\n",
    mode: 0o600,
  });
  await writeFile(target, "v2\n");
  await store.recordChange({
    sessionId: "s",
    cwd,
    anchorSeq: 5,
    tool: "edit",
    callId: "c2",
    path: "legacy.txt",
    beforeContent: "v1\n",
    afterContent: "v2\n",
  });
  const plan = await store.planRestore({ sessionId: "s", targetSeq: 5, cwd });
  const result = await store.applyRestore({
    sessionId: "s",
    cwd,
    plan,
    auditId: "audit-0600",
  });
  assert.deepEqual(result.restored, ["legacy.txt"]);
  await assertText(target, "v0\n");
  assert.equal((await defaultFs.stat(target)).mode & 0o777, 0o600);
  await rm(root, { recursive: true, force: true });
});
