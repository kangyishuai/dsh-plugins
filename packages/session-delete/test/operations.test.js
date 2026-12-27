// @ts-check
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { readEntry } from "../lib/trash.js";
import { fixture, seedWorkspaceFile } from "./helpers.js";

test("plan 汇总体积、活动、子会话与引用清单", async () => {
  const { ops, sessionId, dataRoot } = await fixture();
  const plan = await ops.plan(sessionId);
  assert.equal(plan.sessionId, sessionId);
  assert.equal(plan.sizeBytes, 4096);
  assert.equal(plan.children.length, 1);
  assert.equal(plan.children[0].id, "child-1");
  assert.equal(plan.blockers.length, 0);
  assert.equal(plan.activity.length, 1);
  assert.ok(plan.removes.length >= 4);
  assert.ok(plan.location);
  await rm(dataRoot, { recursive: true, force: true });
});

test("plan 是只读预演：跑完不产生回收站/journal/审计（ADR 0002 的 dry-run 不变式）", async () => {
  const { ops, sessionId, dataRoot, state } = await fixture();
  const before = {
    trash: await readdir(join(dataRoot, "session-trash")).catch(() => []),
    journal: await readdir(join(dataRoot, "session-trash", "journal")).catch(() => []),
    audit: await readdir(join(dataRoot, "session-trash", "journal")).catch(() => []),
  };
  await ops.plan(sessionId);
  await ops.plan(sessionId); // 跑两次也一样：预演没有副作用
  assert.deepEqual(await readdir(join(dataRoot, "session-trash")).catch(() => []), before.trash);
  assert.deepEqual(
    await readdir(join(dataRoot, "session-trash", "journal")).catch(() => []),
    before.journal,
  );
  // 宿主侧状态也一个都不能动：预演不归档、不停止、不摘引用
  assert.equal(state.archived, false);
  assert.equal(state.stopped, 0);
  assert.equal(state.detached, 0);
  await rm(dataRoot, { recursive: true, force: true });
});

test("plan 对不存在的会话报 not-found", async () => {
  const { ops, dataRoot } = await fixture();
  await assert.rejects(ops.plan("session-missing"), /no session named/);
  await rm(dataRoot, { recursive: true, force: true });
});

test("trash：0.4 归档不让宿主停止，插件单次显式停止后落盘 → 移动 → 摘引用", async () => {
  const { ops, sessionId, sessionDir, state, dataRoot } = await fixture();
  const plan = await ops.plan(sessionId);
  const result = await ops.trash(sessionId, { digest: plan.digest });
  assert.equal(result.ok, true);
  assert.ok(result.entryId);
  assert.ok(result.receiptId);
  assert.equal(result.sessionId, sessionId);
  // 归档只是闸门：摘引用阶段会把归档标记再清掉，所以最终 archived 为 false
  assert.equal(state.archived, false);
  assert.equal(state.detached, 1);
  assert.equal(state.archiveCalls, 1);
  assert.deepEqual(
    state.archiveStopFlags,
    [false],
    "0.4 归档必须关闭宿主内部停止，否则 stopSessionActivity 会吞掉监听器失败",
  );
  assert.equal(state.hostStops, 0, "宿主内部 stop 未被触发");
  assert.equal(state.stopped, 1, "workspace/session-stop 由插件单次显式派发");
  assert.deepEqual(state.parallelCalls, [
    { event: "workspace/session-stop", payload: { sessionIds: [sessionId] } },
  ]);
  // 冷会话没有 live 句柄，不应触发 flush
  assert.equal(state.flushed, 0);
  assert.equal(state.sessionIds.size, 0);
  await assert.rejects(stat(sessionDir));

  const listed = await ops.list();
  assert.equal(listed.entries.length, 1);
  assert.equal(listed.entries[0].sessionId, sessionId);

  const audit = await ops.auditLog(10);
  assert.ok(audit.entries.some((e) => e.action === "trash" && e.result === "ok"));

  const checks = await ops.reconcile(sessionId);
  assert.ok(checks.every((c) => c.status !== "failed"));

  const receipts = await ops.receipts(10);
  assert.ok(
    receipts.entries.some((entry) => entry.action === "trash" && entry.entryId === result.entryId),
  );
  await rm(dataRoot, { recursive: true, force: true });
});

test("trash：宿主没有 archive 能力时仍显式派发一次 session-stop（minimal 降级）", async () => {
  const { ops, sessionId, state, dataRoot } = await fixture({ lateWorkspace: true });
  const plan = await ops.plan(sessionId);
  assert.equal(plan.blockers.length, 0);
  const result = await ops.trash(sessionId, { digest: plan.digest });
  assert.equal(result.ok, true);
  assert.deepEqual(state.archiveStopFlags, []);
  assert.equal(state.archiveCalls, 0);
  assert.equal(state.hostStops, 0);
  assert.equal(state.stopped, 1);
  assert.deepEqual(state.parallelCalls, [
    { event: "workspace/session-stop", payload: { sessionIds: [sessionId] } },
  ]);
  await rm(dataRoot, { recursive: true, force: true });
});

test("trash：archiveSession 失败时不再停止活动，并保持失败/回滚语义", async () => {
  const { ops, sessionId, sessionDir, state, dataRoot } = await fixture({ failArchive: true });
  const plan = await ops.plan(sessionId);
  await assert.rejects(ops.trash(sessionId, { digest: plan.digest }), (error) => {
    assert.equal(/** @type {any} */ (error).code, "session-delete/failed");
    assert.match(/** @type {any} */ (error).message, /archiveSession refused/u);
    return true;
  });
  assert.deepEqual(state.archiveStopFlags, [false]);
  assert.equal(state.archiveCalls, 1);
  assert.equal(state.hostStops, 0);
  assert.equal(state.stopped, 0, "归档失败不能带出「取消运行活动」这一额外副作用");
  assert.deepEqual(state.parallelCalls, []);
  assert.ok((await stat(sessionDir)).isDirectory(), "归档失败后会话目录不能被移动");
  assert.equal(state.sessionIds.has(sessionId), true, "引用不能因为失败被清理");
  const audit = await ops.auditLog(20);
  assert.ok(audit.entries.some((entry) => entry.action === "trash" && entry.result === "failed"));
  await rm(dataRoot, { recursive: true, force: true });
});

test("trash：宿主只归档不停止时插件显式派发一次 session-stop", async () => {
  const { ops, sessionId, state, dataRoot } = await fixture({ archiveStops: false });
  const plan = await ops.plan(sessionId);
  const result = await ops.trash(sessionId, { digest: plan.digest });
  assert.equal(result.ok, true);
  assert.deepEqual(state.archiveStopFlags, [false]);
  assert.equal(state.archiveCalls, 1);
  assert.equal(state.hostStops, 0);
  assert.equal(state.stopped, 1);
  assert.deepEqual(state.parallelCalls, [
    { event: "workspace/session-stop", payload: { sessionIds: [sessionId] } },
  ]);
  await rm(dataRoot, { recursive: true, force: true });
});

test("trash：已归档会话的 archiveSession 是 no-op，插件仍显式停止一次", async () => {
  const { ops, sessionId, state, dataRoot } = await fixture({ archived: true });
  const plan = await ops.plan(sessionId);
  const result = await ops.trash(sessionId, { digest: plan.digest });
  assert.equal(result.ok, true);
  assert.deepEqual(state.archiveStopFlags, [false]);
  assert.equal(state.archiveCalls, 1, "仍会调用宿主的 archiveSession 闸门（幂等 no-op）");
  assert.equal(state.hostStops, 0, "已归档时宿主不派发 stop");
  assert.equal(state.stopped, 1);
  assert.deepEqual(state.parallelCalls, [
    { event: "workspace/session-stop", payload: { sessionIds: [sessionId] } },
  ]);
  await rm(dataRoot, { recursive: true, force: true });
});

test("trash：0.3 宿主由 archiveSession 用旧载荷停止，插件不再补发 0.4 载荷", async () => {
  const { ops, sessionId, state, dataRoot } = await fixture({
    currentHost: false,
    legacyStopPayload: true,
  });
  const plan = await ops.plan(sessionId);
  const result = await ops.trash(sessionId, { digest: plan.digest });
  assert.equal(result.ok, true);
  assert.deepEqual(state.archiveStopFlags, [true], "旧宿主只能由 archiveSession 内部停止");
  assert.equal(state.archiveCalls, 1);
  assert.equal(state.hostStops, 1);
  assert.equal(state.stopped, 1);
  assert.deepEqual(state.parallelCalls, [
    { event: "workspace/session-stop", payload: { sessionId } },
  ]);
  await rm(dataRoot, { recursive: true, force: true });
});

test("trash：0.4 活跃会话先显式停止再重试归档，仍只派发一次 stop", async () => {
  const { ops, sessionId, sessionDir, state, dataRoot } = await fixture({ active: true });
  const plan = await ops.plan(sessionId);
  const result = await ops.trash(sessionId, { digest: plan.digest });
  assert.equal(result.ok, true);
  assert.equal(state.archiveCalls, 2, "第一次因活动被拒（未写盘），停止后重试一次");
  assert.deepEqual(state.archiveStopFlags, [false, false]);
  assert.equal(state.hostStops, 0);
  assert.equal(state.stopped, 1);
  assert.deepEqual(state.parallelCalls, [
    { event: "workspace/session-stop", payload: { sessionIds: [sessionId] } },
  ]);
  await assert.rejects(stat(sessionDir));
  await rm(dataRoot, { recursive: true, force: true });
});

test("trash：0.4 显式 session-stop 失败会中止删除并回滚归档", async () => {
  const { ops, sessionId, sessionDir, state, dataRoot } = await fixture({ failStop: true });
  const plan = await ops.plan(sessionId);
  await assert.rejects(ops.trash(sessionId, { digest: plan.digest }), (error) => {
    assert.equal(/** @type {any} */ (error).code, "session-delete/failed");
    assert.match(/** @type {any} */ (error).message, /session-stop listener failed/u);
    return true;
  });
  assert.deepEqual(state.archiveStopFlags, [false]);
  assert.equal(state.archiveCalls, 1);
  assert.equal(state.hostStops, 0);
  assert.equal(state.stopped, 1);
  assert.equal(state.archived, false, "停止失败后归档闸门已回滚");
  assert.equal(state.unarchiveCalls, 1);
  assert.ok((await stat(sessionDir)).isDirectory(), "停止失败会中止删除，会话目录不动");
  assert.equal(state.sessionIds.has(sessionId), true, "引用不能因为失败被清理");
  const audit = await ops.auditLog(20);
  assert.ok(audit.entries.some((entry) => entry.action === "trash" && entry.result === "failed"));
  await rm(dataRoot, { recursive: true, force: true });
});

test("trash：旧宿主缺 archivedSessionIds 时不信任宿主内部停止，仍显式 stop", async () => {
  const { ops, sessionId, state, dataRoot } = await fixture({
    currentHost: false,
    archiveStops: true,
    legacyStopPayload: true,
    archivedSessionIdsReadable: false,
  });
  const plan = await ops.plan(sessionId);
  const result = await ops.trash(sessionId, { digest: plan.digest });
  assert.equal(result.ok, true);
  assert.deepEqual(state.archiveStopFlags, [false], "停止路径不可验证时不让宿主内部停止");
  assert.equal(state.archiveCalls, 1);
  assert.equal(state.hostStops, 0);
  assert.equal(state.stopped, 1);
  assert.deepEqual(state.parallelCalls, [
    { event: "workspace/session-stop", payload: { sessionIds: [sessionId] } },
  ]);
  await rm(dataRoot, { recursive: true, force: true });
});

test("trash：digest 漂移时拒绝执行", async () => {
  const { ops, sessionId, dataRoot } = await fixture();
  await assert.rejects(
    ops.trash(sessionId, { digest: "deadbeef" }),
    (error) => /** @type {any} */ (error).code === "session-delete/stale-plan",
  );
  await rm(dataRoot, { recursive: true, force: true });
});

test("trash：找不到目录时按 blocked 拒绝，且不改动任何状态", async () => {
  const { ops, sessionId, state, dataRoot } = await fixture({ createDir: false });
  const plan = await ops.plan(sessionId);
  assert.ok(plan.blockers.some((b) => b.code === "session-delete/location-unknown"));
  await assert.rejects(
    ops.trash(sessionId, { digest: plan.digest }),
    (error) => /** @type {any} */ (error).code === "session-delete/blocked",
  );
  assert.equal(state.archived, false);
  await rm(dataRoot, { recursive: true, force: true });
});

test("restore 把会话放回原处并恢复工作区记账", async () => {
  const { ops, sessionId, sessionDir, state, dataRoot } = await fixture();
  const plan = await ops.plan(sessionId);
  const trashed = await ops.trash(sessionId, { digest: plan.digest });
  const restored = await ops.restore(trashed.entryId);
  assert.equal(restored.ok, true);
  assert.equal(restored.restoredTo, sessionDir);
  assert.ok((await stat(join(sessionDir, "session.v4.jsonl.zstd"))).isFile());
  assert.equal(state.sessionIds.has(sessionId), true);
  const listed = await ops.list();
  assert.equal(listed.entries.length, 0);
  await rm(dataRoot, { recursive: true, force: true });
});

test("purge 只清回收站条目", async () => {
  const { ops, sessionId, dataRoot } = await fixture();
  const plan = await ops.plan(sessionId);
  const trashed = await ops.trash(sessionId, { digest: plan.digest });
  const result = await ops.purge(trashed.entryId);
  assert.equal(result.ok, true);
  assert.equal(result.sessionId, sessionId);
  const listed = await ops.list();
  assert.equal(listed.entries.length, 0);
  await rm(dataRoot, { recursive: true, force: true });
});

test("health 报告能力档位与数据根", async () => {
  const { ops, dataRoot } = await fixture();
  const health = await ops.health();
  assert.equal(health.plugin, "@kangyishuai/dsh-session-delete");
  assert.equal(health.dataRoot, dataRoot);
  assert.equal(health.readOnly, false);
  assert.equal(health.capabilities.tier, "internal");
  await rm(dataRoot, { recursive: true, force: true });
});

test("并发 trash 同一会话时第二个被拒绝", async () => {
  /** @type {() => void} */
  let release = () => {};
  /** @type {() => void} */
  let entered = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  const enteredGate = new Promise((resolve) => {
    entered = () => resolve(undefined);
  });
  const { ops, sessionId, dataRoot } = await fixture({
    gate: async () => {
      entered();
      await gate;
    },
  });
  const plan = await ops.plan(sessionId);
  const first = ops.trash(sessionId, { digest: plan.digest });
  // 等第一个操作真的进到 archiveSession（此时 in-flight 必然已置位），再发第二个，
  // 否则「并发」只是运气：第一个可能整体跑完了，第二个就不该被拒。
  await enteredGate;
  await assert.rejects(
    ops.trash(sessionId, { digest: plan.digest }),
    (error) => /** @type {any} */ (error).code === "session-delete/busy",
  );
  release();
  await first;
  await rm(dataRoot, { recursive: true, force: true });
});

test("plan 通过 parentSession 血缘发现子会话（任意深度）", async () => {
  const { ops, sessionId, dataRoot } = await fixture({
    children: [{ id: "child-1", title: "子会话一" }],
  });
  const plan = await ops.plan(sessionId);
  const ids = plan.children.map((/** @type {any} */ child) => child.id);
  assert.ok(ids.includes("child-1"));
  assert.ok(plan.children.find((/** @type {any} */ c) => c.id === "child-1")?.title);
  await rm(dataRoot, { recursive: true, force: true });
});

test("cascade 先删子会话再删自己，回执记录级联结果", async () => {
  const { ops, sessionId, sessionDir, childDirs, dataRoot } = await fixture({
    children: [{ id: "child-1", title: "子会话一" }],
  });
  const plan = await ops.plan(sessionId);
  const result = await ops.trash(sessionId, { digest: plan.digest, cascade: true });
  assert.equal(result.ok, true);
  assert.equal(result.cascaded.length, 1);
  assert.equal(result.cascaded[0].ok, true, JSON.stringify(result.cascaded));
  await assert.rejects(stat(sessionDir));
  await assert.rejects(stat(childDirs[0]));
  const listed = await ops.list();
  assert.equal(listed.entries.length, 2);
  const receipts = await ops.receipts(5);
  assert.ok(receipts.entries[0].cascaded.length === 1);
  await rm(dataRoot, { recursive: true, force: true });
});

test("默认不级联：子会话留在原处", async () => {
  const { ops, sessionId, childDirs, dataRoot } = await fixture({
    children: [{ id: "child-1", title: "子会话一" }],
  });
  const plan = await ops.plan(sessionId);
  const result = await ops.trash(sessionId, { digest: plan.digest });
  assert.equal(result.cascaded.length, 0);
  assert.ok((await stat(childDirs[0])).isDirectory());
  await rm(dataRoot, { recursive: true, force: true });
});

test("restoreMany 批量恢复回收站条目", async () => {
  const { ops, sessionId, dataRoot } = await fixture();
  const plan = await ops.plan(sessionId);
  await ops.trash(sessionId, { digest: plan.digest });
  const listed = await ops.list();
  assert.equal(listed.entries.length, 1);
  const result = await ops.restoreMany({ entryIds: [listed.entries[0].entryId] });
  assert.equal(result.ok, true);
  assert.equal(result.succeeded, 1);
  assert.equal((await ops.list()).entries.length, 0);
  await rm(dataRoot, { recursive: true, force: true });
});

test("purgeMany 逐条彻底删除，并对不存在的条目如实报错", async () => {
  const { ops, sessionId, dataRoot } = await fixture();
  const plan = await ops.plan(sessionId);
  const trashed = await ops.trash(sessionId, { digest: plan.digest });
  const result = await ops.purgeMany({ entryIds: [trashed.entryId, "missing-entry"] });
  assert.equal(result.ok, false);
  assert.equal(result.succeeded, 1);
  assert.equal(
    result.results.find((/** @type {any} */ item) => item.entryId === "missing-entry")?.ok,
    false,
  );
  await rm(dataRoot, { recursive: true, force: true });
});

test("界面偏好经 operations 读写并落盘", async () => {
  const { ops, dataRoot } = await fixture();
  assert.deepEqual(await ops.getPrefs(), { version: 1, cascadeChildren: false });
  const saved = await ops.setPrefs({ cascadeChildren: true });
  assert.equal(saved.cascadeChildren, true);
  assert.equal((await ops.getPrefs()).cascadeChildren, true);
  const raw = JSON.parse(
    await readFile(join(dataRoot, "session-trash", "preferences.json"), "utf8"),
  );
  assert.equal(raw.cascadeChildren, true);
  await rm(dataRoot, { recursive: true, force: true });
});

test("批量接口的硬上限远大于常见规模：80 条不会被整单拒绝", async () => {
  const { ops, dataRoot } = await fixture();
  const ids = Array.from({ length: 80 }, (_, index) => `entry-${index}`);
  const result = await ops.purgeMany({ entryIds: ids });
  // 条目都不存在，所以逐条失败；关键是「没有被整单拒绝」，能拿到逐条结果。
  assert.equal(result.total, 80);
  assert.equal(result.succeeded, 0);
  assert.equal(result.results.length, 80);
  await rm(dataRoot, { recursive: true, force: true });
});

test("planWorkspace 聚合工作区里每个会话的影响面并给出 digest", async () => {
  const { ops, dataRoot } = await fixture({ children: [{ id: "child-1", title: "子代理" }] });
  const preview = await ops.planWorkspace("ws1");
  assert.equal(preview.workspaceId, "ws1");
  assert.equal(preview.total, 1);
  assert.equal(preview.live, 0);
  assert.equal(preview.children, 1, "子会话数量要汇总进来");
  assert.ok(preview.sizeBytes >= 4096);
  assert.match(preview.digest, /^[0-9a-f]{32}$/u);
  assert.deepEqual(preview.missing, []);
  // 同一组事实 → 同一摘要；换工作区 → 不同摘要。
  assert.equal((await ops.planWorkspace("ws1")).digest, preview.digest);
  await rm(dataRoot, { recursive: true, force: true });
});

test("planWorkspace 跳过登记表里已不存在的会话，而不是整单失败", async () => {
  const { ops, state, dataRoot } = await fixture();
  state.sessionIds.add("session-ghost");
  const preview = await ops.planWorkspace("ws1");
  assert.equal(preview.total, 1, "只有真实存在的会话进入影响面");
  assert.deepEqual(preview.missing, ["session-ghost"]);
  await rm(dataRoot, { recursive: true, force: true });
});

test("trashWorkspace 的 digest 漂移会拒绝执行", async () => {
  const { ops, dataRoot } = await fixture();
  await assert.rejects(
    ops.trashWorkspace("ws1", { digest: "deadbeef" }),
    /会话在确认期间发生了变化|发生了变化/u,
  );
  await rm(dataRoot, { recursive: true, force: true });
});

test("trashWorkspace 逐条删除并把全部会话移出工作区记账", async () => {
  const { ops, state, sessionId, dataRoot } = await fixture({
    children: [{ id: "child-1", title: "子代理" }],
  });
  const preview = await ops.planWorkspace("ws1");
  const result = await ops.trashWorkspace("ws1", { digest: preview.digest, cascade: true });
  assert.equal(result.ok, true);
  assert.equal(result.total, 1);
  assert.equal(result.succeeded, 1);
  assert.ok(result.results[0].entryId, "每条都要给出回收站 entryId");
  assert.equal(result.results[0].children, 1, "cascade 生效时报告带走的子会话数");
  assert.equal(state.sessionIds.has(sessionId), false, "工作区记账里不该再留着它");
  const listed = await ops.list();
  assert.equal(listed.entries.length, 2, "父会话与子会话各自进回收站");
  await rm(dataRoot, { recursive: true, force: true });
});

test("trashWorkspace 对不存在的工作区明确报错", async () => {
  const { ops, dataRoot } = await fixture();
  await assert.rejects(ops.planWorkspace("ws-missing"), /找不到工作区/u);
  await rm(dataRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// AUD-SD-02：恢复不能「一律报成功」。置顶状态要真的被保存与还原，引用恢复与校验
// 结果要进回执、进界面，失败必须说出来。
// ---------------------------------------------------------------------------
test("trash 在「归档清 pin」之前取置顶快照，restore 后仍置顶（B1）", async () => {
  const { ops, sessionId, state, dataRoot } = await fixture();
  await seedWorkspaceFile(dataRoot, { pinned: [sessionId], workspaces: { ws1: [sessionId] } });
  const plan = await ops.plan(sessionId);
  const trashed = await ops.trash(sessionId, { digest: plan.digest });
  const meta = await readEntry(dataRoot, trashed.entryId);
  assert.equal(meta.pinned, true, "AUD-SD-06：置顶状态必须写进 meta（此前恒为 null）");
  // 假宿主在 archiveSession 里模拟宿主真实行为「归档同一次写清 pin」。它必须真的清掉，
  // 否则「快照取在归档之后」这个顺序 bug 在单测里永远是绿的（复审 B1）。
  const fileAfterTrash = JSON.parse(
    await readFile(join(dataRoot, "storages", "workspace.json"), "utf8"),
  );
  assert.equal(
    fileAfterTrash.global.pinnedSessionIds.includes(sessionId),
    false,
    "归档必须把 pin 从 workspace.json 清掉（否则这条用例测不出顺序 bug）",
  );
  assert.equal(state.pinned, false, "删除时置顶标记要被摘掉");
  const trashReceipt = (await ops.receipts(5)).entries.find((entry) => entry.action === "trash");
  assert.ok(trashReceipt);
  assert.ok(
    trashReceipt.removed.some(
      (/** @type {any} */ item) => item.id === "workspace-pin" && item.status === "ok",
    ),
    JSON.stringify(trashReceipt.removed),
  );

  const restored = await ops.restore(trashed.entryId);
  assert.equal(restored.ok, true);
  assert.equal(restored.partial, false, JSON.stringify(restored.refs));
  assert.equal(state.pinned, true, "AUD-SD-02：恢复要还原置顶");
  assert.equal(state.sessionIds.has(sessionId), true, "恢复要挂回原工作区");
  assert.ok(restored.checks.find((item) => item.id === "session-dir" && item.status === "ok"));
  assert.ok(restored.checks.find((item) => item.id === "workspace-slot" && item.status === "ok"));
  assert.ok(restored.checks.find((item) => item.id === "workspace-pin" && item.status === "ok"));

  const restoreReceipt = (await ops.receipts(5)).entries.find(
    (entry) => entry.action === "restore",
  );
  assert.ok(Array.isArray(restoreReceipt.refs), "恢复回执要逐项记录引用结果");
  assert.ok(Array.isArray(restoreReceipt.checks), "恢复回执要带恢复后的校验结果");
  assert.equal(restoreReceipt.partial, false);
  // 置顶真的写回宿主存储（不是只在内存里打了个勾）。
  const fileAfterRestore = JSON.parse(
    await readFile(join(dataRoot, "storages", "workspace.json"), "utf8"),
  );
  assert.equal(fileAfterRestore.global.pinnedSessionIds.includes(sessionId), true);
  await rm(dataRoot, { recursive: true, force: true });
});

test("restore 引用恢复失败时如实报告 partial，不再一律报成功", async () => {
  const { ops, sessionId, dataRoot } = await fixture({ failAttach: true, failPin: true });
  await seedWorkspaceFile(dataRoot, { pinned: [sessionId], workspaces: { ws1: [sessionId] } });
  const plan = await ops.plan(sessionId);
  const trashed = await ops.trash(sessionId, { digest: plan.digest });
  const restored = await ops.restore(trashed.entryId);
  assert.equal(restored.ok, true, "会话文件已经回来了，ok 仍是 true");
  assert.equal(restored.partial, true, "引用没恢复成功时不能报完整成功");
  const failed = restored.refs
    .filter((/** @type {any} */ item) => item.status === "failed")
    .map((/** @type {any} */ item) => item.id);
  assert.ok(failed.includes("workspace-pin"), JSON.stringify(restored.refs));
  assert.ok(failed.includes("workspace-slot"), JSON.stringify(restored.refs));
  assert.ok(restored.checks.some((/** @type {any} */ item) => item.status === "failed"));

  const audit = await ops.auditLog(20);
  const restoreEntry = audit.entries.find((entry) => entry.action === "restore");
  assert.ok(restoreEntry);
  assert.match(String(restoreEntry.detail), /未通过/u, "失败原因要进审计，不能只 logger.warn");
  const receipt = (await ops.receipts(5)).entries.find((entry) => entry.action === "restore");
  assert.equal(receipt.partial, true);
  await rm(dataRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// AUD-SD-03：trash 已经移动、收尾失败时，磁盘事实是「会话在回收站」。
// 错误语义、审计与回执都必须跟磁盘一致，而不是一句「删除失败」。
// ---------------------------------------------------------------------------
test("trash 已移动但收尾失败：审计写明已进回收站，并写 partial 回执", async () => {
  /** @type {string} */
  let entryId = "";
  const { ops, sessionId, sessionDir, dataRoot } = await fixture({
    // 在归档步骤里制造一次确定性失败：把 intent 记录文件换成一个目录，
    // 于是 updateOperation（移动后立刻写 entryId）的原子 rename 会 EISDIR。
    // 不依赖 chmod/权限，也不依赖临时文件名（原子写的临时名是随机的）。
    gate: async () => {
      const dir = join(dataRoot, "session-trash", "journal");
      const names = await readdir(dir);
      const record = names.find((name) => name.endsWith(".json"));
      assert.ok(record, "journal 里应当已经有一条 intent 记录");
      await rm(join(dir, String(record)));
      await mkdir(join(dir, String(record)));
    },
  });
  const plan = await ops.plan(sessionId);
  await assert.rejects(ops.trash(sessionId, { digest: plan.digest }), (error) => {
    if (/** @type {any} */ (error).code !== "session-delete/partial") return false;
    assert.equal(/** @type {any} */ (error).details?.partial, true);
    entryId = String(/** @type {any} */ (error).details?.entryId ?? "");
    return true;
  });
  // 数据安全：会话确实在回收站（不是「什么都没发生」，也不是「删丢了」）。
  await assert.rejects(stat(sessionDir));
  const listed = await ops.list();
  assert.equal(listed.entries.length, 1);
  assert.equal(listed.entries[0].sessionId, sessionId);
  assert.ok(entryId.length > 0, "错误详情要给出可以人工恢复的 entryId");

  const audit = await ops.auditLog(20);
  const failed = audit.entries.find(
    (entry) => entry.action === "trash" && entry.result === "failed",
  );
  assert.ok(failed);
  assert.match(String(failed.detail), /已移入回收站/u);
  const partial = (await ops.receipts(10)).entries.find(
    (entry) => entry.action === "trash" && entry.partial === true,
  );
  assert.ok(partial, "partial 回执是事后核对引用清理进度的唯一依据");
  assert.equal(partial.entryId, listed.entries[0].entryId);
  await rm(dataRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// AUD-SD-04：plan 阶段的拒绝必须进审计
// ---------------------------------------------------------------------------
test("plan 阶段的拒绝（stale-plan / not-found）也写拒绝审计", async () => {
  const { ops, sessionId, dataRoot } = await fixture();
  const before = (await ops.auditLog(200)).entries.filter((entry) => entry.result === "refused");
  await assert.rejects(
    ops.trash(sessionId, { digest: "deadbeef" }),
    (error) => /** @type {any} */ (error).code === "session-delete/stale-plan",
  );
  await assert.rejects(ops.trash("session-missing"), /no session named/);
  const refused = (await ops.auditLog(200)).entries.filter((entry) => entry.result === "refused");
  assert.equal(refused.length, before.length + 2, "两次拒绝都要留痕");
  assert.ok(refused.some((entry) => /stale-plan/u.test(String(entry.detail))));
  assert.ok(refused.some((entry) => /not-found/u.test(String(entry.detail))));
  await rm(dataRoot, { recursive: true, force: true });
});

test("restoreMany 把 partial 带进批量结果（批量行才能说出未还原项）", async () => {
  const { ops, sessionId, dataRoot } = await fixture({ failAttach: true });
  await seedWorkspaceFile(dataRoot, { workspaces: { ws1: [sessionId] } });
  const plan = await ops.plan(sessionId);
  const trashed = await ops.trash(sessionId, { digest: plan.digest });
  const batch = await ops.restoreMany({ entryIds: [trashed.entryId] });
  assert.equal(batch.ok, true);
  assert.equal(batch.results[0].ok, true);
  assert.equal(batch.results[0].partial, true);
  await rm(dataRoot, { recursive: true, force: true });
});
