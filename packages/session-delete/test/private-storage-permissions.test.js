// @ts-check
// POSIX 权限回归（session-delete）：session-trash 私有元数据 0700/0600、旧数据迁移、
// data/ 原始会话文件原样保留、未知条目/硬链接不动、符号链接 fail-closed、真实模块读写/删除/
// 恢复回归、共享 dataRoot 与危险根拒绝、service 激活接线。Windows 跳过 POSIX 断言。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { AUDIT_MAX_BYTES, createAudit } from "../lib/audit.js";
import {
  beginOperation,
  finishOperation,
  listPending,
  listUnreadable,
  readOperation,
  updateOperation,
} from "../lib/journal.js";
import { encodeSegment, projectKey, trashRoot } from "../lib/paths.js";
import {
  DEFAULT_PREFERENCES,
  preferencesPath,
  readPreferences,
  writePreferences,
} from "../lib/preferences.js";
import {
  appendPrivateFile,
  assertPrivateDir,
  ensurePrivateDir,
  initializePrivateStorage,
  inspectPrivateFile,
  isFilesystemRootPath,
  isPrivateDirectory,
  lstatPrivate,
  readdirPrivate,
  readPrivateFile,
  removePrivateEntry,
  removePrivateFile,
  renamePrivateFile,
  SessionDeleteStorageError,
  writePrivateFile,
  writePrivateJsonAtomic,
} from "../lib/private-storage.js";
import { listReceipts, writeReceipt } from "../lib/receipts.js";
import {
  entryDataDir,
  entryDir,
  finalizeRestoreEntry,
  listEntries,
  moveIntoTrash,
  purgeEntry,
  readEntry,
  restoreEntry,
} from "../lib/trash.js";

/** @type {string[]} */
const tempDirs = [];

after(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
});

const SKIP_POSIX = process.platform === "win32" ? "POSIX permission bits only" : false;
const POSIX_TEST = { skip: SKIP_POSIX };
const FIXED_TIME = new Date("2025-01-02T03:04:05.000Z");
const PLUGIN = "@kangyishuai/dsh-session-delete";

async function makeBase() {
  const base = await mkdtemp(join(tmpdir(), "sd-private-"));
  tempDirs.push(base);
  return base;
}

/** 0755 公共 dataRoot 的临时夹具。 */
async function makeDataRoot() {
  const base = await makeBase();
  const dataRoot = join(base, "data");
  await mkdir(dataRoot);
  await chmod(dataRoot, 0o755);
  return { base, dataRoot };
}

/** @param {string} target @returns {Promise<number>} */
async function modeOf(target) {
  return (await stat(target)).mode & 0o777;
}

/** @param {string} target @returns {Promise<number>} */
async function lmodeOf(target) {
  return (await lstat(target)).mode & 0o777;
}

/** @param {string} target @param {string} content @param {number} [mode] @returns {Promise<void>} */
async function writeMode(target, content, mode = 0o644) {
  await writeFile(target, content, "utf8");
  await chmod(target, mode);
}

/** @param {string} target @returns {Promise<void>} */
async function fixMtime(target) {
  await utimes(target, FIXED_TIME, FIXED_TIME);
}

/**
 * 权限断言固定 umask 022，避免 umask 077 让漏传 mode 的 0600 用例假通过。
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

/** @param {unknown} error @param {string} [code] @returns {boolean} */
function isStorageError(error, code) {
  return error instanceof SessionDeleteStorageError && (code === undefined || error.code === code);
}

/**
 * @param {Promise<unknown>} promise
 * @param {string} [code]
 * @returns {Promise<void>}
 */
async function rejectsStorage(promise, code) {
  await assert.rejects(promise, (error) => isStorageError(error, code));
}

/**
 * 记录文件内容、mode 与 mtime；用于证明迁移只改权限、新模块不改 host 数据。
 * @param {string[]} paths
 * @returns {Promise<Map<string, { mode: number, mtimeMs: number, content: string }>>}
 */
async function snapshotFiles(paths) {
  const out = new Map();
  for (const path of paths) {
    const info = await stat(path);
    out.set(path, {
      mode: info.mode & 0o777,
      mtimeMs: info.mtimeMs,
      content: await readFile(path, "utf8"),
    });
  }
  return out;
}

/** @param {Map<string, { mode: number, mtimeMs: number, content: string }>} before */
async function assertSnapshotUnchanged(before) {
  for (const [path, expected] of before) {
    const info = await stat(path);
    assert.equal(info.mode & 0o777, expected.mode, `mode changed: ${path}`);
    assert.equal(info.mtimeMs, expected.mtimeMs, `mtime changed: ${path}`);
    assert.equal(await readFile(path, "utf8"), expected.content, `content changed: ${path}`);
  }
}

/** @param {Map<string, { mode: number, mtimeMs: number, content: string }>} before */
async function assertContentsAndMtimeUnchanged(before) {
  for (const [path, expected] of before) {
    const info = await stat(path);
    assert.equal(info.mtimeMs, expected.mtimeMs, `mtime changed: ${path}`);
    assert.equal(await readFile(path, "utf8"), expected.content, `content changed: ${path}`);
  }
}

/**
 * @param {string} entryId
 * @param {string} sessionId
 * @param {string} originPath
 * @returns {Record<string, unknown>}
 */
function validMeta(entryId, sessionId, originPath) {
  return {
    schema: 1,
    entryId,
    sessionId,
    title: "title",
    cwd: "/w",
    trashedAt: "2025-01-01T00:00:00.000Z",
    bytes: 1,
    live: false,
    children: [],
    workspaceIds: [],
    pinned: null,
    originPath,
    plugin: PLUGIN,
  };
}

/**
 * 带真实结构的旧布局夹具：公共根 0755、session-trash 根/目录 0755、元数据 0644、
 * 条目 data/ 0700 + 原始会话文件（0600 日志 / 0644 lock / 子目录）、未知条目与外部目标。
 */
async function makeRealisticTrash() {
  const { base, dataRoot } = await makeDataRoot();
  const outside = join(base, "outside");
  await mkdir(outside);
  await chmod(outside, 0o755);
  const outsideFile = join(outside, "target.txt");
  await writeMode(outsideFile, "outside content\n", 0o644);
  await fixMtime(outsideFile);

  const otherSessionDir = join(dataRoot, "sessions", projectKey("/w"), encodeSegment("other"));
  await mkdir(otherSessionDir, { recursive: true });
  const otherLog = join(otherSessionDir, "session.v4.jsonl.zstd");
  await writeMode(otherLog, "other session\n", 0o600);
  await fixMtime(otherLog);
  await fixMtime(otherSessionDir);
  const storages = join(dataRoot, "storages");
  await mkdir(storages, { recursive: true });
  await chmod(storages, 0o755);
  const workspaceFile = join(storages, "workspace.json");
  await writeMode(workspaceFile, "{}\n", 0o644);
  await fixMtime(workspaceFile);

  const root = trashRoot(dataRoot);
  await mkdir(root);
  await chmod(root, 0o755);
  const journal = join(root, "journal");
  await mkdir(journal);
  await chmod(journal, 0o755);
  const journalJson = join(journal, "pending.json");
  await writeMode(
    journalJson,
    JSON.stringify({
      id: "p1",
      state: "intent",
      action: "trash",
      startedAt: "2025-01-01T00:00:00.000Z",
    }),
    0o644,
  );
  const journalTemp = join(journal, "pending.json.tmp");
  await writeMode(journalTemp, "{}", 0o644);
  const journalUnknown = join(journal, "notes.txt");
  await writeMode(journalUnknown, "keep journal notes\n", 0o644);

  const receipts = join(root, "receipts");
  await mkdir(receipts);
  await chmod(receipts, 0o755);
  const receiptJson = join(receipts, "r1.json");
  await writeMode(receiptJson, JSON.stringify({ action: "trash", id: "r1" }), 0o644);
  const receiptTemp = join(receipts, "r1.json.tmp");
  await writeMode(receiptTemp, "{}", 0o644);
  const receiptUnknown = join(receipts, "notes.txt");
  await writeMode(receiptUnknown, "keep receipt notes\n", 0o644);
  const receiptLink = join(receipts, "unknown-link.txt");
  await symlink(outsideFile, receiptLink);

  const history = join(root, ".history");
  await mkdir(history);
  await chmod(history, 0o755);
  const historyJson = join(history, "old-entry.json");
  await writeMode(historyJson, JSON.stringify({ entryId: "old-entry" }), 0o644);

  const auditLog = join(root, "audit.log");
  await writeMode(
    auditLog,
    `${JSON.stringify({ ts: "2025-01-01T00:00:00.000Z", action: "plan", result: "ok" })}\n`,
    0o644,
  );
  const auditRolled = join(root, "audit.log.1");
  await writeMode(
    auditRolled,
    `${JSON.stringify({ ts: "2024-12-31T00:00:00.000Z", action: "trash", result: "ok" })}\n`,
    0o644,
  );
  const preferences = join(root, "preferences.json");
  await writeMode(preferences, JSON.stringify({ version: 1, cascadeChildren: true }), 0o644);
  const preferencesTemp = join(root, "preferences.json.tmp");
  await writeMode(preferencesTemp, "{}", 0o644);

  const entryId = "2025-01-01T00-00-00-000Z-abcd-session-abc";
  const entry = entryDir(dataRoot, entryId);
  await mkdir(entry);
  await chmod(entry, 0o755);
  const meta = join(entry, "meta.json");
  await writeMode(
    meta,
    JSON.stringify(
      validMeta(entryId, "session-abc", join(dataRoot, "sessions", "--w--", "session-abc")),
    ),
    0o644,
  );
  const dataDir = join(entry, "data");
  await mkdir(dataDir);
  await chmod(dataDir, 0o700);
  const dataLog = join(dataDir, "session.v4.jsonl.zstd");
  await writeMode(dataLog, "session raw data\n", 0o600);
  const dataLock = join(dataDir, "session.lock");
  await writeMode(dataLock, "lock bytes\n", 0o644);
  const dataNested = join(dataDir, "nested");
  await mkdir(dataNested);
  await chmod(dataNested, 0o750);
  const dataNestedFile = join(dataNested, "part.bin");
  await writeMode(dataNestedFile, "nested bytes\n", 0o640);
  for (const target of [dataLog, dataLock, dataNestedFile, dataNested, dataDir]) {
    await fixMtime(target);
  }

  const unknownDir = join(root, "someone-elses");
  await mkdir(unknownDir);
  await chmod(unknownDir, 0o755);
  const unknownDirFile = join(unknownDir, "file.txt");
  await writeMode(unknownDirFile, "unknown dir file\n", 0o644);
  const unknownFile = join(root, "notes.txt");
  await writeMode(unknownFile, "unknown top file\n", 0o644);
  const unknownLink = join(root, "unknown-link");
  await symlink(outside, unknownLink);

  const trackedFiles = [
    outsideFile,
    otherLog,
    workspaceFile,
    journalJson,
    journalTemp,
    journalUnknown,
    receiptJson,
    receiptTemp,
    receiptUnknown,
    historyJson,
    auditLog,
    auditRolled,
    preferences,
    preferencesTemp,
    meta,
    dataLog,
    dataLock,
    dataNestedFile,
    unknownDirFile,
    unknownFile,
  ];
  for (const target of trackedFiles) await fixMtime(target);

  return {
    base,
    dataRoot,
    root,
    outside,
    outsideFile,
    journal,
    receipts,
    history,
    entry,
    entryId,
    dataDir,
    unknownDir,
    unknownLink,
    trackedFiles,
    // 目录也要有可比较的 mtime（data/ 子树不允许迁移触碰）。
    trackedDirs: [
      dataRoot,
      root,
      journal,
      receipts,
      history,
      entry,
      dataDir,
      dataNested,
      unknownDir,
    ],
    paths: {
      journalJson,
      journalTemp,
      journalUnknown,
      receiptJson,
      receiptTemp,
      receiptUnknown,
      historyJson,
      auditLog,
      auditRolled,
      preferences,
      preferencesTemp,
      meta,
      dataLog,
      dataLock,
      dataNested,
      dataNestedFile,
      unknownDir,
      unknownDirFile,
      unknownFile,
      otherSessionDir,
      otherLog,
      storages,
      workspaceFile,
    },
  };
}

test(
  "迁移：session-trash 根/已知目录 0700、已知元数据 0600；data/ 与公共文件权限/内容/mtime 原样",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const fx = await makeRealisticTrash();
      const before = await snapshotFiles(fx.trackedFiles);
      const unchangedDirs = [
        fx.dataRoot,
        dirname(fx.dataRoot),
        fx.unknownDir,
        fx.paths.otherSessionDir,
        dirname(fx.paths.otherSessionDir),
        fx.paths.storages,
        fx.dataDir,
        fx.paths.dataNested,
      ];
      const beforeDirs = new Map();
      for (const dir of unchangedDirs) beforeDirs.set(dir, await modeOf(dir));
      const dataDirMtime = (await stat(fx.dataDir)).mtimeMs;
      const nestedDirMtime = (await stat(fx.paths.dataNested)).mtimeMs;

      /** @type {string[]} */
      const warnings = [];
      const logger = { warn: (/** @type {string} */ message) => warnings.push(message) };
      assert.equal(await initializePrivateStorage(fx.dataRoot, logger), true);
      assert.deepEqual(warnings, []);

      assert.equal(await modeOf(fx.root), 0o700);
      assert.equal(await modeOf(fx.journal), 0o700);
      assert.equal(await modeOf(fx.receipts), 0o700);
      assert.equal(await modeOf(fx.history), 0o700);
      for (const file of [
        fx.paths.journalJson,
        fx.paths.journalTemp,
        fx.paths.receiptJson,
        fx.paths.receiptTemp,
        fx.paths.historyJson,
        fx.paths.auditLog,
        fx.paths.auditRolled,
        fx.paths.preferences,
        fx.paths.preferencesTemp,
        fx.paths.meta,
      ]) {
        assert.equal(await modeOf(file), 0o600, `expected 0600: ${file}`);
      }
      assert.equal(await modeOf(fx.entry), 0o700);

      // 未知顶层/未知子项/未知 symlink/未知目录：权限与目标不动。
      assert.equal(await modeOf(fx.unknownDir), 0o755);
      assert.equal(await modeOf(fx.paths.unknownDirFile), 0o644);
      assert.equal(await modeOf(fx.paths.unknownFile), 0o644);
      assert.equal(await modeOf(fx.paths.journalUnknown), 0o644);
      assert.equal(await modeOf(fx.paths.receiptUnknown), 0o644);
      assert.ok((await lstat(fx.unknownLink)).isSymbolicLink());
      assert.ok((await lstat(fx.paths.receiptUnknown)).isFile());

      // data/ 子树与公共 dataRoot/sessions/storages：模式、mtime、内容一律原样。
      assert.equal(await modeOf(fx.dataDir), 0o700);
      assert.equal(await modeOf(fx.paths.dataLog), 0o600);
      assert.equal(await modeOf(fx.paths.dataLock), 0o644);
      assert.equal(await modeOf(fx.paths.dataNested), 0o750);
      assert.equal(await modeOf(fx.paths.dataNestedFile), 0o640);
      assert.equal((await stat(fx.dataDir)).mtimeMs, dataDirMtime);
      assert.equal((await stat(fx.paths.dataNested)).mtimeMs, nestedDirMtime);
      for (const dir of unchangedDirs) {
        assert.equal(await modeOf(dir), beforeDirs.get(dir), `dir mode changed: ${dir}`);
      }
      assert.equal(await modeOf(fx.dataRoot), 0o755);
      // 迁移只改已知元数据的 mode；所有文件（含 data/ 原始会话文件）的内容与 mtime 都不变。
      await assertContentsAndMtimeUnchanged(before);

      // 幂等：第二次初始化不再改变任何权限/内容/mtime，也不再告警。
      const hardened = await snapshotFiles(fx.trackedFiles);
      assert.equal(await initializePrivateStorage(fx.dataRoot, logger), true);
      assert.deepEqual(warnings, []);
      assert.equal(await modeOf(fx.root), 0o700);
      assert.equal(await modeOf(fx.paths.meta), 0o600);
      assert.equal(await modeOf(fx.paths.dataLog), 0o600);
      await assertSnapshotUnchanged(hardened);
    }),
);

test(
  "迁移：共享/符号链接 dataRoot 与缺失 dataRoot：公共根不被 chmod，只有 session-trash 0700",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const base = await makeBase();
      const shared = join(base, "shared");
      await mkdir(shared);
      await chmod(shared, 0o755);
      const sessions = join(shared, "sessions");
      await mkdir(sessions);
      await chmod(sessions, 0o755);
      const sessionFile = join(sessions, "host.session");
      await writeMode(sessionFile, "host session\n", 0o600);
      const storages = join(shared, "storages");
      await mkdir(storages);
      const storageFile = join(storages, "workspace.json");
      await writeMode(storageFile, "{}\n", 0o644);
      const linkRoot = join(base, "data-link");
      await symlink(shared, linkRoot);
      /** @type {string[]} */
      const warnings = [];
      const logger = { warn: (/** @type {string} */ message) => warnings.push(message) };
      assert.equal(await initializePrivateStorage(linkRoot, logger), true);
      assert.deepEqual(warnings, []);
      assert.equal(await modeOf(shared), 0o755);
      assert.equal(await modeOf(sessions), 0o755);
      assert.equal(await modeOf(storages), 0o755);
      assert.equal(await modeOf(sessionFile), 0o600);
      assert.equal(await modeOf(storageFile), 0o644);
      assert.equal(await readFile(sessionFile, "utf8"), "host session\n");
      assert.equal(await modeOf(join(shared, "session-trash")), 0o700);

      // dataRoot 缺失：公共父路径按默认权限创建（umask 022 → 0755），绝不套 0700。
      const missingRoot = join(base, "missing", "nested", "data");
      assert.equal(await initializePrivateStorage(missingRoot, logger), true);
      assert.equal(await modeOf(missingRoot), 0o755);
      assert.equal(await modeOf(dirname(missingRoot)), 0o755);
      assert.equal(await modeOf(join(missingRoot, "session-trash")), 0o700);
    }),
);

test(
  "迁移：硬链接/未知 symlink 不触碰；已知元数据 symlink/非普通 fail-closed 但不中断其它真实条目迁移",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const root = trashRoot(dataRoot);
      await mkdir(root);
      await chmod(root, 0o755);
      const outside = join(base, "outside");
      await mkdir(outside);
      await chmod(outside, 0o755);
      const outsideFile = join(outside, "outside.txt");
      await writeMode(outsideFile, "outside\n", 0o644);
      const outsideMeta = join(outside, "meta-target.json");
      await writeMode(
        outsideMeta,
        JSON.stringify(validMeta("other", "session-b", "/nowhere")),
        0o644,
      );
      const outsideHard = join(outside, "hard-target.json");
      await writeMode(
        outsideHard,
        JSON.stringify(validMeta("other", "session-c", "/nowhere")),
        0o644,
      );
      const outsidePref = join(outside, "pref-target.json");
      await writeMode(outsidePref, JSON.stringify({ version: 1, cascadeChildren: true }), 0o644);
      const outsideAudit = join(outside, "audit-target.log");
      await writeMode(outsideAudit, "outside audit\n", 0o644);
      const outsideReceipt = join(outside, "receipt-target.json");
      await writeMode(outsideReceipt, JSON.stringify({ keep: "receipt hardlink" }), 0o644);

      // 真实条目 A：应被迁移，证明其它路径失败不会中断它。
      const entryA = "2025-01-01T00-00-00-000Z-aaaa-session-a";
      const dirA = join(root, entryA);
      await mkdir(dirA);
      await chmod(dirA, 0o755);
      const metaA = join(dirA, "meta.json");
      await writeMode(metaA, JSON.stringify(validMeta(entryA, "session-a", "/nowhere")), 0o644);
      const dataA = join(dirA, "data");
      await mkdir(dataA);
      await chmod(dataA, 0o755);
      const dataFileA = join(dataA, "session.v4.jsonl.zstd");
      await writeMode(dataFileA, "raw A\n", 0o600);

      // 条目 B：meta 是 symlink ← 已知元数据不安全，不跟随、不改目标、不收紧条目本身。
      const entryB = "2025-01-01T00-00-00-000Z-bbbb-session-b";
      const dirB = join(root, entryB);
      await mkdir(dirB);
      await chmod(dirB, 0o755);
      const metaB = join(dirB, "meta.json");
      await symlink(outsideMeta, metaB);

      // 条目 C：meta 是硬链接但内容合法 ← 跳过 chmod（保护外部 inode），条目目录仍可收紧。
      const entryC = "2025-01-01T00-00-00-000Z-cccc-session-c";
      const dirC = join(root, entryC);
      await mkdir(dirC);
      const metaC = join(dirC, "meta.json");
      await link(outsideHard, metaC);
      await chmod(dirC, 0o555); // 旧目录只读（0555）也要能被收紧为 0700

      // 条目 D：meta 是目录 ← 非普通文件 fail-closed，不收紧条目。
      const entryD = "2025-01-01T00-00-00-000Z-dddd-session-d";
      const dirD = join(root, entryD);
      await mkdir(dirD);
      await chmod(dirD, 0o755);
      await mkdir(join(dirD, "meta.json"));

      // 未知目录（没有 meta.json）/ 未知 symlink / 未知硬链接。
      const unknownDir = join(root, "someone-elses");
      await mkdir(unknownDir);
      await chmod(unknownDir, 0o755);
      const unknownFile = join(unknownDir, "file.txt");
      await writeMode(unknownFile, "unknown\n", 0o644);
      const unknownLink = join(root, "unknown-link");
      await symlink(outside, unknownLink);

      // 根元数据：preferences 是 symlink、audit.log 是硬链接；receipts 目录里的硬链接/已知 symlink。
      await symlink(outsidePref, join(root, "preferences.json"));
      await link(outsideAudit, join(root, "audit.log"));
      const receipts = join(root, "receipts");
      await mkdir(receipts);
      await chmod(receipts, 0o755);
      const hardReceipt = join(receipts, "hard.json");
      await link(outsideReceipt, hardReceipt);
      await symlink(outsideFile, join(receipts, "unknown.txt"));

      /** @type {string[]} */
      const warnings = [];
      const logger = { warn: (/** @type {string} */ message) => warnings.push(message) };
      assert.equal(await initializePrivateStorage(dataRoot, logger), false);
      assert.ok(warnings.length >= 1, "fail-closed 路径必须 warn");
      assert.match(warnings.join("\n"), /unable to fully harden/u);

      assert.equal(await modeOf(root), 0o700);
      assert.equal(await modeOf(dirA), 0o700);
      assert.equal(await modeOf(metaA), 0o600);
      assert.equal(await modeOf(dataA), 0o755, "data/ 不迁移");
      assert.equal(await modeOf(dataFileA), 0o600);

      assert.equal(await modeOf(dirB), 0o755, "meta symlink 条目 fail-closed 不收紧");
      assert.ok((await lstat(metaB)).isSymbolicLink());
      assert.equal(await modeOf(outsideMeta), 0o644);
      assert.equal(await modeOf(dirC), 0o700);
      assert.equal(await modeOf(metaC), 0o644, "硬链接 meta 不 chmod");
      assert.equal(await modeOf(outsideHard), 0o644);
      assert.equal((await lstat(metaC)).nlink, 2);
      assert.equal(
        JSON.parse(await readFile(outsideHard, "utf8")).plugin,
        "@kangyishuai/dsh-session-delete",
      );
      assert.equal(await modeOf(dirD), 0o755);
      assert.equal(await lmodeOf(join(dirD, "meta.json")), 0o755);

      assert.equal(await modeOf(unknownDir), 0o755);
      assert.equal(await modeOf(unknownFile), 0o644);
      assert.ok((await lstat(unknownLink)).isSymbolicLink());
      assert.equal(await modeOf(outside), 0o755);
      assert.equal(await modeOf(outsideFile), 0o644);

      assert.equal(await modeOf(receipts), 0o700);
      assert.equal(await modeOf(hardReceipt), 0o644, "硬链接 receipt 不 chmod");
      assert.equal(await modeOf(outsideReceipt), 0o644);
      assert.equal((await lstat(hardReceipt)).nlink, 2);
      assert.equal(await modeOf(outsidePref), 0o644);
      assert.equal(await modeOf(outsideAudit), 0o644);
      assert.equal(await readFile(outsideAudit, "utf8"), "outside audit\n");
      assert.equal(
        await readFile(outsidePref, "utf8"),
        JSON.stringify({ version: 1, cascadeChildren: true }),
      );
    }),
);

test(
  "迁移：foreign/corrupt meta 条目不认领、不 chmod；与 listEntries 的 unknown 口径一致",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { dataRoot } = await makeDataRoot();
      const root = trashRoot(dataRoot);
      await mkdir(root);
      await chmod(root, 0o755);
      const realEntry = "2025-01-01T00-00-00-000Z-real-session-ok";
      const realDir = join(root, realEntry);
      await mkdir(realDir);
      await chmod(realDir, 0o755);
      const realMeta = join(realDir, "meta.json");
      await writeMode(
        realMeta,
        JSON.stringify(validMeta(realEntry, "session-ok", "/nowhere")),
        0o644,
      );
      const realData = join(realDir, "data");
      await mkdir(realData);
      await chmod(realData, 0o700);
      const realDataFile = join(realData, "session.v4.jsonl.zstd");
      await writeMode(realDataFile, "raw\n", 0o600);

      const foreignEntry = "2025-01-01T00-00-00-000Z-foreign-plugin";
      const foreignDir = join(root, foreignEntry);
      await mkdir(foreignDir);
      await chmod(foreignDir, 0o755);
      const foreignMeta = join(foreignDir, "meta.json");
      await writeMode(foreignMeta, JSON.stringify({ plugin: "other", sessionId: "s1" }), 0o644);
      const foreignData = join(foreignDir, "data");
      await mkdir(foreignData);
      await chmod(foreignData, 0o700);

      const corruptEntry = "2025-01-01T00-00-00-000Z-corrupt-json";
      const corruptDir = join(root, corruptEntry);
      await mkdir(corruptDir);
      await chmod(corruptDir, 0o755);
      const corruptMeta = join(corruptDir, "meta.json");
      await writeMode(corruptMeta, "{not json", 0o644);

      const shapeEntry = "2025-01-01T00-00-00-000Z-bad-shape";
      const shapeDir = join(root, shapeEntry);
      await mkdir(shapeDir);
      await chmod(shapeDir, 0o755);
      const shapeMeta = join(shapeDir, "meta.json");
      await writeMode(
        shapeMeta,
        JSON.stringify({ plugin: "@kangyishuai/dsh-session-delete", sessionId: 42 }),
        0o644,
      );

      /** @type {string[]} */
      const warnings = [];
      const logger = { warn: (/** @type {string} */ message) => warnings.push(message) };
      assert.equal(await initializePrivateStorage(dataRoot, logger), true);
      assert.deepEqual(warnings, []);
      assert.equal(await modeOf(root), 0o700);
      assert.equal(await modeOf(realDir), 0o700);
      assert.equal(await modeOf(realMeta), 0o600);
      assert.equal(await modeOf(realData), 0o700);
      assert.equal(await modeOf(realDataFile), 0o600);

      // foreign / corrupt / 形状不符：目录与 meta 都保持旧权限，不中断真实条目迁移。
      assert.equal(await modeOf(foreignDir), 0o755);
      assert.equal(await modeOf(foreignMeta), 0o644);
      assert.equal(await modeOf(foreignData), 0o700);
      assert.equal(await modeOf(corruptDir), 0o755);
      assert.equal(await modeOf(corruptMeta), 0o644);
      assert.equal(await modeOf(shapeDir), 0o755);
      assert.equal(await modeOf(shapeMeta), 0o644);

      const listed = await listEntries(dataRoot);
      assert.deepEqual(
        listed.entries.map((item) => item.entryId),
        [realEntry],
      );
      assert.deepEqual(listed.unknown.sort(), [corruptEntry, foreignEntry, shapeEntry].sort());
    }),
);

test("危险根纯函数：任意盘符/文件系统根都被识别，普通目录与临时根不误伤", () => {
  assert.equal(isFilesystemRootPath("C:\\", win32), true);
  assert.equal(isFilesystemRootPath("D:\\", win32), true);
  assert.equal(isFilesystemRootPath("z:/", win32), true);
  assert.equal(isFilesystemRootPath("D:\\session-trash-data", win32), false);
  assert.equal(isFilesystemRootPath("C:\\Users\\me\\.dsh", win32), false);
  assert.equal(isFilesystemRootPath("/"), true);
  assert.equal(isFilesystemRootPath("/tmp/dsh-session-trash-data"), false);
});

test(
  "危险根：HOME 位于符号链接路径时 home/父目录/指向它的 symlink 全部拒绝且不创建 session-trash",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const base = await makeBase();
      const realHome = join(base, "real-home");
      await mkdir(realHome);
      await chmod(realHome, 0o755);
      const linkHome = join(base, "link-home");
      await symlink(realHome, linkHome);
      const linkToHome = join(base, "data-to-home");
      await symlink(linkHome, linkToHome);
      const safeShared = join(base, "safe-shared");
      await mkdir(safeShared);
      await chmod(safeShared, 0o755);
      const safeLink = join(base, "safe-link");
      await symlink(safeShared, safeLink);
      const missingRoot = join(base, "missing", "nested", "data");
      const baseMode = await modeOf(base);
      const homeMode = await modeOf(realHome);
      const moduleUrl = pathToFileURL(
        join(import.meta.dirname, "..", "lib", "private-storage.js"),
      ).href;
      const script = [
        'import assert from "node:assert/strict";',
        'import { existsSync, statSync } from "node:fs";',
        'import { join } from "node:path";',
        `import { initializePrivateStorage } from ${JSON.stringify(moduleUrl)};`,
        "process.umask(0o022);",
        'const cfg = JSON.parse(process.env.SD_PRIVATE_CASES ?? "{}");',
        "const logger = { warn: () => undefined };",
        "const mode = (target) => statSync(target).mode & 0o777;",
        "assert.equal(await initializePrivateStorage(cfg.linkHome, logger), false);",
        "assert.equal(await initializePrivateStorage(cfg.realHome, logger), false);",
        "assert.equal(await initializePrivateStorage(cfg.base, logger), false);",
        "assert.equal(await initializePrivateStorage(cfg.linkToHome, logger), false);",
        'assert.equal(existsSync(join(cfg.realHome, "session-trash")), false);',
        'assert.equal(existsSync(join(cfg.base, "session-trash")), false);',
        "assert.equal(mode(cfg.realHome), cfg.homeMode);",
        "assert.equal(mode(cfg.base), cfg.baseMode);",
        "assert.equal(await initializePrivateStorage(cfg.safeShared, logger), true);",
        "assert.equal(mode(cfg.safeShared), 0o755);",
        'assert.equal(mode(join(cfg.safeShared, "session-trash")), 0o700);',
        "assert.equal(await initializePrivateStorage(cfg.safeLink, logger), true);",
        "assert.equal(mode(cfg.safeShared), 0o755);",
        "assert.equal(await initializePrivateStorage(cfg.missingRoot, logger), true);",
        'assert.equal(mode(join(cfg.missingRoot, "session-trash")), 0o700);',
        "assert.equal(mode(cfg.missingRoot), 0o755);",
      ].join("\n");
      const cases = JSON.stringify({
        base,
        realHome,
        linkHome,
        linkToHome,
        safeShared,
        safeLink,
        missingRoot,
        baseMode,
        homeMode,
      });
      // 分别用非规范（符号链接）与规范 HOME 运行同一子进程守卫，隔离真实 home。
      for (const home of [linkHome, realHome]) {
        const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
          env: { ...process.env, HOME: home, SD_PRIVATE_CASES: cases },
          encoding: "utf8",
        });
        assert.equal(child.status, 0, `HOME=${home}: ${child.stderr || child.stdout}`);
      }
      assert.equal(await modeOf(realHome), homeMode);
      assert.equal(await modeOf(base), baseMode);
      assert.equal(await modeOf(safeShared), 0o755);
      assert.equal(await modeOf(join(safeShared, "session-trash")), 0o700);
    }),
);

test(
  "迁移：session-trash 根/已知目录/已知根文件是符号链接时 fail-closed 且不中断其它已知路径",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      // 根是符号链接：整个初始化拒绝，外部目录（含看似已知元数据）原样不动。
      {
        const { base, dataRoot } = await makeDataRoot();
        const outside = join(base, "outside-trash");
        await mkdir(outside);
        await chmod(outside, 0o755);
        const outsideFile = join(outside, "preferences.json");
        await writeMode(outsideFile, "{}", 0o644);
        const outsideReceipts = join(outside, "receipts");
        await mkdir(outsideReceipts);
        await chmod(outsideReceipts, 0o755);
        const outsideReceipt = join(outsideReceipts, "r.json");
        await writeMode(outsideReceipt, "{}", 0o644);
        await symlink(outside, trashRoot(dataRoot));
        /** @type {string[]} */
        const warnings = [];
        assert.equal(
          await initializePrivateStorage(dataRoot, {
            warn: (/** @type {string} */ m) => warnings.push(m),
          }),
          false,
        );
        assert.equal(warnings.length, 1);
        assert.equal(await modeOf(outside), 0o755);
        assert.equal(await modeOf(outsideFile), 0o644);
        assert.equal(await modeOf(outsideReceipts), 0o755);
        assert.equal(await modeOf(outsideReceipt), 0o644);
      }

      // receipts/journal 是符号链接：不改目标，但其它根文件/条目照常迁移。
      {
        const { base, dataRoot } = await makeDataRoot();
        const root = trashRoot(dataRoot);
        await mkdir(root);
        await chmod(root, 0o755);
        const outsideReceipts = join(base, "outside-receipts");
        await mkdir(outsideReceipts);
        await chmod(outsideReceipts, 0o755);
        const replacedReceipt = join(outsideReceipts, "r.json");
        await writeMode(replacedReceipt, "{}", 0o644);
        await symlink(outsideReceipts, join(root, "receipts"));
        const outsideJournal = join(base, "outside-journal");
        await mkdir(outsideJournal);
        await chmod(outsideJournal, 0o755);
        await symlink(outsideJournal, join(root, "journal"));
        const preferences = join(root, "preferences.json");
        await writeMode(preferences, "{}", 0o644);
        const entryId = "2025-01-01T00-00-00-000Z-aaaa-session-a";
        const entry = join(root, entryId);
        await mkdir(entry);
        await chmod(entry, 0o755);
        const meta = join(entry, "meta.json");
        await writeMode(meta, JSON.stringify(validMeta(entryId, "session-a", "/nowhere")), 0o644);
        /** @type {string[]} */
        const warnings = [];
        assert.equal(
          await initializePrivateStorage(dataRoot, {
            warn: (/** @type {string} */ m) => warnings.push(m),
          }),
          false,
        );
        assert.ok(warnings.length >= 1);
        assert.equal(await modeOf(outsideReceipts), 0o755);
        assert.equal(await modeOf(replacedReceipt), 0o644);
        assert.equal(await modeOf(outsideJournal), 0o755);
        assert.equal(await modeOf(preferences), 0o600);
        assert.equal(await modeOf(entry), 0o700);
        assert.equal(await modeOf(meta), 0o600);
      }

      // 已知根文件 audit.log 是符号链接：不改目标，其它根文件照常迁移。
      {
        const { base, dataRoot } = await makeDataRoot();
        const root = trashRoot(dataRoot);
        await mkdir(root);
        await chmod(root, 0o755);
        const outsideAudit = join(base, "outside-audit.log");
        await writeMode(outsideAudit, "outside\n", 0o644);
        await symlink(outsideAudit, join(root, "audit.log"));
        const preferences = join(root, "preferences.json");
        await writeMode(preferences, "{}", 0o644);
        /** @type {string[]} */
        const warnings = [];
        assert.equal(
          await initializePrivateStorage(dataRoot, {
            warn: (/** @type {string} */ m) => warnings.push(m),
          }),
          false,
        );
        assert.equal(await modeOf(outsideAudit), 0o644);
        assert.equal(await readFile(outsideAudit, "utf8"), "outside\n");
        assert.equal(await modeOf(preferences), 0o600);
      }
    }),
);

test(
  "迁移：logger 同步/异步异常被吞掉、无未处理 rejection；危险 dataRoot 拒绝且不触碰",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      // 触发一次真实迁移失败（preferences 是符号链接），再用会抛错的 logger。
      {
        const { base, dataRoot } = await makeDataRoot();
        const root = trashRoot(dataRoot);
        await mkdir(root);
        const outsidePref = join(base, "outside-pref.json");
        await writeMode(outsidePref, "{}", 0o644);
        await symlink(outsidePref, join(root, "preferences.json"));
        const syncLogger = {
          warn() {
            throw new Error("sync logger failure");
          },
        };
        assert.equal(await initializePrivateStorage(dataRoot, syncLogger), false);
        const asyncLogger = {
          warn() {
            return Promise.reject(new Error("async logger failure"));
          },
        };
        assert.equal(await initializePrivateStorage(dataRoot, asyncLogger), false);
        // 给可能漏网的 rejected Promise 一个宏任务；Node 测试会因未处理 rejection 失败。
        await new Promise((resolve) => setTimeout(resolve, 5));
        assert.equal(await modeOf(outsidePref), 0o644);
      }

      // 危险根：/、home、home 的父目录、指向 / 或 home 的 dataRoot 符号链接。
      /** @type {string[]} */
      const warnings = [];
      const logger = { warn: (/** @type {string} */ message) => warnings.push(message) };
      const rootMode = await modeOf("/");
      const home = homedir();
      const homeMode = await modeOf(home);
      const homeParent = dirname(home);
      const homeParentMode = homeParent === "/" ? rootMode : await modeOf(homeParent);
      const rootTrashExisted = existsSync("/session-trash");
      const homeTrashExisted = existsSync(join(home, "session-trash"));
      assert.equal(await initializePrivateStorage("/", logger), false);
      assert.equal(await initializePrivateStorage(home, logger), false);
      if (homeParent !== "/") {
        assert.equal(await initializePrivateStorage(homeParent, logger), false);
      }
      assert.ok(warnings.length >= 2);
      assert.equal(await modeOf("/"), rootMode);
      assert.equal(await modeOf(home), homeMode);
      if (homeParent !== "/") assert.equal(await modeOf(homeParent), homeParentMode);
      if (!rootTrashExisted) assert.equal(existsSync("/session-trash"), false);
      if (!homeTrashExisted) assert.equal(existsSync(join(home, "session-trash")), false);

      const base = await makeBase();
      const linkToRoot = join(base, "link-root");
      const linkToHome = join(base, "link-home");
      await symlink("/", linkToRoot);
      await symlink(home, linkToHome);
      assert.equal(await initializePrivateStorage(linkToRoot, logger), false);
      assert.equal(await initializePrivateStorage(linkToHome, logger), false);
      assert.equal(await initializePrivateStorage("", logger), false);
      if (!rootTrashExisted) assert.equal(existsSync("/session-trash"), false);
      if (!homeTrashExisted) assert.equal(existsSync(join(home, "session-trash")), false);
      assert.equal(await modeOf("/"), rootMode);
      assert.equal(await modeOf(home), homeMode);
    }),
);

test(
  "守卫：目录/写入 0700/0600；越界、symlink、硬链接拒绝；读硬链接允许不改 inode；EEXIST 复核",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const root = trashRoot(dataRoot);
      const outsideDir = join(base, "outside-dir");
      await mkdir(outsideDir);
      await chmod(outsideDir, 0o755);
      const outsideFile = join(base, "outside-file.json");
      await writeMode(outsideFile, "outside\n", 0o644);
      const outsideHard = join(base, "outside-hard.json");
      await writeMode(outsideHard, "hard outside\n", 0o644);
      const outsideHardReceipt = join(base, "outside-hard-receipt.json");
      await writeMode(outsideHardReceipt, "receipt hard\n", 0o644);

      assert.equal(await assertPrivateDir(dataRoot, join(root, "journal")), false);
      assert.deepEqual(await readdirPrivate(dataRoot, join(root, "journal")), []);
      assert.equal(await readPrivateFile(dataRoot, join(root, "receipts", "missing.json")), null);
      assert.equal(
        await inspectPrivateFile(dataRoot, join(root, "receipts", "missing.json")),
        null,
      );

      await ensurePrivateDir(dataRoot, join(root, "journal", "sub"));
      assert.equal(await modeOf(dataRoot), 0o755);
      assert.equal(await modeOf(root), 0o700);
      assert.equal(await modeOf(join(root, "journal")), 0o700);
      assert.equal(await modeOf(join(root, "journal", "sub")), 0o700);
      assert.equal(await assertPrivateDir(dataRoot, join(root, "journal", "sub")), true);
      assert.equal(await assertPrivateDir(dataRoot, join(root, "nope")), false);
      assert.equal(await isPrivateDirectory(dataRoot, join(root, "journal")), true);

      // 写入/原子写/追加：父目录 0700、文件 0600。
      const receiptFile = join(root, "receipts", "r1.json");
      await writePrivateFile(dataRoot, receiptFile, "one");
      assert.equal(await modeOf(receiptFile), 0o600);
      assert.equal(await readPrivateFile(dataRoot, receiptFile), "one");
      await writePrivateJsonAtomic(dataRoot, join(root, "receipts", "r2.json"), { ok: true });
      assert.equal(await modeOf(join(root, "receipts", "r2.json")), 0o600);
      assert.deepEqual(
        JSON.parse(
          /** @type {string} */ (
            await readPrivateFile(dataRoot, join(root, "receipts", "r2.json"))
          ),
        ),
        { ok: true },
      );
      const appended = join(root, "receipts", "append.json");
      await writePrivateFile(dataRoot, appended, "a");
      await chmod(appended, 0o644);
      await appendPrivateFile(dataRoot, appended, "b");
      assert.equal(await modeOf(appended), 0o600);
      assert.equal(await readPrivateFile(dataRoot, appended), "ab");
      assert.equal(await modeOf(root), 0o700);
      assert.equal(await modeOf(dataRoot), 0o755);

      // 越界：dataRoot 自身、sessions/、storages/ 和其它目录都不能写入/读取。
      for (const target of [
        join(dataRoot, "sessions", "x.json"),
        join(dataRoot, "storages", "x.json"),
        join(base, "outside-dir", "x.json"),
      ]) {
        await rejectsStorage(
          writePrivateFile(dataRoot, target, "x"),
          "session-delete/storage-outside-root",
        );
        await rejectsStorage(
          writePrivateJsonAtomic(dataRoot, target, { x: 1 }),
          "session-delete/storage-outside-root",
        );
        await rejectsStorage(
          readPrivateFile(dataRoot, target),
          "session-delete/storage-outside-root",
        );
      }
      await rejectsStorage(
        writePrivateFile(dataRoot, root, "x"),
        "session-delete/storage-not-file",
      );
      await rejectsStorage(removePrivateEntry(dataRoot, root), "session-delete/storage-not-file");

      // 符号链接目标：读/写/追加/原子写/rename 全 fail-closed，不改链接目标。
      await symlink(outsideFile, join(root, "preferences.json"));
      const symlinkFileOps = [
        () => writePrivateFile(dataRoot, join(root, "preferences.json"), "x"),
        () => writePrivateJsonAtomic(dataRoot, join(root, "preferences.json"), { x: 1 }),
        () => appendPrivateFile(dataRoot, join(root, "preferences.json"), "x"),
        () => readPrivateFile(dataRoot, join(root, "preferences.json")),
        () => inspectPrivateFile(dataRoot, join(root, "preferences.json")),
        () => renamePrivateFile(dataRoot, join(root, "preferences.json"), join(root, "moved.json")),
      ];
      for (const operation of symlinkFileOps) {
        await rejectsStorage(operation(), "session-delete/storage-symlink");
      }
      assert.equal(await modeOf(outsideFile), 0o644);
      assert.equal(await readFile(outsideFile, "utf8"), "outside\n");
      assert.ok((await lstat(join(root, "preferences.json"))).isSymbolicLink());
      assert.equal(await isPrivateDirectory(dataRoot, join(root, "preferences.json")), false);
      assert.ok((await lstatPrivate(dataRoot, join(root, "preferences.json")))?.isSymbolicLink());

      // symlink 父目录：不进入外部目录。
      await symlink(outsideDir, join(root, "receipts", "linked"));
      await rejectsStorage(
        writePrivateFile(dataRoot, join(root, "receipts", "linked", "x.json"), "x"),
        "session-delete/storage-symlink",
      );
      await rejectsStorage(
        ensurePrivateDir(dataRoot, join(root, "receipts", "linked", "sub")),
        "session-delete/storage-symlink",
      );
      await rejectsStorage(
        readdirPrivate(dataRoot, join(root, "receipts", "linked")),
        "session-delete/storage-symlink",
      );
      assert.equal(await modeOf(outsideDir), 0o755);
      assert.equal(existsSync(join(outsideDir, "x.json")), false);

      // 硬链接：读允许且不改 inode；写/追加/原子写/rename 拒绝。
      await link(outsideHard, join(root, "receipts", "hard.json"));
      assert.equal((await lstat(join(root, "receipts", "hard.json"))).nlink, 2);
      assert.equal(
        await readPrivateFile(dataRoot, join(root, "receipts", "hard.json")),
        "hard outside\n",
      );
      assert.equal(await modeOf(outsideHard), 0o644);
      const inspectedHard = await inspectPrivateFile(dataRoot, join(root, "receipts", "hard.json"));
      assert.equal(inspectedHard?.nlink, 2);
      const hardlinkOps = [
        () => writePrivateFile(dataRoot, join(root, "receipts", "hard.json"), "x"),
        () => writePrivateJsonAtomic(dataRoot, join(root, "receipts", "hard.json"), { x: 1 }),
        () => appendPrivateFile(dataRoot, join(root, "receipts", "hard.json"), "x"),
        () =>
          renamePrivateFile(
            dataRoot,
            join(root, "receipts", "hard.json"),
            join(root, "receipts", "renamed.json"),
          ),
      ];
      for (const operation of hardlinkOps) {
        await rejectsStorage(operation(), "session-delete/storage-hardlink");
      }
      assert.equal(await modeOf(outsideHard), 0o644);
      assert.equal(await readFile(outsideHard, "utf8"), "hard outside\n");

      // rename 的目标硬链接也被拒绝，源保持不动。
      const source = join(root, "receipts", "source.json");
      await writePrivateFile(dataRoot, source, "source\n");
      await link(outsideHardReceipt, join(root, "receipts", "target-hard.json"));
      await rejectsStorage(
        renamePrivateFile(dataRoot, source, join(root, "receipts", "target-hard.json")),
        "session-delete/storage-hardlink",
      );
      assert.equal(await readFile(source, "utf8"), "source\n");
      assert.equal(await readFile(outsideHardReceipt, "utf8"), "receipt hard\n");
      assert.equal(await modeOf(outsideHardReceipt), 0o644);

      // rename 正常路径：目标收紧为 0600，内容不变；目标 symlink 拒绝。
      const source2 = join(root, "receipts", "source2.json");
      await writePrivateFile(dataRoot, source2, "source2\n");
      await renamePrivateFile(dataRoot, source2, join(root, "receipts", "renamed2.json"));
      assert.equal(existsSync(source2), false);
      assert.equal(await modeOf(join(root, "receipts", "renamed2.json")), 0o600);
      assert.equal(await readFile(join(root, "receipts", "renamed2.json"), "utf8"), "source2\n");
      const source3 = join(root, "receipts", "source3.json");
      await writePrivateFile(dataRoot, source3, "source3\n");
      await symlink(outsideFile, join(root, "receipts", "target-link.json"));
      await rejectsStorage(
        renamePrivateFile(dataRoot, source3, join(root, "receipts", "target-link.json")),
        "session-delete/storage-symlink",
      );
      assert.equal(await modeOf(outsideFile), 0o644);

      // 删除守卫：文件 symlink 拒绝；目录删除不跟随内部 symlink；目标 symlink 拒绝。
      await rejectsStorage(
        removePrivateFile(dataRoot, join(root, "preferences.json")),
        "session-delete/storage-symlink",
      );
      assert.ok((await lstat(join(root, "preferences.json"))).isSymbolicLink());
      assert.equal(await removePrivateFile(dataRoot, join(root, "receipts", "absent.json")), false);
      await link(outsideHard, join(root, "receipts", "remove-hard.json"));
      assert.equal(
        await removePrivateFile(dataRoot, join(root, "receipts", "remove-hard.json")),
        true,
      );
      assert.equal(existsSync(join(root, "receipts", "remove-hard.json")), false);
      assert.equal(await readFile(outsideHard, "utf8"), "hard outside\n");
      // 外部文件仍保留 origin 与 receipts/hard.json 两个硬链接，inode 未被改写。
      assert.equal(await lstat(outsideHard).then((info) => info.nlink), 2);

      const removable = join(root, "receipts", "removable");
      await mkdir(removable);
      await chmod(removable, 0o700);
      const nestedFile = join(removable, "file.json");
      await writeMode(nestedFile, "nested\n", 0o600);
      const innerDirLink = join(removable, "dir-link");
      await symlink(outsideDir, innerDirLink);
      const innerFileLink = join(removable, "file-link");
      await symlink(outsideFile, innerFileLink);
      assert.equal(await removePrivateEntry(dataRoot, removable), true);
      assert.equal(existsSync(removable), false);
      assert.equal(await modeOf(outsideDir), 0o755);
      assert.equal(await readFile(outsideFile, "utf8"), "outside\n");
      assert.equal(await removePrivateEntry(dataRoot, removable), false);
      await symlink(outsideDir, join(root, "link-entry"));
      await rejectsStorage(
        removePrivateEntry(dataRoot, join(root, "link-entry")),
        "session-delete/storage-symlink",
      );
      assert.equal(existsSync(outsideDir), true);
      assert.equal(await modeOf(outsideDir), 0o755);

      // 目录 EEXIST 复核：预检查漏看后 mkdir 报 EEXIST，必须重新 lstat 确认真实目录或拒绝 symlink。
      const raceTarget = join(root, "receipts", "race-dir");
      await mkdir(raceTarget);
      await chmod(raceTarget, 0o755);
      let skipped = false;
      const ioReal = {
        lstat: async (/** @type {string} */ target) => {
          if (target === raceTarget && !skipped) {
            skipped = true;
            return null;
          }
          return lstat(target);
        },
      };
      await ensurePrivateDir(dataRoot, raceTarget, ioReal);
      assert.equal(skipped, true);
      assert.equal(await modeOf(raceTarget), 0o700);

      const raceLink = join(root, "receipts", "race-link");
      await symlink(outsideDir, raceLink);
      let skippedLink = false;
      const ioLink = {
        lstat: async (/** @type {string} */ target) => {
          if (target === raceLink && !skippedLink) {
            skippedLink = true;
            return null;
          }
          return lstat(target);
        },
      };
      await rejectsStorage(
        ensurePrivateDir(dataRoot, raceLink, ioLink),
        "session-delete/storage-symlink",
      );
      assert.equal(skippedLink, true);
      assert.equal(await modeOf(outsideDir), 0o755);
    }),
);

test(
  "真实模块 trash：moveIntoTrash→readEntry/listEntries→restoreEntry→finalize；data/ 权限/mtime 保留",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const sessionsProject = join(dataRoot, "sessions", projectKey("/w"));
      const sessionId = "session-abc";
      const sessionDir = join(sessionsProject, encodeSegment(sessionId));
      await mkdir(sessionsProject, { recursive: true });
      await chmod(sessionsProject, 0o755);
      await mkdir(sessionDir);
      await chmod(sessionDir, 0o750);
      const log = join(sessionDir, "session.v4.jsonl.zstd");
      await writeMode(log, "raw session bytes\n", 0o600);
      const lock = join(sessionDir, "session.lock");
      await writeMode(lock, "lock\n", 0o644);
      const nested = join(sessionDir, "blobs");
      await mkdir(nested);
      await chmod(nested, 0o750);
      const nestedFile = join(nested, "part.bin");
      await writeMode(nestedFile, "nested\n", 0o640);
      for (const target of [log, lock, nested, nestedFile, sessionDir]) await fixMtime(target);
      const before = await snapshotFiles([log, lock, nestedFile]);
      const beforeLogMtime = (await stat(log)).mtimeMs;
      const storages = join(dataRoot, "storages");
      await mkdir(storages);
      const workspaceFile = join(storages, "workspace.json");
      await writeMode(workspaceFile, "{}\n", 0o644);
      const outside = join(base, "outside");
      await mkdir(outside);
      const outsideFile = join(outside, "outside.txt");
      await writeMode(outsideFile, "outside\n", 0o644);

      const moved = await moveIntoTrash({
        dataRoot,
        sessionId,
        sourceDir: sessionDir,
        meta: {
          title: "hello",
          cwd: "/w",
          bytes: 2048,
          live: false,
          children: [],
          workspaceIds: ["ws1"],
        },
      });
      assert.equal(existsSync(sessionDir), false);
      const root = trashRoot(dataRoot);
      const entry = entryDir(dataRoot, moved.entryId);
      const metaPath = join(entry, "meta.json");
      const dataDir = entryDataDir(dataRoot, moved.entryId);
      assert.equal(await modeOf(dataRoot), 0o755);
      assert.equal(await modeOf(root), 0o700);
      assert.equal(await modeOf(entry), 0o700);
      assert.equal(await modeOf(metaPath), 0o600);
      assert.equal(await modeOf(dataDir), 0o750, "移入后的 data/ 保留原会话目录模式");
      assert.equal(await modeOf(join(dataDir, "session.v4.jsonl.zstd")), 0o600);
      assert.equal(await modeOf(join(dataDir, "session.lock")), 0o644);
      assert.equal(await modeOf(join(dataDir, "blobs")), 0o750);
      assert.equal(await modeOf(join(dataDir, "blobs", "part.bin")), 0o640);
      assert.equal((await stat(join(dataDir, "session.v4.jsonl.zstd"))).mtimeMs, beforeLogMtime);
      assert.equal(
        await readFile(join(dataDir, "session.v4.jsonl.zstd"), "utf8"),
        "raw session bytes\n",
      );
      assert.equal(await modeOf(sessionsProject), 0o755);
      assert.equal(await modeOf(workspaceFile), 0o644);
      assert.equal(await modeOf(outsideFile), 0o644);

      const meta = await readEntry(dataRoot, moved.entryId);
      assert.equal(meta.sessionId, sessionId);
      assert.equal(meta.title, "hello");
      const listed = await listEntries(dataRoot);
      assert.equal(listed.entries.length, 1);
      assert.equal(listed.entries[0].entryId, moved.entryId);
      assert.deepEqual(listed.unknown, []);

      // 未知目录 / 外来 meta / 损坏 meta：保留并报告 unknown，不删除。
      const unknownDir = join(root, "someone-elses");
      await mkdir(unknownDir);
      await chmod(unknownDir, 0o755);
      const foreign = join(root, "foreign-entry");
      await mkdir(foreign);
      await writeMode(join(foreign, "meta.json"), JSON.stringify({ plugin: "other" }), 0o644);
      const corrupt = join(root, "corrupt-entry");
      await mkdir(corrupt);
      await writeMode(join(corrupt, "meta.json"), "{not json", 0o644);
      const listedUnknown = await listEntries(dataRoot);
      assert.deepEqual(listedUnknown.unknown.sort(), [
        "corrupt-entry",
        "foreign-entry",
        "someone-elses",
      ]);
      assert.equal(existsSync(unknownDir), true);

      const restored = await restoreEntry({ dataRoot, entryId: moved.entryId });
      assert.equal(restored.restoredTo, sessionDir);
      assert.equal(existsSync(entry), false);
      assert.equal(await modeOf(sessionDir), 0o750);
      assert.equal(await modeOf(log), 0o600);
      assert.equal(await modeOf(lock), 0o644);
      assert.equal(await modeOf(nested), 0o750);
      assert.equal(await modeOf(nestedFile), 0o640);
      assert.equal((await stat(log)).mtimeMs, beforeLogMtime);
      assert.equal(await readFile(log, "utf8"), "raw session bytes\n");
      await assertSnapshotUnchanged(before);
      assert.equal(await modeOf(dataRoot), 0o755);
      assert.equal(await modeOf(root), 0o700);
      // finalize 缺失条目是幂等 no-op。
      await finalizeRestoreEntry({ dataRoot, entryId: moved.entryId });
    }),
);

test(
  "真实模块 trash：条目/data/meta symlink 拒绝且不把 symlink 搬回 sessions；purge/finalize 不删外部",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const root = trashRoot(dataRoot);
      await ensurePrivateDir(dataRoot, root);
      const sessionId = "session-xyz";
      const destination = join(dataRoot, "sessions", projectKey("/w"), encodeSegment(sessionId));
      const outside = join(base, "outside");
      await mkdir(outside);
      const outsideFile = join(outside, "outside.txt");
      await writeMode(outsideFile, "outside\n", 0o644);
      const outsideData = join(base, "outside-data");
      await mkdir(outsideData);
      const outsideBlob = join(outsideData, "session.v4.jsonl.zstd");
      await writeMode(outsideBlob, "outside blob\n", 0o600);

      // 1) data/ 是 symlink：restore 拒绝，不把 symlink 目录搬到 sessions，不删外部数据。
      const entry1 = "2025-01-01T00-00-00-000Z-aaaa-session-xyz";
      const dir1 = join(root, entry1);
      await mkdir(dir1);
      await chmod(dir1, 0o700);
      await writeMode(
        join(dir1, "meta.json"),
        JSON.stringify(validMeta(entry1, sessionId, destination)),
        0o600,
      );
      await symlink(outsideData, join(dir1, "data"));
      await rejectsStorage(
        restoreEntry({ dataRoot, entryId: entry1 }),
        "session-delete/storage-symlink",
      );
      assert.equal(existsSync(destination), false);
      assert.equal(existsSync(join(dir1, "data")), true);
      assert.equal(await readFile(outsideBlob, "utf8"), "outside blob\n");
      assert.equal(await modeOf(outsideData), 0o755);

      // 2) 条目目录是 symlink：readEntry/restore/purge/finalize 都拒绝，不删/不改外部目录。
      const outsideEntry = join(base, "outside-entry");
      await mkdir(outsideEntry);
      await chmod(outsideEntry, 0o755);
      await writeMode(
        join(outsideEntry, "meta.json"),
        JSON.stringify(validMeta("linked-entry", sessionId, destination)),
        0o644,
      );
      await mkdir(join(outsideEntry, "data"));
      await writeMode(join(outsideEntry, "data", "x"), "x\n", 0o644);
      await symlink(outsideEntry, join(root, "linked-entry"));
      await rejectsStorage(readEntry(dataRoot, "linked-entry"), "session-delete/storage-symlink");
      await rejectsStorage(
        restoreEntry({ dataRoot, entryId: "linked-entry" }),
        "session-delete/storage-symlink",
      );
      await rejectsStorage(
        purgeEntry({ dataRoot, entryId: "linked-entry" }),
        "session-delete/storage-symlink",
      );
      await rejectsStorage(
        finalizeRestoreEntry({ dataRoot, entryId: "linked-entry" }),
        "session-delete/storage-symlink",
      );
      assert.equal(existsSync(outsideEntry), true);
      assert.equal(await modeOf(outsideEntry), 0o755);
      assert.ok((await lstat(join(outsideEntry, "meta.json"))).isFile());
      assert.equal(existsSync(destination), false);

      // 3) meta.json 是 symlink：restore/read 拒绝，不跟随、不创建 sessions 目标。
      const outsideMeta = join(base, "outside-meta.json");
      await writeMode(
        outsideMeta,
        JSON.stringify(validMeta("entry3", sessionId, destination)),
        0o644,
      );
      const entry3 = "2025-01-01T00-00-00-000Z-cccc-session-xyz";
      const dir3 = join(root, entry3);
      await mkdir(dir3);
      await symlink(outsideMeta, join(dir3, "meta.json"));
      await rejectsStorage(readEntry(dataRoot, entry3), "session-delete/storage-symlink");
      await rejectsStorage(
        restoreEntry({ dataRoot, entryId: entry3 }),
        "session-delete/storage-symlink",
      );
      assert.equal(existsSync(destination), false);
      assert.equal(await modeOf(outsideMeta), 0o644);

      // 4) purge 条目目录内部 symlink 只 unlink 链接本身，外部文件/目录保留。
      const entry4 = "2025-01-01T00-00-00-000Z-dddd-session-xyz";
      const dir4 = join(root, entry4);
      await mkdir(dir4);
      await chmod(dir4, 0o700);
      await writeMode(
        join(dir4, "meta.json"),
        JSON.stringify(validMeta(entry4, sessionId, destination)),
        0o600,
      );
      const data4 = join(dir4, "data");
      await mkdir(data4);
      await chmod(data4, 0o700);
      await writeMode(join(data4, "session.v4.jsonl.zstd"), "keep\n", 0o600);
      await symlink(outsideFile, join(data4, "external-file"));
      await symlink(outside, join(data4, "external-dir"));
      const purged = await purgeEntry({ dataRoot, entryId: entry4 });
      assert.equal(purged.bytes, 1);
      assert.equal(existsSync(dir4), false);
      assert.equal(existsSync(outsideFile), true);
      assert.equal(await readFile(outsideFile, "utf8"), "outside\n");
      assert.equal(await modeOf(outsideFile), 0o644);
      assert.equal(existsSync(outside), true);

      // 5) finalize 删除真实条目目录（内部 symlink 不跟随），缺失条目 no-op。
      const dir5 = join(root, "finalize-entry");
      await mkdir(dir5);
      await mkdir(join(dir5, "data"));
      await symlink(outside, join(dir5, "data", "link"));
      await finalizeRestoreEntry({ dataRoot, entryId: "finalize-entry" });
      assert.equal(existsSync(dir5), false);
      assert.equal(existsSync(outside), true);
      await finalizeRestoreEntry({ dataRoot, entryId: "missing-entry" });

      // 6) listEntries 不读 symlink meta 目标；meta 指向合法外部 meta 也只进 unknown。
      const listed = await listEntries(dataRoot);
      assert.ok(listed.unknown.includes(entry3));
      assert.equal(listed.unknown.includes("linked-entry"), false);
      assert.equal(
        listed.entries.some((item) => item.entryId === "linked-entry"),
        false,
      );
      assert.equal(
        listed.entries.some((item) => item.entryId === entry1),
        true,
      );

      // 7) moveIntoTrash：session-trash 根是 symlink 时拒绝，源会话不移动、外部目录不变。
      const { base: base2, dataRoot: dataRoot2 } = await makeDataRoot();
      const sessionsProject2 = join(dataRoot2, "sessions", projectKey("/w"));
      const sessionDir2 = join(sessionsProject2, "session-move");
      await mkdir(sessionDir2, { recursive: true });
      const sourceFile = join(sessionDir2, "session.v4.jsonl.zstd");
      await writeMode(sourceFile, "source\n", 0o600);
      const outsideTrash = join(base2, "outside-trash");
      await mkdir(outsideTrash);
      await chmod(outsideTrash, 0o755);
      await symlink(outsideTrash, trashRoot(dataRoot2));
      await rejectsStorage(
        moveIntoTrash({
          dataRoot: dataRoot2,
          sessionId: "session-move",
          sourceDir: sessionDir2,
          meta: { bytes: 1 },
        }),
        "session-delete/storage-symlink",
      );
      assert.equal(existsSync(sessionDir2), true);
      assert.equal(await readFile(sourceFile, "utf8"), "source\n");
      assert.equal(await modeOf(outsideTrash), 0o755);
      assert.equal(await readdir(outsideTrash).then((names) => names.length), 0);

      // 8) restore 的 sessions 目标若已是 symlink（含悬空），拒绝覆盖链接。
      const { base: base3, dataRoot: dataRoot3 } = await makeDataRoot();
      const entryId3 = "2025-01-01T00-00-00-000Z-eeee-session-xyz";
      const dir3b = join(trashRoot(dataRoot3), entryId3);
      await ensurePrivateDir(dataRoot3, dir3b);
      const dest3 = join(dataRoot3, "sessions", projectKey("/w"), encodeSegment("session-xyz"));
      await writeMode(
        join(dir3b, "meta.json"),
        JSON.stringify(validMeta(entryId3, "session-xyz", dest3)),
        0o600,
      );
      await mkdir(join(dir3b, "data"));
      await writeMode(join(dir3b, "data", "x"), "x\n", 0o600);
      await mkdir(dirname(dest3), { recursive: true });
      await symlink(join(base3, "dangling-target"), dest3);
      await assert.rejects(
        restoreEntry({ dataRoot: dataRoot3, entryId: entryId3 }),
        /already exists/u,
      );
      assert.equal(existsSync(join(dir3b, "data")), true);
    }),
);

test("真实模块 receipts：0600/0700、损坏跳过、symlink 不跟随、非法 id 拒绝", POSIX_TEST, async () =>
  withUmask022(async () => {
    const { base, dataRoot } = await makeDataRoot();
    const outside = join(base, "outside-receipts");
    await mkdir(outside);
    const outsideReceipt = join(outside, "target.json");
    await writeMode(outsideReceipt, JSON.stringify({ id: "outside", action: "outside" }), 0o644);

    const id = await writeReceipt(dataRoot, { action: "trash", sessionId: "s1", title: "t" });
    const root = trashRoot(dataRoot);
    const receipts = join(root, "receipts");
    assert.equal(await modeOf(dataRoot), 0o755);
    assert.equal(await modeOf(root), 0o700);
    assert.equal(await modeOf(receipts), 0o700);
    const file = join(receipts, `${id}.json`);
    assert.equal(await modeOf(file), 0o600);
    const raw = JSON.parse(await readFile(file, "utf8"));
    assert.equal(raw.schema, 1);
    assert.equal(raw.id, id);
    assert.equal(raw.action, "trash");

    // 损坏回执跳过；正常回执仍列出。
    await writeMode(join(receipts, "corrupt.json"), "{not json", 0o600);
    // 名为 *.json 的目录不是普通回执文件，列表跳过。
    await mkdir(join(receipts, "folder.json"));
    const listed = await listReceipts(dataRoot, 10);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, id);

    // 回执路径是 symlink：列表不读目标；同名写入拒绝，外部目标不变。
    await symlink(outsideReceipt, join(receipts, "linked.json"));
    const listed2 = await listReceipts(dataRoot, 10);
    assert.equal(listed2.length, 1);
    assert.equal(listed2[0].id, id);
    await rejectsStorage(
      writeReceipt(dataRoot, { id: "linked", action: "trash" }),
      "session-delete/storage-symlink",
    );
    assert.equal(await modeOf(outsideReceipt), 0o644);
    assert.equal(
      await readFile(outsideReceipt, "utf8"),
      JSON.stringify({ id: "outside", action: "outside" }),
    );

    // receipts 目录是 symlink：列表 [] 且不读外部；写入拒绝，不把文件写进外部目录。
    const { base: base2, dataRoot: dataRoot2 } = await makeDataRoot();
    const outsideReceipts = join(base2, "outside-receipts-dir");
    await mkdir(outsideReceipts);
    await writeMode(join(outsideReceipts, "outside.json"), "{}", 0o644);
    await ensurePrivateDir(dataRoot2, trashRoot(dataRoot2));
    await symlink(outsideReceipts, join(trashRoot(dataRoot2), "receipts"));
    assert.deepEqual(await listReceipts(dataRoot2, 10), []);
    await rejectsStorage(
      writeReceipt(dataRoot2, { id: "new", action: "trash" }),
      "session-delete/storage-symlink",
    );
    assert.equal(existsSync(join(outsideReceipts, "new.json")), false);
    assert.equal(await modeOf(outsideReceipts), 0o755);

    // 非法 id 不能逃出 receipts/。
    await assert.rejects(
      writeReceipt(dataRoot, { id: "../escaped", action: "trash" }),
      /invalid receipt id/u,
    );
    assert.equal(existsSync(join(root, "escaped.json")), false);
  }),
);

test(
  "真实模块 preferences：读写 0700/0600、坏文件/坏字段/symlink 回落默认并 warn、写入拒绝 symlink/硬链接",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const file = preferencesPath(dataRoot);
      /** @type {string[]} */
      const warnings = [];
      const logger = { warn: (/** @type {string} */ message) => warnings.push(message) };
      assert.deepEqual(await readPreferences(dataRoot, logger), { ...DEFAULT_PREFERENCES });
      assert.deepEqual(warnings, []);
      assert.equal(existsSync(file), false);

      assert.equal(
        (await writePreferences(dataRoot, { cascadeChildren: true }, logger)).cascadeChildren,
        true,
      );
      assert.equal(await modeOf(dataRoot), 0o755);
      assert.equal(await modeOf(trashRoot(dataRoot)), 0o700);
      assert.equal(await modeOf(file), 0o600);
      assert.deepEqual(await readPreferences(dataRoot, logger), {
        version: 1,
        cascadeChildren: true,
      });

      await writeFile(file, "{not json", "utf8");
      assert.deepEqual(await readPreferences(dataRoot, logger), { ...DEFAULT_PREFERENCES });
      assert.equal(warnings.length, 1);
      await writeFile(file, JSON.stringify({ version: 1, cascadeChildren: "yes" }), "utf8");
      assert.deepEqual(await readPreferences(dataRoot, logger), { ...DEFAULT_PREFERENCES });
      assert.equal(warnings.length, 2);
      await writeFile(file, JSON.stringify({ version: 99, cascadeChildren: true }), "utf8");
      assert.deepEqual(await readPreferences(dataRoot, logger), { ...DEFAULT_PREFERENCES });
      assert.equal(warnings.length, 3);

      // symlink 偏好：read 回落默认并 warn，绝不读目标；write 拒绝且外部目标不变。
      const outsidePref = join(base, "outside-preferences.json");
      await writeMode(outsidePref, JSON.stringify({ version: 1, cascadeChildren: true }), 0o644);
      await rm(file, { force: true });
      await symlink(outsidePref, file);
      const beforeWarn = warnings.length;
      assert.deepEqual(await readPreferences(dataRoot, logger), { ...DEFAULT_PREFERENCES });
      assert.equal(warnings.length, beforeWarn + 1);
      await rejectsStorage(
        writePreferences(dataRoot, { cascadeChildren: true }, logger),
        "session-delete/storage-symlink",
      );
      assert.equal(await modeOf(outsidePref), 0o644);
      assert.equal(
        await readFile(outsidePref, "utf8"),
        JSON.stringify({ version: 1, cascadeChildren: true }),
      );

      // 硬链接偏好：读允许（不改 inode），写拒绝且外部目标不变。
      await rm(file, { force: true });
      await link(outsidePref, file);
      assert.deepEqual(await readPreferences(dataRoot, logger), {
        version: 1,
        cascadeChildren: true,
      });
      assert.equal(await modeOf(outsidePref), 0o644);
      await rejectsStorage(
        writePreferences(dataRoot, { cascadeChildren: false }, logger),
        "session-delete/storage-hardlink",
      );
      assert.equal(await modeOf(outsidePref), 0o644);
      assert.equal(
        await readFile(outsidePref, "utf8"),
        JSON.stringify({ version: 1, cascadeChildren: true }),
      );
    }),
);

test(
  "真实模块 journal：begin/update/finish/read/list/listUnreadable 全部守卫；symlink 不读目标、按损坏报告",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const root = trashRoot(dataRoot);
      const journal = join(root, "journal");
      const record = await beginOperation({
        dataRoot,
        action: "trash",
        extra: { sessionId: "s1" },
      });
      assert.equal(await modeOf(dataRoot), 0o755);
      assert.equal(await modeOf(root), 0o700);
      assert.equal(await modeOf(journal), 0o700);
      const recordFile = join(journal, `${record.id}.json`);
      assert.equal(await modeOf(recordFile), 0o600);
      assert.equal((await readOperation(dataRoot, record.id))?.state, "intent");

      await updateOperation(dataRoot, record.id, { digest: "abc" });
      assert.equal(await modeOf(recordFile), 0o600);
      assert.equal((await readOperation(dataRoot, record.id))?.digest, "abc");

      await finishOperation({ dataRoot, id: record.id, state: "failed", detail: "boom" });
      const pending = await listPending(dataRoot);
      assert.equal(pending.length, 1);
      assert.equal(pending[0].state, "failed");
      assert.equal(pending[0].detail, "boom");
      assert.ok(await readOperation(dataRoot, record.id));

      const done = await beginOperation({ dataRoot, action: "restore" });
      await finishOperation({ dataRoot, id: done.id, state: "done" });
      assert.equal(await readOperation(dataRoot, done.id), null);

      // 损坏记录跳过；listUnreadable 报告 corrupt / temp。
      await writeMode(join(journal, "corrupt.json"), "{not json", 0o600);
      await writeMode(join(journal, "empty.json"), "42", 0o600);
      await writeMode(join(journal, "crashed.json.tmp"), "{}", 0o600);
      await writeMode(join(journal, "notes.txt"), "keep\n", 0o600);
      assert.equal((await listPending(dataRoot)).length, 1);
      const unreadable = await listUnreadable(dataRoot);
      const reasons = Object.fromEntries(unreadable.map((item) => [item.name, item.reason]));
      assert.equal(reasons["corrupt.json"], "corrupt");
      assert.equal(reasons["empty.json"], "corrupt");
      assert.equal(reasons["crashed.json.tmp"], "temp");
      assert.equal(reasons["notes.txt"], undefined);

      // 记录文件是 symlink：read → null；listPending 跳过；listUnreadable 按 corrupt 报告；
      // 绝不读取目标里的合法 pending 记录。finish done 不删链接目标。
      const outsideRecord = join(base, "outside-record.json");
      const outsideText = JSON.stringify({
        id: "outside",
        state: "intent",
        action: "trash",
        startedAt: "2025-01-01T00:00:00.000Z",
      });
      await writeMode(outsideRecord, outsideText, 0o644);
      const linkedName = "linked.json";
      await symlink(outsideRecord, join(journal, linkedName));
      assert.equal(await readOperation(dataRoot, "linked"), null);
      const pendingAfterLink = await listPending(dataRoot);
      assert.equal(
        pendingAfterLink.some((item) => item.id === "outside"),
        false,
      );
      const unreadableAfterLink = await listUnreadable(dataRoot);
      assert.equal(unreadableAfterLink.find((item) => item.name === linkedName)?.reason, "corrupt");
      await finishOperation({ dataRoot, id: "linked", state: "done" });
      assert.equal(existsSync(outsideRecord), true);
      assert.equal(await modeOf(outsideRecord), 0o644);
      assert.ok((await lstat(join(journal, linkedName))).isSymbolicLink());

      // journal 目录是 symlink：读写/列表都拒绝或按空返回，不触碰外部目录。
      const { base: base2, dataRoot: dataRoot2 } = await makeDataRoot();
      const outsideJournal = join(base2, "outside-journal");
      await mkdir(outsideJournal);
      const outsidePending = join(outsideJournal, "outside-pending.json");
      await writeMode(
        outsidePending,
        JSON.stringify({
          id: "outside-pending",
          state: "intent",
          action: "trash",
          startedAt: "2025-01-01T00:00:00.000Z",
        }),
        0o644,
      );
      await ensurePrivateDir(dataRoot2, trashRoot(dataRoot2));
      await symlink(outsideJournal, join(trashRoot(dataRoot2), "journal"));
      await assert.rejects(beginOperation({ dataRoot: dataRoot2, action: "trash" }), (error) =>
        isStorageError(error, "session-delete/storage-symlink"),
      );
      assert.deepEqual(await listPending(dataRoot2), []);
      assert.deepEqual(await listUnreadable(dataRoot2), []);
      assert.equal(await readOperation(dataRoot2, "outside-pending"), null);
      assert.equal(await modeOf(outsideJournal), 0o755);
      assert.equal(await modeOf(outsidePending), 0o644);
      assert.equal(await readdir(outsideJournal).then((names) => names.length), 1);
    }),
);

test(
  "真实模块 audit：append/read/滚动 0700/0600、串行、symlink/硬链接拒绝、read 不跟随",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { dataRoot } = await makeDataRoot();
      const root = trashRoot(dataRoot);
      const audit = createAudit(dataRoot);
      const result = await audit.append({ action: "trash", result: "ok", sessionId: "s1" });
      assert.equal(result.ok, true);
      const log = join(root, "audit.log");
      assert.equal(await modeOf(dataRoot), 0o755);
      assert.equal(await modeOf(root), 0o700);
      assert.equal(await modeOf(log), 0o600);
      assert.equal((await audit.read(10)).length, 1);

      // 并发追加不交错，仍是 0600。
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          audit.append({ action: "purge", result: "ok", sessionId: `s${i}` }),
        ),
      );
      const entries = await audit.read(20);
      assert.equal(entries.length, 11);
      assert.equal(await modeOf(log), 0o600);

      // 滚动：旧 audit.log（即使历史 mode 0644）滚到 .1 后收紧为 0600；新 audit.log 0600。
      await writeMode(
        log,
        `${
          JSON.stringify({ ts: "old", action: "plan", result: "ok" }) +
          "\n" +
          "x".repeat(AUDIT_MAX_BYTES - 80) +
          "\n" +
          JSON.stringify({ ts: "old2", action: "plan", result: "ok" }) +
          "\n"
        }`,
        0o644,
      );
      const rolledResult = await audit.append({
        action: "restore",
        result: "ok",
        sessionId: "fresh",
      });
      assert.equal(rolledResult.ok, true);
      const rolled = join(root, "audit.log.1");
      assert.equal(existsSync(rolled), true);
      assert.equal(await modeOf(rolled), 0o600);
      assert.equal(await modeOf(log), 0o600);
      const afterRoll = await audit.read(50);
      assert.equal(afterRoll.at(-1)?.sessionId, "fresh");
      assert.equal(afterRoll[0]?.ts, "old");

      // audit.log 是 symlink：append 返回 {ok:false} 不改目标；read 返回 [] 不跟随。
      const { base: base2, dataRoot: dataRoot2 } = await makeDataRoot();
      const outsideLog = join(base2, "outside-audit.log");
      await writeMode(outsideLog, `${JSON.stringify({ ts: "outside" })}\n`, 0o644);
      await ensurePrivateDir(dataRoot2, trashRoot(dataRoot2));
      await symlink(outsideLog, join(trashRoot(dataRoot2), "audit.log"));
      const audit2 = createAudit(dataRoot2);
      const appendLink = await audit2.append({ action: "trash", result: "ok", sessionId: "s2" });
      assert.equal(appendLink.ok, false);
      assert.ok(typeof appendLink.error === "string");
      assert.deepEqual(await audit2.read(10), []);
      assert.equal(await modeOf(outsideLog), 0o644);
      assert.equal(await readFile(outsideLog, "utf8"), `${JSON.stringify({ ts: "outside" })}\n`);

      // audit.log.1 是 symlink：read 不跟随目标返回 []；需要滚动时 append fail-closed 且不改目标。
      const { base: base3, dataRoot: dataRoot3 } = await makeDataRoot();
      const outsideRolled = join(base3, "outside-rolled.log");
      await writeMode(outsideRolled, `${JSON.stringify({ ts: "outside-rolled" })}\n`, 0o644);
      const log3 = join(trashRoot(dataRoot3), "audit.log");
      await ensurePrivateDir(dataRoot3, trashRoot(dataRoot3));
      await writeMode(log3, "x".repeat(AUDIT_MAX_BYTES + 10), 0o600);
      await symlink(outsideRolled, join(trashRoot(dataRoot3), "audit.log.1"));
      const audit3 = createAudit(dataRoot3);
      assert.deepEqual(await audit3.read(10), []);
      const rollLink = await audit3.append({ action: "trash", result: "ok", sessionId: "s3" });
      assert.equal(rollLink.ok, false);
      assert.equal(await modeOf(outsideRolled), 0o644);
      assert.equal(
        await readFile(outsideRolled, "utf8"),
        `${JSON.stringify({ ts: "outside-rolled" })}\n`,
      );
      assert.equal(await readFile(log3, "utf8"), "x".repeat(AUDIT_MAX_BYTES + 10));

      // audit.log 是硬链接：append 拒绝且不改外部 inode；大文件也不允许滚动重命名硬链接。
      const { base: base4, dataRoot: dataRoot4 } = await makeDataRoot();
      const outsideHard = join(base4, "outside-hard.log");
      await writeMode(outsideHard, "hard audit\n", 0o644);
      await ensurePrivateDir(dataRoot4, trashRoot(dataRoot4));
      const hardLog = join(trashRoot(dataRoot4), "audit.log");
      await link(outsideHard, hardLog);
      const audit4 = createAudit(dataRoot4);
      const hardResult = await audit4.append({ action: "trash", result: "ok", sessionId: "s4" });
      assert.equal(hardResult.ok, false);
      assert.equal(await modeOf(outsideHard), 0o644);
      assert.equal(await readFile(outsideHard, "utf8"), "hard audit\n");
      assert.equal(existsSync(join(trashRoot(dataRoot4), "audit.log.1")), false);
      assert.equal(await modeOf(hardLog), 0o644);
    }),
);

test("service 激活接线：构造期用 resolveDataRoot 调用 initializePrivateStorage 并保存可 await 的 ready", async () => {
  const serviceSource = await readFile(new URL("../lib/service.js", import.meta.url), "utf8");
  const code = serviceSource.replace(/\/\/[^\n]*/gu, "").replace(/\/\*[\s\S]*?\*\//gu, "");
  assert.match(
    code,
    /import \{ initializePrivateStorage \} from "\.\/private-storage\.js";/u,
    "service.js 必须接入私有存储初始化",
  );
  assert.match(
    code,
    /this\.privateStorageReady = initializePrivateStorage\(\s*resolveDataRoot\(this\.config\),\s*this\.ctx\?\.logger \?\? console,?\s*\)/u,
    "构造器必须用 resolveDataRoot(this.config) 触发初始化并保存 privateStorageReady",
  );
  assert.match(code, /\.catch\(\(\) => false\)/u, "ready Promise 不得产生未处理 rejection");
  const initAt = code.indexOf("this.privateStorageReady = initializePrivateStorage(");
  for (const after of ["this.installAgentTool();", "this.installStartupRecovery();"]) {
    assert.ok(code.indexOf(after) > initAt, `${after} 必须在初始化之后（不阻断注册/对账）`);
  }
  assert.equal(
    /from "node:fs\/promises"/u.test(code),
    false,
    "service.js 不应直接 import node:fs/promises",
  );

  /** @type {Array<[string, string[]]>} */
  const moduleChecks = [
    [
      "../lib/audit.js",
      ["appendPrivateFile", "inspectPrivateFile", "readPrivateFile", "renamePrivateFile"],
    ],
    [
      "../lib/journal.js",
      ["readPrivateFile", "readdirPrivate", "removePrivateFile", "writePrivateJsonAtomic"],
    ],
    ["../lib/preferences.js", ["readPrivateFile", "writePrivateJsonAtomic"]],
    ["../lib/receipts.js", ["readPrivateFile", "readdirPrivate", "writePrivateJsonAtomic"]],
    [
      "../lib/trash.js",
      [
        "assertPrivateDir",
        "ensurePrivateDir",
        "readPrivateFile",
        "readdirPrivate",
        "removePrivateEntry",
        "writePrivateJsonAtomic",
      ],
    ],
  ];
  for (const [file, symbols] of moduleChecks) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    for (const symbol of symbols) {
      assert.ok(source.includes(symbol), `${file} 必须使用 ${symbol}`);
    }
  }
});
