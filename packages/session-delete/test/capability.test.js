// @ts-check
import assert from "node:assert/strict";
import { test } from "node:test";
import { describeCapabilities, probeCapabilities } from "../lib/capability.js";

/** @param {Record<string, any>} services */
function ctxWith(services) {
  return {
    get: (/** @type {string} */ name) => services[name],
    parallel: () => {},
    waterfall: () => {},
  };
}

test("缺持久化本体时是 unknown（只读模式）", () => {
  const caps = probeCapabilities(ctxWith({}));
  assert.equal(caps.tier, "unknown");
  assert.ok(caps.notes.includes("missing: persistence.stat"));
  assert.equal(describeCapabilities(caps).tier, "unknown");
});

test("核心齐全但缺 locate / storageDomain 时是 internal", () => {
  const caps = probeCapabilities(
    ctxWith({
      sessionPersistence: { stat() {} },
      workspaceRegistry: { archiveSession() {}, unarchiveSession() {} },
    }),
  );
  assert.equal(caps.tier, "internal");
  assert.equal(caps.checks["persistence.locate"], false);
});

test("缺少 persistence.list 时降级为 internal（体检不可用）", () => {
  const caps = probeCapabilities(
    ctxWith({
      sessionPersistence: { stat() {}, locate() {} },
      workspaceRegistry: { archiveSession() {}, unarchiveSession() {} },
    }),
  );
  assert.equal(caps.tier, "internal");
  assert.equal(caps.checks["persistence.list"], false);
});

test("全部齐全时是 api", () => {
  const caps = probeCapabilities(
    ctxWith({
      sessionPersistence: { stat() {}, locate() {}, list() {} },
      sessions: { get() {}, flush() {}, detachEntered() {}, store: new Map() },
      workspaceRegistry: {
        archiveSession() {},
        archivedSessionIds: [],
        findByMainDirectory() {},
        stopSessionActivity() {},
        unarchiveSession() {},
        pinSession() {},
        unpinSession() {},
        list() {},
      },
      storageDomain: { get() {} },
      agents: { detachEntered() {}, store: new Map() },
    }),
  );
  assert.equal(caps.tier, "api");
  assert.deepEqual(caps.notes, []);
});

test("缺少 workspaceRegistry 时降级为 minimal，而不是禁用", () => {
  const caps = probeCapabilities(
    ctxWith({
      sessionPersistence: { stat() {}, locate() {}, list() {} },
    }),
  );
  assert.equal(caps.tier, "minimal");
  assert.equal(caps.checks["workspace.archive"], false);
});

test("archiveSession 存在但没有停止路径时，归档不再被当成已停止", () => {
  const caps = probeCapabilities(
    ctxWith({
      sessionPersistence: { stat() {}, locate() {}, list() {} },
      workspaceRegistry: { archiveSession() {}, unarchiveSession() {} },
    }),
  );
  assert.equal(caps.checks["workspace.archive"], true);
  assert.equal(caps.checks["workspace.session-stop-current"], false);
  assert.equal(caps.checks["workspace.archive-stop"], false);
});

test("旧宿主有 stopSessionActivity 但归档集合不可读时，不信任宿主停止", () => {
  const withMissingSet = probeCapabilities(
    ctxWith({
      sessionPersistence: { stat() {}, locate() {}, list() {} },
      workspaceRegistry: { archiveSession() {}, stopSessionActivity() {} },
    }),
  );
  assert.equal(withMissingSet.checks["workspace.archive-stop"], false);
  const withThrowingSet = probeCapabilities(
    ctxWith({
      sessionPersistence: { stat() {}, locate() {}, list() {} },
      workspaceRegistry: {
        archiveSession() {},
        stopSessionActivity() {},
        get archivedSessionIds() {
          throw new Error("archive set unavailable");
        },
      },
    }),
  );
  assert.equal(withThrowingSet.checks["workspace.archive-stop"], false);
});

test("0.4 的 findByMainDirectory 特征识别当前停止载荷路径", () => {
  const caps = probeCapabilities(
    ctxWith({
      sessionPersistence: { stat() {}, locate() {}, list() {} },
      workspaceRegistry: {
        archiveSession() {},
        findByMainDirectory() {},
        archivedSessionIds: [],
      },
    }),
  );
  assert.equal(caps.checks["workspace.session-stop-current"], true);
  assert.equal(caps.checks["workspace.archive-stop"], false);
});
