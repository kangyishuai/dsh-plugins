// @ts-check
// core/closure.js：证据时效的两个原语（常数 + 时间戳 → 年龄）。
// 三个闸门（逐义务关闭 / 项目级关闭 / 关闭后 stale 扫描）都从这里取时效，不再各写 24h。
import assert from "node:assert/strict";
import { test } from "node:test";

import { ageOfTimestamp, CHECK_TTL_MS, evaluateObligationClosure } from "../lib/core/closure.js";

test("CHECK_TTL_MS 是 24 小时（唯一的时效来源）", () => {
  assert.equal(CHECK_TTL_MS, 24 * 60 * 60 * 1000);
});

test("ageOfTimestamp: ISO 串 → 年龄", () => {
  const now = Date.parse("2026-11-29T12:00:00.000Z");
  assert.equal(ageOfTimestamp("2026-11-29T11:00:00.000Z", now), 60 * 60 * 1000);
  // 恰好 24h：边界值由调用方决定 <= 还是 <，这里只保证算术正确
  assert.equal(ageOfTimestamp("2026-11-28T12:00:00.000Z", now), CHECK_TTL_MS);
});

test("ageOfTimestamp: 解析不出来返回 null（调用方必须按不新鲜处理）", () => {
  assert.equal(ageOfTimestamp(undefined), null);
  assert.equal(ageOfTimestamp(null), null);
  assert.equal(ageOfTimestamp(""), null);
  assert.equal(ageOfTimestamp("not-a-date"), null);
  assert.equal(ageOfTimestamp(0), null);
});

test("ageOfTimestamp: 未来时间戳返回负年龄（由各闸门决定 fail-open 还是 fail-closed）", () => {
  const now = Date.parse("2026-11-29T12:00:00.000Z");
  assert.equal(ageOfTimestamp("2026-11-29T13:00:00.000Z", now), -60 * 60 * 1000);
});

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
/** @param {Partial<Record<string, any>>} over */
const check = (over = {}) => ({
  id: "c1",
  verdict: "pass",
  evidenceFetchedAt: "2026-11-29T11:00:00.000Z",
  implementationDigest: "impl-a",
  ...over,
});

test("evaluateObligationClosure: fresh PASS → 没有 blocker", () => {
  const result = evaluateObligationClosure({
    obligation: { ownerDigest: "impl-a" },
    checks: [check()],
    now: NOW,
  });
  assert.deepEqual(result.blockers, []);
  assert.equal(result.chosen?.id, "c1");
});

test("evaluateObligationClosure: 没有任何检查 → no-fresh-check", () => {
  const result = evaluateObligationClosure({ obligation: {}, checks: [], now: NOW });
  assert.deepEqual(result.blockers, ["no-fresh-check"]);
  assert.equal(result.chosen, null);
});

test("evaluateObligationClosure: 最近一条是 PASS 但过期 → stale-check（fail-closed）", () => {
  const stale = check({ evidenceFetchedAt: "2026-11-27T11:00:00.000Z" });
  const result = evaluateObligationClosure({ obligation: {}, checks: [stale], now: NOW });
  assert.deepEqual(result.blockers, ["stale-check"]);
});

test("evaluateObligationClosure: 最近一条非 PASS → 结论进 blocker", () => {
  const result = evaluateObligationClosure({
    obligation: {},
    checks: [check({ verdict: "fail" })],
    now: NOW,
  });
  assert.deepEqual(result.blockers, ["check-fail"]);
});

test("evaluateObligationClosure: 显式指定的检查已过期 → stale-check", () => {
  const stale = check({ evidenceFetchedAt: "2026-11-20T11:00:00.000Z" });
  const result = evaluateObligationClosure({
    obligation: {},
    checks: [stale],
    checkId: "c1",
    now: NOW,
  });
  assert.deepEqual(result.blockers, ["stale-check"]);
});

test("evaluateObligationClosure: 实现摘要不一致 → implementation-mismatch", () => {
  const result = evaluateObligationClosure({
    obligation: { ownerDigest: "impl-b" },
    checks: [check()],
    now: NOW,
  });
  assert.deepEqual(result.blockers, ["implementation-mismatch"]);
});

test("evaluateObligationClosure: 时钟回拨（检查时间在未来）按不新鲜处理", () => {
  const future = check({ evidenceFetchedAt: "2026-11-30T11:00:00.000Z" });
  const result = evaluateObligationClosure({ obligation: {}, checks: [future], now: NOW });
  assert.deepEqual(result.blockers, ["stale-check"]);
});

test("evaluateObligationClosure: maxAgeMs 可覆盖（同一规则，不同闸门给不同时效）", () => {
  const older = check({ evidenceFetchedAt: "2026-11-27T11:00:00.000Z" });
  const result = evaluateObligationClosure({
    obligation: {},
    checks: [older],
    now: NOW,
    maxAgeMs: 7 * CHECK_TTL_MS,
  });
  assert.deepEqual(result.blockers, []);
});
