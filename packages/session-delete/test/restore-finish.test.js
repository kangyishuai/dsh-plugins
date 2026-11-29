// @ts-check
// lib/restore-finish.js：恢复收尾的共享实现（恢复入口与启动对账两条路径都用它）。
// 这里直接对着**真实 refs 语义**（restoreAllRefs）跑，不复制它的判定逻辑。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  finishRestoreRefs,
  REF_RETRY_DELAY_MS,
  restoredSnapshotOf,
  restoreReceiptOf,
} from "../lib/restore-finish.js";

/** 一个能恢复/失败的假引用。 @param {string} id @param {() => Promise<any> | any} restore */
function fakeRef(id, restore) {
  return { id, label: id, tier: "api", restore };
}

test("restoredSnapshotOf：数组转字符串、只认 boolean、其它一律回落", () => {
  assert.deepEqual(restoredSnapshotOf({ workspaceIds: ["a", 2], pinned: true }), {
    workspaceIds: ["a", "2"],
    pinned: true,
  });
  assert.deepEqual(restoredSnapshotOf({ workspaceIds: null, pinned: "yes" }), {
    workspaceIds: [],
    pinned: null,
  });
  assert.deepEqual(restoredSnapshotOf({}), { workspaceIds: [], pinned: null });
});

test("restoreReceiptOf：回执形状唯一（重检要读它）", () => {
  const snapshot = { workspaceIds: ["ws1"], pinned: false };
  const receipt = restoreReceiptOf({
    sessionId: "s1",
    entryId: "e1",
    title: "标题",
    restoredTo: "/tmp/x",
    refs: [{ id: "r1", status: "ok" }],
    checks: [{ id: "c1", status: "ok" }],
    summary: { partial: false, failures: [] },
    snapshot,
  });
  assert.equal(receipt.action, "restore");
  assert.equal(receipt.sessionId, "s1");
  assert.equal(receipt.entryId, "e1");
  assert.equal(receipt.restoredTo, "/tmp/x");
  assert.deepEqual(receipt.expected, snapshot);
  assert.equal(receipt.partial, false);
  assert.deepEqual(receipt.failures, []);
  assert.ok(!Number.isNaN(Date.parse(receipt.at)));
  // 独有字段由调用方后补（wasLive / recovered），不在这里
  assert.equal("wasLive" in receipt, false);
  assert.equal("recovered" in receipt, false);
});

test("finishRestoreRefs：全部成功只跑一遍", async () => {
  let calls = 0;
  const refs = [fakeRef("a", () => ({ status: "ok" })), fakeRef("b", () => ({ status: "ok" }))];
  const results = await finishRestoreRefs({
    refs,
    snapshot: { workspaceIds: [], pinned: null },
    sessionId: "s1",
    refreshHost: () => {
      calls += 1;
    },
    delay: async () => {},
  });
  assert.equal(results.length, 2);
  assert.ok(results.every((item) => item.status === "ok"));
  assert.equal(calls, 1, "只需要一次能力刷新");
});

test("finishRestoreRefs：失败项重试一次，成功的不会被执行两遍", async () => {
  const attempts = new Map();
  const refs = [
    fakeRef("ok", () => {
      attempts.set("ok", (attempts.get("ok") ?? 0) + 1);
      return { status: "ok" };
    }),
    fakeRef("flaky", () => {
      const n = (attempts.get("flaky") ?? 0) + 1;
      attempts.set("flaky", n);
      if (n === 1) throw new Error("宿主还没挂上");
      return { status: "ok" };
    }),
  ];
  const delays = /** @type {number[]} */ ([]);
  const results = await finishRestoreRefs({
    refs,
    snapshot: { workspaceIds: [], pinned: null },
    sessionId: "s1",
    refreshHost: () => {},
    delay: async (ms) => {
      delays.push(ms);
    },
  });
  const byId = new Map(results.map((item) => [item.id, item]));
  assert.equal(byId.get("ok")?.status, "ok");
  assert.equal(attempts.get("ok"), 1, "成功项不该被重试");
  assert.equal(byId.get("flaky")?.status, "ok", "重试后应转为成功");
  assert.equal(byId.get("flaky")?.retried, true);
  assert.deepEqual(delays, [REF_RETRY_DELAY_MS]);
});

test("finishRestoreRefs：retry=false（对账层）只尝试一次", async () => {
  let attempts = 0;
  const refs = [
    fakeRef("flaky", () => {
      attempts += 1;
      throw new Error("still down");
    }),
  ];
  const results = await finishRestoreRefs({
    refs,
    snapshot: { workspaceIds: [], pinned: null },
    sessionId: "s1",
    retry: false,
    delay: async () => {},
  });
  assert.equal(results[0]?.status, "failed");
  assert.equal(attempts, 1);
});
