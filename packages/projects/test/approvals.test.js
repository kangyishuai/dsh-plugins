// @ts-check
// lib/approvals.js 的直接单测：审批是**可执行清单**，它的状态机不变量必须能脱库验证
// （不构造 ProjectStore、不碰 projects.json）。store 上的同名方法只是聚合门面。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  APPROVAL_CLAIM_TTL_MS,
  appendApproval,
  claimApproval,
  listApprovals,
  MAX_APPROVALS,
  markApprovalExecuted,
  releaseApproval,
  releaseStaleApprovals,
  resolveApproval,
} from "../lib/approvals.js";

const iso = (/** @type {number} */ value) => new Date(value).toISOString();
/** @param {{ approvals?: any[], audit?: any[] }} [over] */
const state = (over = {}) => ({ approvals: [], audit: [], ...over });
const request = (/** @type {string} */ reason = "r") => ({
  projectId: "p1",
  action: "merge",
  args: {},
  reason,
});

test("appendApproval：形状与 args 上限", () => {
  const s = state();
  const { requestId } = appendApproval(s, request(), 1_000, iso);
  assert.match(requestId, /^apr_/u);
  assert.equal(s.approvals.length, 1);
  assert.equal(s.approvals[0].status, "pending");
  assert.equal(s.approvals[0].at, iso(1_000));
  assert.throws(
    () => appendApproval(s, { ...request(), args: { big: "x".repeat(9000) } }, 1_000, iso),
    /exceed/u,
  );
});

test("appendApproval：队列满时先淘汰已了结的，全是 pending 才拒绝", () => {
  const s = state();
  for (let index = 0; index < MAX_APPROVALS; index += 1) {
    appendApproval(s, request(`r${index}`), 1_000 + index, iso);
  }
  assert.equal(s.approvals.length, MAX_APPROVALS);
  // 全 pending → 拒绝
  assert.throws(() => appendApproval(s, request("overflow"), 2_000, iso), /queue is full/u);
  // 了结 5 条 → 淘汰后能收，且审计留痕
  for (const row of s.approvals.slice(0, 5)) {
    resolveApproval(s, row.requestId, "approved", 2_000, iso);
  }
  const before = s.approvals.length;
  appendApproval(s, request("after"), 2_000, iso);
  const pruned = s.audit.find((entry) => entry.action === "approval/queue-pruned");
  assert.ok(pruned, "淘汰必须留审计");
  assert.equal(pruned.dropped, 5);
  // 500 - 5 + 1
  assert.equal(s.approvals.length, before - 5 + 1);
});

test("claimApproval：重复占位被拒；超过 TTL 可接管并留审计", () => {
  const s = state();
  const { requestId } = appendApproval(s, request(), 0, iso);
  const claim = (/** @type {number} */ now) => claimApproval(s, requestId, now, iso);
  assert.deepEqual(claim(0), { requestId });
  assert.throws(() => claim(1_000), /already claimed/u);
  // 超过 TTL：可接管，且记一条 claim-recovered
  const recovered = claim(APPROVAL_CLAIM_TTL_MS);
  assert.equal(recovered.recovered, true);
  assert.ok(s.audit.some((entry) => entry.action === "approval/claim-recovered"));
});

test("releaseStaleApprovals：只收回超时的，新鲜的保持占位", () => {
  const s = state();
  const fresh = appendApproval(s, request("fresh"), 0, iso).requestId;
  const stale = appendApproval(s, request("stale"), 0, iso).requestId;
  claimApproval(s, stale, 0, iso);
  // fresh 在 TTL 边界之后才占位：到 now 只过了 1ms，仍是新鲜占位
  claimApproval(s, fresh, APPROVAL_CLAIM_TTL_MS, iso);
  const released = releaseStaleApprovals(s, APPROVAL_CLAIM_TTL_MS + 1, {
    now: APPROVAL_CLAIM_TTL_MS + 1,
  });
  assert.deepEqual(
    released.map((row) => row.requestId),
    [stale],
  );
  // 已执行的不能被收回
  markApprovalExecuted(s, fresh, 0, iso, null);
  assert.equal(releaseApproval(s, fresh), false);
});

test("markApprovalExecuted / resolveApproval：已执行不可再动", () => {
  const s = state();
  const { requestId } = appendApproval(s, request(), 0, iso);
  claimApproval(s, requestId, 0, iso);
  const executed = markApprovalExecuted(s, requestId, 10, iso, { ok: true });
  assert.equal(executed.evidence.ok, true);
  assert.equal(executed.claimedAt, null);
  assert.throws(() => resolveApproval(s, requestId, "approved", 20, iso), /already executed/u);
  assert.throws(() => claimApproval(s, requestId, 20, iso), /already executed/u);
});

test("listApprovals：按项目过滤 + limit/offset 分页", () => {
  const s = state();
  for (let index = 0; index < 7; index += 1) {
    appendApproval(s, { ...request(`r${index}`), projectId: index < 5 ? "p1" : "p2" }, index, iso);
  }
  assert.equal(listApprovals(s, "p1").length, 5);
  assert.equal(listApprovals(s).length, 7);
  assert.deepEqual(
    listApprovals(s, "p1", { limit: 2, offset: 1 }).map((row) => row.reason),
    ["r1", "r2"],
  );
  assert.equal(listApprovals(s, "p1", { limit: 0, offset: 0 }).length, 5, "默认不分页");
});
