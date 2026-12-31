// @ts-check
// 启动维护与私有存储初始化的行为测试：init 先行、失败 fail-closed 并 warn、健康检查组合，
// 以及真实文件系统上「启动维护后既有目录收紧为 0700」/符号链接拒绝。
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createFileStore } from "../lib/files.js";
import { buildHealth } from "../lib/health.js";
import { initializePrivateStorage, runStartupMaintenance } from "../lib/startup.js";

const SKIP_POSIX = process.platform === "win32" ? "POSIX permission bits only" : false;

/**
 * 记录 warning 的最小 logger。
 * @param {string[]} warnings
 */
function loggerOf(warnings) {
  return {
    /** @param {string} message */
    warn(message) {
      warnings.push(message);
    },
  };
}

/** @returns {Promise<void>} */
function tick() {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

test("runStartupMaintenance: awaits store.init() before cleanup and blob GC", async () => {
  /** @type {string[]} */
  const calls = [];
  const store = {
    init: async () => {
      calls.push("init:start");
      await tick();
      calls.push("init:end");
    },
  };
  const result = await runStartupMaintenance({
    store,
    config: {},
    logger: loggerOf([]),
    cleanupOrphans: async () => {
      calls.push("cleanup");
    },
    collectBlobs: async () => {
      calls.push("gc");
    },
  });
  assert.deepEqual(calls, ["init:start", "init:end", "cleanup", "gc"]);
  assert.deepEqual(result, { initialized: true });
});

test("runStartupMaintenance: init rejection warns and skips cleanup/GC (fail-closed)", async () => {
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const warnings = [];
  const result = await runStartupMaintenance({
    store: {
      init: async () => {
        calls.push("init");
        throw new Error("refusing symlinked private storage directory");
      },
    },
    config: { cleanupOrphans: true, gcOnStartup: true },
    logger: loggerOf(warnings),
    cleanupOrphans: async () => {
      calls.push("cleanup");
    },
    collectBlobs: async () => {
      calls.push("gc");
    },
  });
  assert.deepEqual(calls, ["init"]);
  assert.deepEqual(result, { initialized: false });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /private storage initialization failed/u);
  assert.match(warnings[0], /refusing symlinked private storage directory/u);
  assert.match(warnings[0], /skipped startup cleanup and blob GC/u);
});

test("runStartupMaintenance: cleanupOrphans rejection is caught, warned and skips GC", async () => {
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const warnings = [];
  const result = await runStartupMaintenance({
    store: {
      init: async () => {
        calls.push("init");
      },
    },
    config: { cleanupOrphans: true, gcOnStartup: true },
    logger: loggerOf(warnings),
    cleanupOrphans: async () => {
      calls.push("cleanup");
      throw new Error("enumeration failed");
    },
    collectBlobs: async () => {
      calls.push("gc");
    },
  });
  assert.deepEqual(calls, ["init", "cleanup"]);
  assert.deepEqual(result, { initialized: false });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /startup maintenance failed/u);
  assert.match(warnings[0], /enumeration failed/u);
});

test("runStartupMaintenance: collectBlobs rejection is caught, warned and returns initialized:false", async () => {
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const warnings = [];
  const result = await runStartupMaintenance({
    store: {
      init: async () => {
        calls.push("init");
      },
    },
    config: {},
    logger: loggerOf(warnings),
    cleanupOrphans: async () => {
      calls.push("cleanup");
    },
    collectBlobs: async () => {
      calls.push("gc");
      throw new Error("gc boom");
    },
  });
  assert.deepEqual(calls, ["init", "cleanup", "gc"]);
  assert.deepEqual(result, { initialized: false });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /startup maintenance failed/u);
  assert.match(warnings[0], /gc boom/u);
});

test("runStartupMaintenance: a throwing/rejecting logger.warn never escapes", async () => {
  const initFailure = {
    store: {
      init: async () => {
        throw new Error("init boom");
      },
    },
    config: {},
    cleanupOrphans: async () => {},
    collectBlobs: async () => {},
  };
  await assert.doesNotReject(async () => {
    const result = await runStartupMaintenance({
      ...initFailure,
      logger: {
        warn() {
          throw new Error("warn sync boom");
        },
      },
    });
    assert.deepEqual(result, { initialized: false });
  });
  await assert.doesNotReject(async () => {
    const result = await runStartupMaintenance({
      ...initFailure,
      logger: {
        async warn() {
          throw new Error("warn async boom");
        },
      },
    });
    assert.deepEqual(result, { initialized: false });
  });
  // cleanup 失败 + logger.warn 异步拒绝：仍然不能把错误抛出。
  await assert.doesNotReject(async () => {
    const result = await runStartupMaintenance({
      store: {
        init: async () => {},
      },
      config: {},
      logger: {
        async warn() {
          throw new Error("warn async boom");
        },
      },
      cleanupOrphans: async () => {
        throw new Error("cleanup boom");
      },
      collectBlobs: async () => {},
    });
    assert.deepEqual(result, { initialized: false });
  });
});

test("runStartupMaintenance: config can skip cleanup and blob GC", async () => {
  /** @type {string[]} */
  const calls = [];
  const result = await runStartupMaintenance({
    store: {
      init: async () => {
        calls.push("init");
      },
    },
    config: { cleanupOrphans: false, gcOnStartup: false },
    logger: loggerOf([]),
    cleanupOrphans: async () => {
      calls.push("cleanup");
    },
    collectBlobs: async () => {
      calls.push("gc");
    },
  });
  assert.deepEqual(calls, ["init"]);
  assert.deepEqual(result, { initialized: true });
});

test("initializePrivateStorage + buildHealth: health flow retries init and reports failure", async () => {
  let initCalls = 0;
  let usageCalls = 0;
  let orphanCalls = 0;
  const store = {
    init: async () => {
      initCalls += 1;
      throw new Error("refusing symlinked private storage directory");
    },
    usage: async () => {
      usageCalls += 1;
      return { bytes: 0, entries: 0, sessions: 0, blobs: 0 };
    },
    readAudit: async () => [],
  };
  // 与 service.health 相同的组合：先 initializePrivateStorage，再把错误交给 buildHealth。
  const init = await initializePrivateStorage(store);
  assert.deepEqual(init, { ok: false, error: "refusing symlinked private storage directory" });
  const health = await buildHealth({
    dataRoot: "/tmp/srw-health-test",
    trackingEnabled: false,
    store,
    findOrphans: async () => {
      orphanCalls += 1;
      throw new Error("must not enumerate orphans");
    },
    config: { readOnlyTool: false },
    pluginVersion: "0.8.8",
    ...(init.ok ? {} : { initError: init.error }),
  });
  assert.equal(initCalls, 1);
  assert.equal(usageCalls, 0);
  assert.equal(orphanCalls, 0);
  assert.equal(health.ok, false);
  assert.equal(health.version, 1);
  assert.equal(health.pluginVersion, "0.8.8");
  const initCheck = health.checks.find((check) => check.nameKey === "health.storageInit");
  assert.equal(initCheck?.ok, false);
  assert.equal(initCheck?.detailKey, "health.storageInitFailed");
  for (const key of ["health.storage", "health.audit", "health.orphans"]) {
    assert.equal(health.checks.find((check) => check.nameKey === key)?.ok, false, key);
  }
});

test("runStartupMaintenance: existing private dirs are tightened to 0700 without any rewind", {
  skip: SKIP_POSIX,
}, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "srw-startup-perm-"));
  try {
    const home = path.join(root, "session-rewind");
    const dirs = [
      home,
      path.join(home, "blobs"),
      path.join(home, "sessions"),
      path.join(home, "trash"),
      path.join(home, "rescues"),
      path.join(home, "sessions", "s1"),
    ];
    for (const dir of dirs) await mkdir(dir, { recursive: true });
    for (const dir of dirs) await chmod(dir, 0o755);
    const store = createFileStore({ dataRoot: root });
    /** @type {string[]} */
    const warnings = [];
    const result = await runStartupMaintenance({
      store,
      config: { cleanupOrphans: false, gcOnStartup: false },
      logger: loggerOf(warnings),
      cleanupOrphans: async () => {
        throw new Error("cleanup should be disabled");
      },
      collectBlobs: async () => {
        throw new Error("gc should be disabled");
      },
    });
    assert.deepEqual(result, { initialized: true });
    for (const dir of dirs) {
      assert.equal(
        (await stat(dir)).mode & 0o777,
        0o700,
        `${path.relative(home, dir) || "."} should be 0700`,
      );
    }
    assert.deepEqual(warnings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runStartupMaintenance: symlinked data root fails closed and skips cleanup/GC", {
  skip: SKIP_POSIX,
}, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "srw-startup-link-"));
  try {
    const home = path.join(root, "session-rewind");
    const outside = path.join(root, "outside");
    await mkdir(outside);
    await chmod(outside, 0o755);
    await symlink(outside, home, "dir");
    const store = createFileStore({ dataRoot: root });
    /** @type {string[]} */
    const warnings = [];
    /** @type {string[]} */
    const calls = [];
    const result = await runStartupMaintenance({
      store,
      config: { cleanupOrphans: true, gcOnStartup: true },
      logger: loggerOf(warnings),
      cleanupOrphans: async () => {
        calls.push("cleanup");
      },
      collectBlobs: async () => {
        calls.push("gc");
      },
    });
    assert.deepEqual(result, { initialized: false });
    assert.deepEqual(calls, []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /refusing symlinked private storage directory/u);
    assert.equal((await stat(outside)).mode & 0o777, 0o755, "link target must stay untouched");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
