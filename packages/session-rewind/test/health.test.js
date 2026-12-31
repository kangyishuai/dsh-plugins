// @ts-check
// health.js 的单测（USIM-U3-06 / AUD-REW-16）：诊断计数如实、文案键可本地化。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildHealth,
  HEALTH_AUDIT_READ_LIMIT,
  PLUGIN_VERSION,
  readPluginVersion,
  sessionHealthFacts,
} from "../lib/health.js";

/**
 * 假 store：usage + readAudit（按真实行数返回）。
 * @param {{auditRecords?: any[], entries?: number, sessions?: number, blobs?: number}} [options]
 */
function storeOf(options = {}) {
  const auditRecords = options.auditRecords ?? [];
  return {
    usage: async () => ({
      bytes: 1234,
      entries: options.entries ?? 0,
      sessions: options.sessions ?? 0,
      blobs: options.blobs ?? 0,
    }),
    /** @param {{limit?: number}} [request] */
    readAudit: async (request = {}) => {
      const limit = typeof request.limit === "number" ? request.limit : 100;
      return auditRecords.slice(0, limit);
    },
  };
}

/** 空孤儿报告。 */
const noOrphans = async () => ({
  sessionIds: [],
  trashIds: [],
  rescueIds: [],
  bytes: 0,
  unknownIds: [],
  unknownWorkspaces: [],
  unreadableWorkspaces: 0,
  incomplete: false,
  enumerationFailed: false,
});

test("buildHealth: 审计条数按真实行数统计（不再恒为 1，USIM-U3-06）", async () => {
  const auditRecords = [{ id: "a1" }, { id: "a2" }, { id: "a3" }, { id: "a4" }];
  const health = await buildHealth({
    dataRoot: "/tmp/d",
    trackingEnabled: true,
    store: storeOf({ auditRecords }),
    findOrphans: noOrphans,
    config: {},
    readOnlyToolInstalled: true,
  });
  const audit = health.checks.find((check) => check.nameKey === "health.audit");
  assert.ok(audit, "audit check missing");
  assert.equal(audit.ok, true);
  assert.equal(audit.detailKey, "health.auditRecords");
  assert.equal(audit.detailParams?.count, 4);
  assert.match(audit.detail, /^4 record/u);
});

test("buildHealth: 超过读取上限时如实说「至少 N 条」", async () => {
  const auditRecords = Array.from({ length: HEALTH_AUDIT_READ_LIMIT }, (_, index) => ({
    id: `a-${index}`,
  }));
  const health = await buildHealth({
    dataRoot: "/tmp/d",
    trackingEnabled: false,
    store: storeOf({ auditRecords }),
    findOrphans: noOrphans,
    config: {},
    readOnlyToolInstalled: false,
  });
  const audit = health.checks.find((check) => check.nameKey === "health.audit");
  assert.equal(audit?.detailKey, "health.auditRecordsAtLeast");
  assert.equal(audit?.detailParams?.count, HEALTH_AUDIT_READ_LIMIT);
  const tracking = health.checks.find((check) => check.nameKey === "health.tracking");
  assert.equal(tracking?.detailKey, "health.disabled");
  const tool = health.checks.find((check) => check.nameKey === "health.readOnlyTool");
  assert.equal(tool?.ok, false);
  assert.equal(tool?.detailKey, "health.notRegistered");
});

test("buildHealth: usage 透传（chat-only 回退时 entries/sessions 为 0 是事实）", async () => {
  const health = await buildHealth({
    dataRoot: "/tmp/d",
    trackingEnabled: true,
    store: storeOf({ entries: 0, sessions: 0, blobs: 4 }),
    findOrphans: noOrphans,
    config: {},
    readOnlyToolInstalled: true,
  });
  const storage = health.checks.find((check) => check.nameKey === "health.storage");
  assert.equal(storage?.detailKey, "health.storageLine");
  assert.deepEqual(storage?.detailParams, { bytes: 1234, entries: 0, sessions: 0 });
  assert.deepEqual(health.usage, { bytes: 1234, entries: 0, sessions: 0, blobs: 4 });
});

test("buildHealth: 孤儿枚举失败/成功两种 detailKey 与计数", async () => {
  const failed = await buildHealth({
    dataRoot: "/tmp/d",
    trackingEnabled: true,
    store: storeOf(),
    findOrphans: async () => ({
      ...(await noOrphans()),
      enumerationFailed: true,
      unreadableWorkspaces: 2,
      unknownWorkspaces: ["ws-x"],
      unknownIds: [{ id: "x" }, { id: "y" }],
    }),
    config: {},
    readOnlyToolInstalled: true,
  });
  const orphanFailed = failed.checks.find((check) => check.nameKey === "health.orphans");
  assert.equal(orphanFailed?.ok, false);
  assert.equal(orphanFailed?.detailKey, "health.orphansSkipped");
  assert.deepEqual(orphanFailed?.detailParams, {
    workspaces: 2,
    unknownLayout: 1,
    kept: 2,
  });

  const ok = await buildHealth({
    dataRoot: "/tmp/d",
    trackingEnabled: true,
    store: storeOf(),
    findOrphans: async () => ({ ...(await noOrphans()), bytes: 512 }),
    config: {},
    readOnlyToolInstalled: true,
  });
  const orphanOk = ok.checks.find((check) => check.nameKey === "health.orphans");
  assert.equal(orphanOk?.detailKey, "health.orphansNone");
  assert.equal(orphanOk?.detailParams?.count, 0);
});

test("buildHealth: 会话检查由 service 注入（marker 形状 + cwd）", async () => {
  const health = await buildHealth({
    dataRoot: "/tmp/d",
    trackingEnabled: true,
    store: storeOf(),
    findOrphans: noOrphans,
    config: {},
    readOnlyToolInstalled: true,
    sessionId: "s1",
    sessionCheck: () =>
      sessionHealthFacts(
        [
          { seq: 1, type: "user/message", data: { source: { kind: "user" } } },
          {
            seq: 2,
            type: "user/message",
            data: { source: { kind: "session-rewind", targetSeq: 1 } },
          },
        ],
        "/tmp/work",
      ),
  });
  const shape = health.checks.find((check) => check.nameKey === "health.markerShape");
  assert.equal(shape?.ok, true);
  assert.deepEqual(shape?.detailParams, { count: 1 });
  const cwd = health.checks.find((check) => check.nameKey === "health.sessionCwd");
  assert.equal(cwd?.ok, true);
  assert.equal(cwd?.detail, "/tmp/work");
});

test("buildHealth: 透传真实插件版本，schema version 仍为 1（缺失/非字符串回落空串）", async () => {
  const base = {
    dataRoot: "/tmp/d",
    trackingEnabled: true,
    store: storeOf(),
    findOrphans: noOrphans,
    config: {},
    readOnlyToolInstalled: true,
  };
  const packageVersion = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ).version;
  assert.equal(PLUGIN_VERSION, packageVersion, "PLUGIN_VERSION 必须来自安装包 package.json");

  const health = await buildHealth({ ...base, pluginVersion: packageVersion });
  assert.equal(health.version, 1);
  assert.equal(health.pluginVersion, packageVersion);
  assert.equal(health.usageAvailable, true);
  assert.equal(health.ok, true);
  const init = health.checks.find((check) => check.nameKey === "health.storageInit");
  assert.equal(init?.ok, true);
  assert.equal(init?.detailKey, "health.initialized");

  const missing = await buildHealth(base);
  assert.equal(missing.version, 1);
  assert.equal(missing.pluginVersion, "");
  const invalid = await buildHealth({ ...base, pluginVersion: /** @type {any} */ (123) });
  assert.equal(invalid.pluginVersion, "");
  const trimmed = await buildHealth({ ...base, pluginVersion: "  0.8.8  " });
  assert.equal(trimmed.pluginVersion, "0.8.8");
});

test("readPluginVersion: 读取器可注入，坏数据回退为空串", () => {
  assert.equal(
    readPluginVersion(() => '{"version":"9.9.9"}'),
    "9.9.9",
  );
  assert.equal(
    readPluginVersion(() => '{"name":"x"}'),
    "",
  );
  assert.equal(
    readPluginVersion(() => "not json"),
    "",
  );
  assert.equal(
    readPluginVersion(() => {
      throw new Error("missing");
    }),
    "",
  );
});

test("buildHealth: 存储初始化失败时整体不健康，且不再读取存储/孤儿", async () => {
  let usageCalls = 0;
  let auditCalls = 0;
  let orphanCalls = 0;
  const message = "refusing symlinked private storage directory: /tmp/x";
  const health = await buildHealth({
    dataRoot: "/tmp/d",
    trackingEnabled: true,
    store: {
      usage: async () => {
        usageCalls += 1;
        return { bytes: 0, entries: 0, sessions: 0, blobs: 0 };
      },
      readAudit: async () => {
        auditCalls += 1;
        return [];
      },
    },
    findOrphans: async () => {
      orphanCalls += 1;
      return noOrphans();
    },
    config: {},
    readOnlyToolInstalled: true,
    initError: message,
    pluginVersion: "0.8.8",
  });
  assert.equal(health.ok, false);
  assert.equal(health.version, 1);
  assert.equal(health.pluginVersion, "0.8.8");
  assert.equal(health.usageAvailable, false);
  const init = health.checks.find((check) => check.nameKey === "health.storageInit");
  assert.equal(init?.ok, false);
  assert.equal(init?.detailKey, "health.storageInitFailed");
  assert.deepEqual(init?.detailParams, { message });
  for (const key of ["health.storage", "health.audit", "health.orphans"]) {
    const check = health.checks.find((candidate) => candidate.nameKey === key);
    assert.equal(check?.ok, false, key);
    assert.equal(check?.detailKey, "health.storageInitFailed", key);
  }
  assert.equal(usageCalls, 0);
  assert.equal(auditCalls, 0);
  assert.equal(orphanCalls, 0);
});

test("buildHealth: usage 读取失败时标记 usageAvailable=false", async () => {
  const health = await buildHealth({
    dataRoot: "/tmp/d",
    trackingEnabled: true,
    store: {
      usage: async () => {
        throw new Error("usage boom");
      },
      readAudit: async () => [],
    },
    findOrphans: noOrphans,
    config: {},
    readOnlyToolInstalled: true,
    pluginVersion: "0.8.8",
  });
  assert.equal(health.usageAvailable, false);
  assert.equal(health.ok, false);
  const storage = health.checks.find((check) => check.nameKey === "health.storage");
  assert.equal(storage?.ok, false);
  assert.match(storage?.detail ?? "", /usage boom/u);
});
