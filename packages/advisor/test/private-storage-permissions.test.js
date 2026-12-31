// @ts-check
// POSIX 权限回归（advisor）：私有目录 0700、文件/设置 0600、旧数据迁移、未知条目/硬链接不动、
// 符号链接 fail-closed、真实模块读写与滚动回归、service 激活接线。
import assert from "node:assert/strict";
import {
  chmod,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";

import { createBudgetPool } from "../lib/budget.js";
import { localDateKey } from "../lib/day.js";
import { createDecisionLog, readDecisions } from "../lib/decisions.js";
import { createLedger, LEDGER_MAX_BYTES } from "../lib/ledger.js";
import { pluginDataDir } from "../lib/paths.js";
import {
  AdvisorStorageError,
  appendPrivateJsonLine,
  assertPrivateDir,
  assertPrivateReadable,
  ensurePrivateDir,
  initializePrivateStorage,
  readPrivateFile,
  readPrivateJsonLines,
  readPrivateSettingsFile,
  writePrivateFileAtomic,
  writePrivateJsonAtomic,
  writePrivateSettingsJsonAtomic,
} from "../lib/private-storage.js";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  normalizeSettings,
  saveSettings,
  settingsPath,
} from "../lib/settings.js";

import { cleanupTempDirs, tempDir } from "./temp.js";

after(cleanupTempDirs);

const SKIP_POSIX = process.platform === "win32" ? "POSIX permission bits only" : false;
const POSIX_TEST = { skip: SKIP_POSIX };

/** @param {string} target */
async function modeOf(target) {
  return (await stat(target)).mode & 0o777;
}

/** @param {string} target */
async function isSymlink(target) {
  return (await lstat(target)).isSymbolicLink();
}

/**
 * 权限断言固定 umask 022；否则 umask 077 会让「漏传 mode」的 0600 用例假通过。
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

/**
 * 建一个 0755 的公共 dataRoot（放在 mkdtemp 的 base 下，base 里可放兄弟文件）。
 * @returns {Promise<{ base: string, dataRoot: string }>}
 */
async function makeDataRoot() {
  const base = await tempDir("advisor-private");
  const dataRoot = join(base, "data");
  await mkdir(dataRoot);
  await chmod(dataRoot, 0o755);
  return { base, dataRoot };
}

/** @param {unknown} error @param {string} code */
function isStorageError(error, code) {
  return error instanceof AdvisorStorageError && error.code === code;
}

/** @returns {import("../lib/ledger.js").LedgerEntry} */
function entry() {
  return {
    at: new Date().toISOString(),
    sessionId: "session-1",
    trigger: "manual",
    provider: "provider-1",
    model: "model-1",
    effort: "",
    verdict: "reviewed",
    inputTokens: 10,
    outputTokens: 2,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.01,
    ms: 100,
  };
}

/** @returns {Record<string, string>} */
function legacyFiles() {
  return {
    "usage.jsonl": `${JSON.stringify({
      at: "2026-01-01T00:00:00.000Z",
      day: "2026-01-01",
      sessionId: "s1",
      trigger: "manual",
      provider: "p",
      model: "m",
      effort: "",
      verdict: "reviewed",
      inputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: 0,
      costUsd: 0.01,
      ms: 10,
    })}\n`,
    "usage.jsonl.1": `${JSON.stringify({ old: "usage" })}\n`,
    "advice.jsonl": `${JSON.stringify({
      severity: "concern",
      model: "m",
      day: "2026-01-01",
      confidence: "high",
    })}\n`,
    "decisions.jsonl": `${JSON.stringify({ sessionId: "s1", turn: 1, outcome: null })}\n`,
    "decisions.jsonl.1": `${JSON.stringify({ sessionId: "old", turn: 0 })}\n`,
    "budget.json": `${JSON.stringify({ day: "2026-01-01", calls: 2, costUsd: 0.03 })}\n`,
    "usage.jsonl.tmp": "legacy usage tmp\n",
    "usage.jsonl.123-1-abcd.tmp": "legacy usage numbered tmp\n",
    "usage.jsonl.1.9-2-dead.tmp": "legacy rotated tmp\n",
    "decisions.jsonl.tmp-keep": "legacy decisions tmp-\n",
    "advice.jsonl.tmp": "legacy advice tmp\n",
    "budget.json.77-1-cafe.tmp": "legacy budget tmp\n",
    "advisor.settings.json": `${JSON.stringify(
      {
        schemaVersion: 1,
        mode: "advisory",
        provider: "deepseek",
        model: "deepseek-chat",
        maxTokens: 2048,
      },
      null,
      2,
    )}\n`,
    "advisor.settings.json.tmp": "legacy settings tmp\n",
    "advisor.settings.json.999-7-feed.tmp": "legacy settings numbered tmp\n",
    "advisor.settings.json.tmp-legacy": "legacy settings tmp-\n",
  };
}

test(
  "迁移：旧 0755/0644 私有数据收紧为 0700/0600 且内容逐字节不变；公共/未知/外部路径不动",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      try {
        const root = pluginDataDir(dataRoot);
        await mkdir(root);
        await chmod(root, 0o755);
        const before = new Map();
        for (const [name, content] of Object.entries(legacyFiles())) {
          const target = join(name.startsWith("advisor.settings.json") ? dataRoot : root, name);
          await writeFile(target, content, "utf8");
          await chmod(target, 0o644);
          before.set(
            `${name.startsWith("advisor.settings.json") ? "dataRoot" : "advisor"}/${name}`,
            {
              content,
              mode: 0o644,
            },
          );
        }

        // 外部兄弟路径：不属于插件，任何模式/内容都不许动。
        const siblingDir = join(base, "other");
        await mkdir(siblingDir);
        await chmod(siblingDir, 0o755);
        const siblingFile = join(base, "other.txt");
        await writeFile(siblingFile, "keep sibling\n", "utf8");
        await chmod(siblingFile, 0o644);
        // 兄弟目录里的外部文件目标（用于未知符号链接断言）。
        const outsideTarget = join(base, "outside-target.txt");
        await writeFile(outsideTarget, "outside target\n", "utf8");
        await chmod(outsideTarget, 0o644);

        // 未知顶层文件/目录/符号链接（含不是临时残留的 advisor.settings.json.bak）。
        await chmod(dataRoot, 0o755);
        for (const name of [
          "other-plugin.json",
          "other.settings.json",
          "advisor.settings.json.bak",
        ]) {
          await writeFile(join(dataRoot, name), `unknown ${name}\n`, "utf8");
          await chmod(join(dataRoot, name), 0o644);
        }
        const unknownTopDir = join(dataRoot, "other-plugin");
        await mkdir(unknownTopDir);
        await chmod(unknownTopDir, 0o755);
        await writeFile(join(unknownTopDir, "inside.jsonl"), "keep dir\n", "utf8");
        await chmod(join(unknownTopDir, "inside.jsonl"), 0o644);
        const unknownTopLink = join(dataRoot, "unknown-top-link");
        await symlink(outsideTarget, unknownTopLink, "file");

        // advisor/ 内的未知文件、未知子目录与未知符号链接：不迁移、不递归、不跟随。
        for (const name of [".DS_Store", "user-notes.txt", "custom.jsonl"]) {
          await writeFile(join(root, name), `unknown ${name}\n`, "utf8");
          await chmod(join(root, name), 0o644);
        }
        const unknownSubdir = join(root, "misc");
        await mkdir(unknownSubdir);
        await chmod(unknownSubdir, 0o755);
        await writeFile(join(unknownSubdir, "nested.jsonl"), "keep nested\n", "utf8");
        await chmod(join(unknownSubdir, "nested.jsonl"), 0o644);
        const unknownInnerLink = join(root, "mystery-link");
        await symlink(outsideTarget, unknownInnerLink, "file");

        assert.equal(await initializePrivateStorage(dataRoot), true);

        assert.equal(await modeOf(dataRoot), 0o755, "公共 dataRoot 绝不能被 chmod");
        assert.equal(await modeOf(root), 0o700, "advisor 私有根收紧为 0700");
        for (const [key, expected] of before) {
          const [where, ...rest] = key.split("/");
          const name = rest.join("/");
          const target = join(where === "dataRoot" ? dataRoot : root, name);
          assert.equal(await modeOf(target), 0o600, `${key} 应收紧为 0600`);
          assert.equal(
            await readFile(target, "utf8"),
            expected.content,
            `${key} 内容必须逐字节不变`,
          );
        }

        // 未知顶层、未知 advisor 内条目、外部兄弟路径保持原模式/内容。
        for (const name of [
          "other-plugin.json",
          "other.settings.json",
          "advisor.settings.json.bak",
        ]) {
          assert.equal(await modeOf(join(dataRoot, name)), 0o644, `${name} 不迁移`);
          assert.equal(await readFile(join(dataRoot, name), "utf8"), `unknown ${name}\n`);
        }
        assert.equal(await modeOf(unknownTopDir), 0o755);
        assert.equal(await modeOf(join(unknownTopDir, "inside.jsonl")), 0o644);
        assert.equal(await isSymlink(unknownTopLink), true, "未知顶层符号链接不触碰");
        assert.equal(await modeOf(outsideTarget), 0o644);
        assert.equal(await readFile(outsideTarget, "utf8"), "outside target\n");
        for (const name of [".DS_Store", "user-notes.txt", "custom.jsonl"]) {
          assert.equal(await modeOf(join(root, name)), 0o644, `${name} 不属于迁移范围`);
          assert.equal(await readFile(join(root, name), "utf8"), `unknown ${name}\n`);
        }
        assert.equal(await modeOf(unknownSubdir), 0o755, "未知目录不递归收紧");
        assert.equal(await modeOf(join(unknownSubdir, "nested.jsonl")), 0o644);
        assert.equal(await isSymlink(unknownInnerLink), true, "未知 advisor 内符号链接不触碰");
        assert.equal(await modeOf(siblingDir), 0o755);
        assert.equal(await modeOf(siblingFile), 0o644);
        assert.equal(await readFile(siblingFile, "utf8"), "keep sibling\n");

        // 已有功能回归：旧设置仍可读回；再次初始化幂等且不改内容。
        const loaded = await loadSettings({ home: dataRoot });
        assert.equal(loaded.mode, "advisory");
        assert.equal(loaded.maxTokens, 2048);
        assert.equal(await initializePrivateStorage(dataRoot), true);
        for (const [key, expected] of before) {
          const [where, ...rest] = key.split("/");
          const target = join(where === "dataRoot" ? dataRoot : root, rest.join("/"));
          assert.equal(await readFile(target, "utf8"), expected.content);
          assert.equal(await modeOf(target), 0o600);
        }
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    }),
);

test(
  "迁移：硬链接已知文件跳过（外部 inode 不动）；dataRoot 缺失时按默认权限创建、advisor 为 0700",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      try {
        const root = pluginDataDir(dataRoot);
        await mkdir(root);
        await chmod(root, 0o755);
        const externalUsage = join(base, "external-usage.jsonl");
        await writeFile(externalUsage, `{"external":"usage"}\n`, "utf8");
        await chmod(externalUsage, 0o644);
        await link(externalUsage, join(root, "usage.jsonl.1"));
        const externalSettings = join(base, "external-settings.json");
        await writeFile(externalSettings, `${JSON.stringify({ mode: "shadow" })}\n`, "utf8");
        await chmod(externalSettings, 0o644);
        await link(externalSettings, settingsPath(dataRoot));
        const externalTmp = join(base, "external-settings.tmp");
        await writeFile(externalTmp, "external tmp\n", "utf8");
        await chmod(externalTmp, 0o644);
        await link(externalTmp, join(dataRoot, "advisor.settings.json.tmp"));
        const advice = join(root, "advice.jsonl");
        await writeFile(advice, `{"severity":"nit"}\n`, "utf8");
        await chmod(advice, 0o644);

        assert.equal(await initializePrivateStorage(dataRoot), true);
        assert.equal(await modeOf(root), 0o700);
        assert.equal(await modeOf(advice), 0o600, "非硬链接的已知文件仍迁移");
        assert.equal(await modeOf(join(root, "usage.jsonl.1")), 0o644, "硬链接已知文件跳过");
        assert.equal(await modeOf(settingsPath(dataRoot)), 0o644, "硬链接设置文件跳过");
        assert.equal(await modeOf(join(dataRoot, "advisor.settings.json.tmp")), 0o644);
        assert.equal(await modeOf(externalUsage), 0o644, "外部 inode 模式不动");
        assert.equal(await modeOf(externalSettings), 0o644);
        assert.equal(await modeOf(externalTmp), 0o644);
        assert.equal(await readFile(externalUsage, "utf8"), `{"external":"usage"}\n`);
        assert.equal(
          await readFile(externalSettings, "utf8"),
          `${JSON.stringify({ mode: "shadow" })}\n`,
        );
        assert.equal(await readFile(externalTmp, "utf8"), "external tmp\n");
        assert.equal(await modeOf(dataRoot), 0o755, "dataRoot 不被 chmod");
      } finally {
        await rm(base, { recursive: true, force: true });
      }

      // dataRoot 不存在：公共父目录按默认权限创建，不套用 0700，也不 chmod 已存在的上级。
      const freshBase = await tempDir("advisor-private-missing");
      try {
        const missing = join(freshBase, "nested", "data");
        assert.equal(await initializePrivateStorage(missing), true);
        assert.equal(await modeOf(join(freshBase, "nested")), 0o755, "默认权限创建公共父目录");
        assert.equal(await modeOf(missing), 0o755, "新 dataRoot 按默认权限创建，不收紧");
        assert.equal(await modeOf(pluginDataDir(missing)), 0o700);
        assert.deepEqual(await readdir(pluginDataDir(missing)), []);
        assert.deepEqual(await readdir(missing), ["advisor"], "初始化不创建设置文件");
      } finally {
        await rm(freshBase, { recursive: true, force: true });
      }

      // dataRoot 自身是符号链接（常规配置）：不检查 root 以上路径、不 chmod dataRoot 目标，
      // advisor 私有根与读写仍落在链接目标目录内。
      const linkBase = await tempDir("advisor-private-link-root");
      try {
        const realDataRoot = join(linkBase, "real-data");
        await mkdir(realDataRoot);
        await chmod(realDataRoot, 0o755);
        const dataRoot = join(linkBase, "data");
        await symlink(realDataRoot, dataRoot, "dir");
        assert.equal(await initializePrivateStorage(dataRoot), true);
        assert.equal(await isSymlink(dataRoot), true);
        assert.equal(await modeOf(realDataRoot), 0o755, "dataRoot 目标目录绝不被 chmod");
        assert.equal(await modeOf(join(realDataRoot, "advisor")), 0o700);
        assert.equal(await modeOf(pluginDataDir(dataRoot)), 0o700);
        await saveSettings({ home: dataRoot, settings: normalizeSettings({ mode: "shadow" }) });
        assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);
        assert.equal((await loadSettings({ home: dataRoot })).mode, "shadow");
        const ledger = createLedger({ home: dataRoot });
        await ledger.record(entry());
        assert.equal(await modeOf(join(realDataRoot, "advisor", "usage.jsonl")), 0o600);
        assert.equal(await modeOf(realDataRoot), 0o755);
      } finally {
        await rm(linkBase, { recursive: true, force: true });
      }
    }),
);

test(
  "已知路径类型异常 fail-closed：advisor 根是普通文件、已知文件是目录；未知子目录不递归",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      try {
        const root = pluginDataDir(dataRoot);
        await writeFile(root, "not a directory\n", "utf8");
        await chmod(root, 0o644);
        /** @type {string[]} */
        const warnings = [];
        assert.equal(
          await initializePrivateStorage(dataRoot, {
            warn(/** @type {string} */ message) {
              warnings.push(String(message));
            },
          }),
          false,
        );
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /not a directory/u);
        assert.equal(await modeOf(root), 0o644, "非目录不被 chmod");
        assert.equal(await readFile(root, "utf8"), "not a directory\n");
        assert.equal(await modeOf(dataRoot), 0o755);
        await assert.rejects(
          writePrivateJsonAtomic(root, join(root, "usage.jsonl"), { x: 1 }),
          (error) => isStorageError(error, "advisor-storage-not-directory"),
        );
        assert.equal(await readFile(root, "utf8"), "not a directory\n");
      } finally {
        await rm(base, { recursive: true, force: true });
      }

      const second = await makeDataRoot();
      try {
        const root = pluginDataDir(second.dataRoot);
        await mkdir(root);
        await chmod(root, 0o755);
        const knownAsDir = join(root, "usage.jsonl");
        await mkdir(knownAsDir);
        await chmod(knownAsDir, 0o755);
        /** @type {string[]} */
        const warnings = [];
        assert.equal(
          await initializePrivateStorage(second.dataRoot, {
            warn(/** @type {string} */ message) {
              warnings.push(String(message));
            },
          }),
          false,
        );
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /not a regular file/u);
        assert.equal(await modeOf(knownAsDir), 0o755, "已知路径目录不像文件那样被收紧");
        assert.equal(await modeOf(root), 0o700);
      } finally {
        await rm(second.base, { recursive: true, force: true });
      }

      const third = await makeDataRoot();
      try {
        const root = pluginDataDir(third.dataRoot);
        await mkdir(root);
        await chmod(root, 0o755);
        const unknownDir = join(root, "unknown-dir");
        await mkdir(unknownDir);
        await chmod(unknownDir, 0o755);
        await writeFile(join(unknownDir, "file.jsonl"), "keep\n", "utf8");
        await chmod(join(unknownDir, "file.jsonl"), 0o644);
        const advice = join(root, "advice.jsonl");
        await writeFile(advice, `{"severity":"nit"}\n`, "utf8");
        await chmod(advice, 0o644);
        assert.equal(await initializePrivateStorage(third.dataRoot), true);
        assert.equal(await modeOf(advice), 0o600);
        assert.equal(await modeOf(unknownDir), 0o755);
        assert.equal(await modeOf(join(unknownDir, "file.jsonl")), 0o644);
      } finally {
        await rm(third.base, { recursive: true, force: true });
      }
    }),
);

test(
  "符号链接：advisor 目录是链接时初始化仅 warn 返回 false，不跟随不改目标；真实写入拒绝",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      try {
        const root = pluginDataDir(dataRoot);
        const outside = join(base, "outside");
        await mkdir(outside);
        await chmod(outside, 0o755);
        await symlink(outside, root, "dir");
        /** @type {string[]} */
        const warnings = [];
        const logger = /** @type {any} */ ({
          warn(/** @type {string} */ message) {
            warnings.push(String(message));
          },
        });
        assert.equal(await initializePrivateStorage(dataRoot, logger), false);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /refusing symlinked private storage directory/u);
        assert.equal(await modeOf(outside), 0o755);
        assert.deepEqual(await readdir(outside), []);

        const usage = join(root, "usage.jsonl");
        await assert.rejects(writePrivateFileAtomic(root, usage, "x\n"), (error) =>
          isStorageError(error, "advisor-storage-symlink"),
        );
        await assert.rejects(
          writePrivateJsonAtomic(root, join(root, "budget.json"), { x: 1 }),
          (error) => isStorageError(error, "advisor-storage-symlink"),
        );
        await assert.rejects(readPrivateFile(root, usage), (error) =>
          isStorageError(error, "advisor-storage-symlink"),
        );
        await assert.rejects(assertPrivateDir(root, root), (error) =>
          isStorageError(error, "advisor-storage-symlink"),
        );
        await assert.rejects(assertPrivateReadable(root, usage), (error) =>
          isStorageError(error, "advisor-storage-symlink"),
        );

        // 真实模块：落盘失败只 warn，不跟随链接、不往外部目录写任何东西。
        const ledger = createLedger({ home: dataRoot, logger });
        await ledger.record(entry());
        await ledger.recordAdvice({ severity: "nit", model: "m" });
        await ledger.ready();
        assert.equal((await ledger.adviceTotals()).total, 0);
        const pool = createBudgetPool({ home: dataRoot, logger });
        assert.deepEqual(await pool.read(), { day: localDateKey(), calls: 0, costUsd: 0 });
        assert.deepEqual(await pool.add({ calls: 1, costUsd: 0.02 }), {
          day: localDateKey(),
          calls: 1,
          costUsd: 0.02,
        });
        const log = createDecisionLog({ home: dataRoot, logger });
        await log.append({ sessionId: "s1", turn: 1 });
        await log.flush();
        assert.equal(await log.backfillOutcome("s1", 1, "accepted"), false);
        assert.ok(warnings.length > 1, "真实模块失败路径要告警");
        assert.equal(await modeOf(outside), 0o755);
        assert.deepEqual(await readdir(outside), [], "链接目标目录保持为空");

        // 设置文件不依赖初始化：目录链接只影响 advisor/，设置仍能正常写入（dataRoot 不 chmod）。
        const saved = await saveSettings({
          home: dataRoot,
          settings: normalizeSettings({ mode: "shadow" }),
        });
        assert.equal(saved.mode, "shadow");
        assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);
        assert.equal(await modeOf(dataRoot), 0o755);

        // 日志钩子同步抛错与异步拒绝都不能变成异常或未处理 rejection。
        let syncThrew = false;
        try {
          const syncFailed = await initializePrivateStorage(dataRoot, {
            warn() {
              throw new Error("logger down");
            },
          });
          syncThrew = syncFailed;
        } catch {
          syncThrew = false;
        }
        assert.equal(syncThrew, false);
        let unhandled = 0;
        const onUnhandled = () => {
          unhandled += 1;
        };
        process.on("unhandledRejection", onUnhandled);
        try {
          const asyncFailed = await initializePrivateStorage(dataRoot, {
            async warn() {
              throw new Error("async logger down");
            },
          });
          await new Promise((resolve) => setImmediate(resolve));
          assert.equal(asyncFailed, false);
          assert.equal(unhandled, 0);
        } finally {
          process.off("unhandledRejection", onUnhandled);
        }
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    }),
);

test(
  "符号链接：settings 文件是链接时初始化失败仅 warn；读取回落默认值、写入拒绝，目标不变",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      try {
        const target = join(base, "outside-settings.json");
        const original = `${JSON.stringify({ mode: "advisory", provider: "p", model: "m" })}\n`;
        await writeFile(target, original, "utf8");
        await chmod(target, 0o644);
        await symlink(target, settingsPath(dataRoot), "file");
        /** @type {string[]} */
        const warnings = [];
        const logger = /** @type {any} */ ({
          warn(/** @type {string} */ message) {
            warnings.push(String(message));
          },
        });
        assert.equal(await initializePrivateStorage(dataRoot, logger), false);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /refusing symlinked private storage file/u);
        assert.equal(await modeOf(target), 0o644);
        assert.equal(await readFile(target, "utf8"), original);

        warnings.length = 0;
        const loaded = await loadSettings({ home: dataRoot, logger });
        assert.deepEqual(loaded, normalizeSettings(DEFAULT_SETTINGS));
        assert.ok(warnings.length > 0, "设置读取失败要 warn 并回落默认值");
        await assert.rejects(
          saveSettings({ home: dataRoot, settings: normalizeSettings({ mode: "advisory" }) }),
          (error) => isStorageError(error, "advisor-storage-symlink"),
        );
        await assert.rejects(
          writePrivateSettingsJsonAtomic(dataRoot, { mode: "advisory" }),
          (error) => isStorageError(error, "advisor-storage-symlink"),
        );
        await assert.rejects(readPrivateSettingsFile(dataRoot), (error) =>
          isStorageError(error, "advisor-storage-symlink"),
        );
        assert.equal(await modeOf(target), 0o644);
        assert.equal(await readFile(target, "utf8"), original);
        assert.equal(await modeOf(dataRoot), 0o755);
        assert.equal(await isSymlink(settingsPath(dataRoot)), true);
        assert.deepEqual(await readdir(base).then((names) => names.sort()), [
          "data",
          "outside-settings.json",
        ]);
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    }),
);

test(
  "符号链接：usage/advice/decisions/budget 是链接时读写不跟随、写入拒绝，目标不变",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      try {
        const root = pluginDataDir(dataRoot);
        await mkdir(root);
        await chmod(root, 0o755);
        const outside = join(base, "outside");
        await mkdir(outside);
        await chmod(outside, 0o755);
        const contents = {
          "usage.jsonl": `${JSON.stringify({ old: "usage" })}\n`,
          "advice.jsonl": `${JSON.stringify({ old: "advice" })}\n`,
          "decisions.jsonl": `${JSON.stringify({ sessionId: "old", turn: 1 })}\n`,
          "budget.json": `${JSON.stringify({ day: "2000-01-01", calls: 9, costUsd: 9 })}\n`,
        };
        for (const [name, content] of Object.entries(contents)) {
          const target = join(outside, name);
          await writeFile(target, content, "utf8");
          await chmod(target, 0o644);
          await symlink(target, join(root, name), "file");
        }
        /** @type {string[]} */
        const warnings = [];
        const logger = /** @type {any} */ ({
          warn(/** @type {string} */ message) {
            warnings.push(String(message));
          },
        });
        assert.equal(await initializePrivateStorage(dataRoot, logger), false);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /refusing symlinked private storage file/u);

        // 读取向：缺失/失败按各自既有语义降级并 warn，绝不读链接目标。
        const ledger = createLedger({ home: dataRoot, logger });
        await ledger.ready();
        assert.equal(ledger.counters("old").sessionCalls, 0);
        assert.equal(ledger.totals().calls, 0);
        assert.equal((await ledger.adviceTotals()).total, 0);
        const pool = createBudgetPool({ home: dataRoot, logger });
        assert.deepEqual(await pool.read(), { day: localDateKey(), calls: 0, costUsd: 0 });
        const log = createDecisionLog({ home: dataRoot, logger });
        assert.equal(await log.backfillOutcome("old", 1, "accepted"), false);
        await assert.rejects(readDecisions(log.path, { root }), (error) =>
          isStorageError(error, "advisor-storage-symlink"),
        );
        // 不带 guard 的对外 readDecisions(path) 保留原有兼容语义（外部脚本直接读 path）。
        assert.equal((await readDecisions(log.path)).length, 1);

        // 写入向：真实模块失败只 warn，直接守卫抛稳定错误。
        await ledger.record(entry());
        await ledger.recordAdvice({ severity: "concern", model: "m" });
        assert.deepEqual(await pool.add({ calls: 1, costUsd: 0.02 }), {
          day: localDateKey(),
          calls: 1,
          costUsd: 0.02,
        });
        await log.append({ sessionId: "s1", turn: 1 });
        await log.flush();
        assert.equal(await log.backfillOutcome("s1", 1, "accepted"), false);
        for (const name of Object.keys(contents)) {
          await assert.rejects(writePrivateFileAtomic(root, join(root, name), "x\n"), (error) =>
            isStorageError(error, "advisor-storage-symlink"),
          );
          await assert.rejects(writePrivateJsonAtomic(root, join(root, name), { x: 1 }), (error) =>
            isStorageError(error, "advisor-storage-symlink"),
          );
          await assert.rejects(appendPrivateJsonLine(root, join(root, name), { x: 1 }), (error) =>
            isStorageError(error, "advisor-storage-symlink"),
          );
          await assert.rejects(readPrivateFile(root, join(root, name)), (error) =>
            isStorageError(error, "advisor-storage-symlink"),
          );
          await assert.rejects(readPrivateJsonLines(root, join(root, name)), (error) =>
            isStorageError(error, "advisor-storage-symlink"),
          );
          await assert.rejects(assertPrivateReadable(root, join(root, name)), (error) =>
            isStorageError(error, "advisor-storage-symlink"),
          );
        }
        assert.ok(warnings.length > 4);
        for (const [name, content] of Object.entries(contents)) {
          const target = join(outside, name);
          assert.equal(await readFile(target, "utf8"), content, `${name} 目标内容不变`);
          assert.equal(await modeOf(target), 0o644, `${name} 目标模式不变`);
          assert.equal(await isSymlink(join(root, name)), true);
        }
        assert.equal(await modeOf(outside), 0o755);
        assert.deepEqual((await readdir(outside)).sort(), Object.keys(contents).sort());
        assert.equal(await modeOf(dataRoot), 0o755);
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    }),
);

test(
  "读写守卫：缺失返回空；越界拒绝；ensurePrivateDir 逐段 0700 且不 chmod dataRoot；硬链接写入拒绝",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      try {
        const root = pluginDataDir(dataRoot);
        const usage = join(root, "usage.jsonl");
        assert.equal(await assertPrivateDir(root, root), false, "缺失目录返回 false");
        assert.equal(await assertPrivateReadable(root, usage), false);
        assert.equal(await readPrivateFile(root, usage), null);
        assert.deepEqual(await readPrivateJsonLines(root, usage), []);
        assert.equal(await readPrivateSettingsFile(dataRoot), null);
        assert.equal(await assertPrivateDir(root, join(root, "nested")), false);
        await assert.rejects(ensurePrivateDir(root, join(base, "escaped-dir")), (error) =>
          isStorageError(error, "advisor-storage-outside-root"),
        );
        await assert.rejects(assertPrivateDir(root, join(base, "escaped-dir")), (error) =>
          isStorageError(error, "advisor-storage-outside-root"),
        );
        assert.equal(await modeOf(dataRoot), 0o755);

        await ensurePrivateDir(root, join(root, "nested", "deeper"));
        assert.equal(await modeOf(root), 0o700);
        assert.equal(await modeOf(join(root, "nested")), 0o700);
        assert.equal(await modeOf(join(root, "nested", "deeper")), 0o700);
        assert.equal(await modeOf(dataRoot), 0o755, "dataRoot 绝不被 chmod");
        assert.equal(await assertPrivateDir(root, join(root, "nested")), true);

        // 私有子目录是指向 root 之外的符号链接：逐段 lstat 拒绝，不跟随、不 chmod 目标。
        const nestedOutside = join(base, "nested-outside");
        await mkdir(nestedOutside);
        await chmod(nestedOutside, 0o755);
        await symlink(nestedOutside, join(root, "nested", "link"), "dir");
        await assert.rejects(assertPrivateDir(root, join(root, "nested", "link")), (error) =>
          isStorageError(error, "advisor-storage-symlink"),
        );
        await assert.rejects(
          ensurePrivateDir(root, join(root, "nested", "link", "deeper")),
          (error) => isStorageError(error, "advisor-storage-symlink"),
        );
        await assert.rejects(
          writePrivateFileAtomic(root, join(root, "nested", "link", "x.jsonl"), "x\n"),
          (error) => isStorageError(error, "advisor-storage-symlink"),
        );
        await assert.rejects(
          readPrivateFile(root, join(root, "nested", "link", "x.jsonl")),
          (error) => isStorageError(error, "advisor-storage-symlink"),
        );
        assert.equal(await modeOf(nestedOutside), 0o755);
        assert.deepEqual(await readdir(nestedOutside), []);

        await assert.rejects(ensurePrivateDir(root, join(base, "escaped")), (error) =>
          isStorageError(error, "advisor-storage-outside-root"),
        );
        await assert.rejects(
          writePrivateFileAtomic(root, join(dataRoot, "escaped.jsonl"), "x\n"),
          (error) => isStorageError(error, "advisor-storage-outside-root"),
        );
        await assert.rejects(
          writePrivateJsonAtomic(root, join(base, "escaped.json"), { x: 1 }),
          (error) => isStorageError(error, "advisor-storage-outside-root"),
        );
        await assert.rejects(
          appendPrivateJsonLine(root, join(base, "escaped.jsonl"), { x: 1 }),
          (error) => isStorageError(error, "advisor-storage-outside-root"),
        );
        await assert.rejects(assertPrivateReadable(root, join(base, "other.txt")), (error) =>
          isStorageError(error, "advisor-storage-outside-root"),
        );
        await assert.rejects(readPrivateFile(root, join(base, "other.txt")), (error) =>
          isStorageError(error, "advisor-storage-outside-root"),
        );
        await assert.rejects(writePrivateJsonAtomic(root, root, { x: 1 }), (error) =>
          isStorageError(error, "advisor-storage-not-file"),
        );
        assert.deepEqual((await readdir(dataRoot)).sort(), ["advisor"], "越界写不得创建文件");
        assert.equal(await modeOf(dataRoot), 0o755);
      } finally {
        await rm(base, { recursive: true, force: true });
      }

      const second = await makeDataRoot();
      try {
        const root = pluginDataDir(second.dataRoot);
        await ensurePrivateDir(root, root);
        const external = join(second.base, "external-usage.jsonl");
        await writeFile(external, `${JSON.stringify({ external: "usage" })}\n`, "utf8");
        await chmod(external, 0o644);
        const usage = join(root, "usage.jsonl");
        await link(external, usage);
        const externalBudget = join(second.base, "external-budget.json");
        await writeFile(
          externalBudget,
          `${JSON.stringify({ day: "2026-01-01", calls: 5 })}\n`,
          "utf8",
        );
        await chmod(externalBudget, 0o644);
        await link(externalBudget, join(root, "budget.json"));

        await assert.rejects(writePrivateFileAtomic(root, usage, "replaced\n"), (error) =>
          isStorageError(error, "advisor-storage-hardlink"),
        );
        await assert.rejects(
          writePrivateJsonAtomic(root, join(root, "budget.json"), { day: "x", calls: 0 }),
          (error) => isStorageError(error, "advisor-storage-hardlink"),
        );
        await assert.rejects(appendPrivateJsonLine(root, usage, { appended: true }), (error) =>
          isStorageError(error, "advisor-storage-hardlink"),
        );
        assert.equal(
          await readFile(external, "utf8"),
          `${JSON.stringify({ external: "usage" })}\n`,
        );
        assert.equal(
          await readFile(externalBudget, "utf8"),
          `${JSON.stringify({ day: "2026-01-01", calls: 5 })}\n`,
        );
        assert.equal(await modeOf(external), 0o644);
        assert.equal(await modeOf(externalBudget), 0o644);
        assert.equal(await modeOf(usage), 0o644);
        // 读取硬链接不改 inode：读守卫允许，内容读回。
        assert.equal(await assertPrivateReadable(root, usage), true);
        assert.equal(
          (await readPrivateFile(root, usage))?.text,
          `${JSON.stringify({ external: "usage" })}\n`,
        );

        // 旧 0644 普通文件被写入时显式收紧为 0600，并保留追加语义。
        const advice = join(root, "advice.jsonl");
        await writeFile(advice, `${JSON.stringify({ old: true })}\n`, "utf8");
        await chmod(advice, 0o644);
        await appendPrivateJsonLine(root, advice, { new: true });
        assert.equal(await modeOf(advice), 0o600);
        assert.equal(
          await readFile(advice, "utf8"),
          `${JSON.stringify({ old: true })}\n${JSON.stringify({ new: true })}\n`,
        );
        await writePrivateJsonAtomic(root, join(root, "budget-new.json"), { ok: true });
        assert.equal(await modeOf(join(root, "budget-new.json")), 0o600);
        const oldFile = join(root, "old.json");
        await writeFile(oldFile, `${JSON.stringify({ old: true })}\n`, "utf8");
        await chmod(oldFile, 0o644);
        await writePrivateFileAtomic(root, oldFile, `${JSON.stringify({ replaced: true })}\n`);
        assert.equal(await modeOf(oldFile), 0o600, "覆盖写旧 0644 文件也收紧为 0600");
        assert.equal(await readFile(oldFile, "utf8"), `${JSON.stringify({ replaced: true })}\n`);
      } finally {
        await rm(second.base, { recursive: true, force: true });
      }
    }),
);

test(
  "真实模块写入（umask 022）：settings/ledger/budget/decisions 生成 0700 目录与 0600 文件，功能回归",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      try {
        const root = pluginDataDir(dataRoot);
        const saved = await saveSettings({
          home: dataRoot,
          settings: normalizeSettings({
            mode: "advisory",
            provider: "p",
            model: "m",
            maxTokens: 2048,
          }),
        });
        assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);
        assert.deepEqual(await loadSettings({ home: dataRoot }), saved);
        assert.equal(await modeOf(dataRoot), 0o755, "dataRoot 不 chmod");

        const ledger = createLedger({ home: dataRoot });
        await ledger.record(entry());
        await ledger.record(entry());
        await ledger.recordAdvice({
          at: "2026-11-28T10:00:00.000Z",
          day: "2026-11-28",
          severity: "concern",
          model: "m",
          confidence: "high",
        });
        assert.equal(await modeOf(root), 0o700);
        assert.equal(await modeOf(ledger.path), 0o600);
        assert.equal(await modeOf(ledger.advicePath), 0o600);
        assert.equal((await ledger.adviceTotals()).total, 1);
        assert.deepEqual((await ledger.adviceTotals()).byDay, { "2026-11-28": 1 });
        const reloaded = createLedger({ home: dataRoot });
        await reloaded.ready();
        assert.equal(reloaded.counters("session-1").sessionCalls, 2, "读守卫下账本恢复仍正常");
        assert.ok(Math.abs(reloaded.totals().costUsd - 0.02) < 1e-9);

        const pool = createBudgetPool({ home: dataRoot });
        await pool.add({ calls: 1, costUsd: 0.02 });
        await pool.add({ calls: 2, costUsd: 0.03 });
        assert.deepEqual(await pool.read(), { day: localDateKey(), calls: 3, costUsd: 0.05 });
        assert.equal(await modeOf(pool.path), 0o600);

        const log = createDecisionLog({ home: dataRoot });
        await log.append({ sessionId: "s1", turn: 1, outcome: null });
        await log.flush();
        assert.equal(await log.backfillOutcome("s1", 1, "accepted", "assistant-message"), true);
        assert.equal(await modeOf(log.path), 0o600);
        const rows = await readDecisions(log.path);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].outcome, "accepted");
        assert.equal(rows[0].outcomeWhy, "assistant-message");
        assert.equal((await readDecisions(log.path, { root })).length, 1);

        // 设置更新仍保持 0600 且 dataRoot 仍不被收紧。
        await saveSettings({ home: dataRoot, settings: normalizeSettings({ mode: "shadow" }) });
        assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);
        assert.equal(await modeOf(dataRoot), 0o755);
        assert.equal((await loadSettings({ home: dataRoot })).mode, "shadow");
        assert.equal(await modeOf(root), 0o700);
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    }),
);

test(
  "滚动：appendPrivateJsonLine 保留 rotate 语义（.1 为 0600）；旋转目标不安全/越界时继续追加旧文件",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      try {
        const root = pluginDataDir(dataRoot);
        const file = join(root, "tiny.jsonl");
        const rotateTo = `${file}.1`;
        await appendPrivateJsonLine(root, file, { n: 1 }, { rotateBytes: 30, rotateTo });
        await appendPrivateJsonLine(
          root,
          file,
          { payload: "0123456789012345678901234567890123456789" },
          { rotateBytes: 30, rotateTo },
        );
        const beforeRotate = await readFile(file, "utf8");
        assert.ok(Buffer.byteLength(beforeRotate) > 30);
        await appendPrivateJsonLine(root, file, { n: 3 }, { rotateBytes: 30, rotateTo });
        assert.equal(await modeOf(root), 0o700);
        assert.equal(await modeOf(file), 0o600);
        assert.equal(await modeOf(rotateTo), 0o600, "滚动目标 .1 也必须是 0600");
        assert.equal(await readFile(rotateTo, "utf8"), beforeRotate);
        assert.equal(await readFile(file, "utf8"), `${JSON.stringify({ n: 3 })}\n`);

        // 旋转目标是符号链接：滚动失败但继续往旧文件追加，链接与目标不变。
        const blocked = join(root, "blocked.jsonl");
        await writeFile(blocked, `${JSON.stringify({ seed: "xxxxxxxxxxxxxxxx" })}\n`, "utf8");
        await chmod(blocked, 0o644);
        const outsideTarget = join(base, "outside-rotate-target.txt");
        await writeFile(outsideTarget, "outside rotate target\n", "utf8");
        await chmod(outsideTarget, 0o644);
        const blockedRotate = `${blocked}.1`;
        await symlink(outsideTarget, blockedRotate, "file");
        await appendPrivateJsonLine(
          root,
          blocked,
          { appended: true },
          {
            rotateBytes: 5,
            rotateTo: blockedRotate,
          },
        );
        assert.equal(
          await readFile(blocked, "utf8"),
          `${JSON.stringify({ seed: "xxxxxxxxxxxxxxxx" })}\n${JSON.stringify({ appended: true })}\n`,
        );
        assert.equal(await modeOf(blocked), 0o600);
        assert.equal(await isSymlink(blockedRotate), true, "旋转目标符号链接被跳过而非被替换");
        assert.equal(await modeOf(outsideTarget), 0o644);
        assert.equal(await readFile(outsideTarget, "utf8"), "outside rotate target\n");

        // 旋转目标越界：同样放弃滚动、继续追加旧文件，root 之外不创建任何文件。
        const escapedFile = join(root, "escaped-rotate.jsonl");
        await writeFile(escapedFile, `${JSON.stringify({ seed: "yyyyyyyyyyyyyyyy" })}\n`, "utf8");
        await chmod(escapedFile, 0o644);
        const escapedTarget = join(base, "escaped-rotate.jsonl.1");
        await appendPrivateJsonLine(
          root,
          escapedFile,
          { appended: true },
          {
            rotateBytes: 5,
            rotateTo: escapedTarget,
          },
        );
        assert.equal(
          await readFile(escapedFile, "utf8"),
          `${JSON.stringify({ seed: "yyyyyyyyyyyyyyyy" })}\n${JSON.stringify({ appended: true })}\n`,
        );
        assert.equal(await modeOf(escapedFile), 0o600);
        await assert.rejects(stat(escapedTarget), /ENOENT/u);
        assert.equal(await modeOf(outsideTarget), 0o644);
        assert.equal(await modeOf(dataRoot), 0o755);
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    }),
);

test(
  "真实模块滚动：usage/decisions 超过 2 MiB 阈值滚到 0600 的 .1，新文件 0600",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      try {
        const root = pluginDataDir(dataRoot);
        await mkdir(root);
        await chmod(root, 0o755);
        const ledger = createLedger({ home: dataRoot });
        const log = createDecisionLog({ home: dataRoot });
        const big = `${"x".repeat(LEDGER_MAX_BYTES + 10)}\n`;
        await writeFile(ledger.path, big, "utf8");
        await writeFile(log.path, big, "utf8");
        await chmod(ledger.path, 0o644);
        await chmod(log.path, 0o644);
        assert.equal(await initializePrivateStorage(dataRoot), true);

        await ledger.record({ ...entry(), sessionId: "after-rotate" });
        await log.append({ sessionId: "after-rotate", turn: 1, outcome: null });
        await log.flush();

        assert.equal(await modeOf(ledger.path), 0o600);
        assert.equal(await modeOf(`${ledger.path}.1`), 0o600);
        assert.equal(await readFile(`${ledger.path}.1`, "utf8"), big);
        const freshUsage = (await readFile(ledger.path, "utf8"))
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line));
        assert.equal(freshUsage.length, 1);
        assert.equal(freshUsage[0].sessionId, "after-rotate");
        assert.equal(freshUsage[0].day, localDateKey());
        assert.equal(await modeOf(log.path), 0o600);
        assert.equal(await modeOf(`${log.path}.1`), 0o600);
        assert.equal(await readFile(`${log.path}.1`, "utf8"), big);
        assert.deepEqual(await readDecisions(log.path), [
          { sessionId: "after-rotate", turn: 1, outcome: null },
        ]);
        assert.equal(await modeOf(dataRoot), 0o755);
      } finally {
        await rm(base, { recursive: true, force: true });
      }
    }),
);

test(
  "并发首写：空 dataRoot 下 30 个不同文件并发追加/原子写全部成功，真实模块首写完整，0700/0600",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const secondBase = await tempDir("advisor-private-concurrent-missing");
      const thirdBase = await tempDir("advisor-private-concurrent-modules");
      try {
        const root = pluginDataDir(dataRoot);
        await Promise.all([
          ...Array.from({ length: 30 }, (_item, index) =>
            appendPrivateJsonLine(root, join(root, `concurrent-${index}.jsonl`), { index }),
          ),
          ...Array.from({ length: 15 }, (_item, index) =>
            writePrivateJsonAtomic(root, join(root, `concurrent-${index}.json`), {
              index,
              ok: true,
            }),
          ),
        ]);
        assert.equal(await modeOf(root), 0o700);
        assert.equal(await modeOf(dataRoot), 0o755);
        for (let index = 0; index < 30; index += 1) {
          const file = join(root, `concurrent-${index}.jsonl`);
          assert.equal(await modeOf(file), 0o600);
          const lines = (await readFile(file, "utf8")).split("\n").filter((line) => line !== "");
          assert.equal(lines.length, 1, `concurrent-${index}.jsonl 不能丢行`);
          assert.deepEqual(JSON.parse(lines[0]), { index });
        }
        for (let index = 0; index < 15; index += 1) {
          const file = join(root, `concurrent-${index}.json`);
          assert.equal(await modeOf(file), 0o600);
          assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { index, ok: true });
        }

        // 缺失 dataRoot（父目录也不存在）：并发首写自动以默认权限创建公共父目录与 0700 私有根。
        const missingDataRoot = join(secondBase, "nested", "data");
        const missingRoot = pluginDataDir(missingDataRoot);
        await Promise.all(
          Array.from({ length: 20 }, (_item, index) =>
            appendPrivateJsonLine(missingRoot, join(missingRoot, `m-${index}.jsonl`), { index }),
          ),
        );
        assert.equal(await modeOf(join(secondBase, "nested")), 0o755);
        assert.equal(await modeOf(missingDataRoot), 0o755);
        assert.equal(await modeOf(missingRoot), 0o700);
        for (let index = 0; index < 20; index += 1) {
          const file = join(missingRoot, `m-${index}.jsonl`);
          assert.equal(await modeOf(file), 0o600);
          assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { index });
        }

        // 真实模块并发首写：settings / ledger(usage) / recordAdvice / budget / decisions 共用新根。
        const moduleDataRoot = join(thirdBase, "data");
        await mkdir(moduleDataRoot);
        await chmod(moduleDataRoot, 0o755);
        const moduleRoot = pluginDataDir(moduleDataRoot);
        const ledger = createLedger({ home: moduleDataRoot });
        const pool = createBudgetPool({ home: moduleDataRoot });
        const log = createDecisionLog({ home: moduleDataRoot });
        await Promise.all([
          saveSettings({ home: moduleDataRoot, settings: normalizeSettings({ mode: "shadow" }) }),
          ledger.record({ ...entry(), sessionId: "s0" }),
          ledger.record({ ...entry(), sessionId: "s1" }),
          ledger.recordAdvice({
            severity: "nit",
            model: "m",
            day: "2026-12-31",
            confidence: "high",
          }),
          ledger.recordAdvice({
            severity: "concern",
            model: "m",
            day: "2026-12-31",
            confidence: "low",
          }),
          pool.add({ calls: 1, costUsd: 0.02 }),
          pool.add({ calls: 1, costUsd: 0.03 }),
          log.append({ sessionId: "s0", turn: 1, outcome: null }),
          log.append({ sessionId: "s1", turn: 2, outcome: null }),
        ]);
        await log.flush();
        assert.equal(await modeOf(moduleRoot), 0o700);
        assert.equal(await modeOf(moduleDataRoot), 0o755);
        assert.equal(await modeOf(ledger.path), 0o600);
        assert.equal(await modeOf(ledger.advicePath), 0o600);
        assert.equal(await modeOf(pool.path), 0o600);
        assert.equal(await modeOf(log.path), 0o600);
        assert.equal(await modeOf(settingsPath(moduleDataRoot)), 0o600);
        const usageLines = (await readFile(ledger.path, "utf8"))
          .split("\n")
          .filter((line) => line !== "");
        assert.equal(usageLines.length, 2);
        assert.deepEqual(
          new Set(usageLines.map((line) => JSON.parse(line).sessionId)),
          new Set(["s0", "s1"]),
        );
        const adviceLines = (await readFile(ledger.advicePath, "utf8"))
          .split("\n")
          .filter((line) => line !== "");
        assert.equal(adviceLines.length, 2);
        assert.deepEqual(await pool.read(), { day: localDateKey(), calls: 2, costUsd: 0.05 });
        const decisionLines = (await readFile(log.path, "utf8"))
          .split("\n")
          .filter((line) => line !== "");
        assert.equal(decisionLines.length, 2);
        assert.equal((await loadSettings({ home: moduleDataRoot })).mode, "shadow");
      } finally {
        await rm(base, { recursive: true, force: true });
        await rm(secondBase, { recursive: true, force: true });
        await rm(thirdBase, { recursive: true, force: true });
      }
    }),
);

test(
  "并发收敛：空 dataRoot 下多轮 initializePrivateStorage 与首次写入并发全部成功、无告警、模式/内容正确",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      for (let round = 0; round < 20; round += 1) {
        const baseDir = await tempDir(`advisor-private-race-init-${round}`);
        try {
          const dataRoot = join(baseDir, "data");
          await mkdir(dataRoot);
          await chmod(dataRoot, 0o755);
          const root = pluginDataDir(dataRoot);
          /** @type {string[]} */
          const warnings = [];
          const logger = {
            warn(/** @type {string} */ message) {
              warnings.push(String(message));
            },
          };
          const results = await Promise.all([
            initializePrivateStorage(dataRoot, logger),
            initializePrivateStorage(dataRoot, logger),
            ...Array.from({ length: 10 }, (_item, index) =>
              appendPrivateJsonLine(root, join(root, `race-${index}.jsonl`), { index }),
            ),
            ...Array.from({ length: 5 }, (_item, index) =>
              writePrivateJsonAtomic(root, join(root, `race-${index}.json`), { index }),
            ),
            saveSettings({ home: dataRoot, settings: normalizeSettings({ mode: "shadow" }) }),
          ]);
          assert.equal(results[0], true, `round ${round} init 必须收敛为 true`);
          assert.equal(results[1], true);
          assert.deepEqual(warnings, [], `round ${round} 初始化不应告警`);
          assert.equal(await modeOf(root), 0o700);
          assert.equal(await modeOf(dataRoot), 0o755);
          assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);
          for (let index = 0; index < 10; index += 1) {
            const file = join(root, `race-${index}.jsonl`);
            assert.equal(await modeOf(file), 0o600);
            assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { index });
          }
          for (let index = 0; index < 5; index += 1) {
            const file = join(root, `race-${index}.json`);
            assert.equal(await modeOf(file), 0o600);
            assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { index });
          }
          assert.equal((await loadSettings({ home: dataRoot })).mode, "shadow");
        } finally {
          await rm(baseDir, { recursive: true, force: true });
        }
      }
    }),
);

test(
  "EEXIST 竞态：mkdir 报 EEXIST 后目标是 symlink/普通文件时 fail-closed，外部目标模式内容不变",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      // 模拟 lstat 在 mkdir 之前看到「缺失」的陈旧结果；真实 mkdir 因目标已存在报 EEXIST，
      // 随后必须重新 lstat 确认真实类型（不能吞掉 EEXIST 绕过检查）。
      /** @param {string} target */
      const staleOnce = (target) => {
        let calls = 0;
        return async (/** @type {string} */ path) => {
          if (path === target && calls === 0) {
            calls += 1;
            return null;
          }
          return lstat(path);
        };
      };

      const { base, dataRoot } = await makeDataRoot();
      try {
        const outsideDir = join(base, "outside");
        await mkdir(outsideDir);
        await chmod(outsideDir, 0o755);
        const root = pluginDataDir(dataRoot);
        await symlink(outsideDir, root, "dir");
        await assert.rejects(ensurePrivateDir(root, root, { lstat: staleOnce(root) }), (error) =>
          isStorageError(error, "advisor-storage-symlink"),
        );
        assert.equal(await isSymlink(root), true, "符号链接根不被替换/不跟随");
        assert.equal(await modeOf(outsideDir), 0o755);
        assert.deepEqual(await readdir(outsideDir), []);
        assert.equal(await modeOf(dataRoot), 0o755);
      } finally {
        await rm(base, { recursive: true, force: true });
      }

      const fileBase = await makeDataRoot();
      try {
        const root = pluginDataDir(fileBase.dataRoot);
        await writeFile(root, "not a directory\n", "utf8");
        await chmod(root, 0o644);
        await assert.rejects(ensurePrivateDir(root, root, { lstat: staleOnce(root) }), (error) =>
          isStorageError(error, "advisor-storage-not-directory"),
        );
        assert.equal(await modeOf(root), 0o644);
        assert.equal(await readFile(root, "utf8"), "not a directory\n");
        assert.equal(await modeOf(fileBase.dataRoot), 0o755);
      } finally {
        await rm(fileBase.base, { recursive: true, force: true });
      }

      const nestedBase = await makeDataRoot();
      try {
        const root = pluginDataDir(nestedBase.dataRoot);
        await ensurePrivateDir(root, root);
        const outsideDir = join(nestedBase.base, "nested-outside");
        await mkdir(outsideDir);
        await chmod(outsideDir, 0o755);
        const linkSegment = join(root, "segment-link");
        await symlink(outsideDir, linkSegment, "dir");
        await assert.rejects(
          ensurePrivateDir(root, linkSegment, { lstat: staleOnce(linkSegment) }),
          (error) => isStorageError(error, "advisor-storage-symlink"),
        );
        assert.equal(await isSymlink(linkSegment), true);
        assert.equal(await modeOf(outsideDir), 0o755);
        assert.deepEqual(await readdir(outsideDir), []);
        assert.equal(await modeOf(root), 0o700);

        const fileSegment = join(root, "segment-file");
        await writeFile(fileSegment, "keep segment\n", "utf8");
        await chmod(fileSegment, 0o644);
        await assert.rejects(
          ensurePrivateDir(root, fileSegment, { lstat: staleOnce(fileSegment) }),
          (error) => isStorageError(error, "advisor-storage-not-directory"),
        );
        assert.equal(await modeOf(fileSegment), 0o644);
        assert.equal(await readFile(fileSegment, "utf8"), "keep segment\n");
        assert.equal(await modeOf(root), 0o700);
      } finally {
        await rm(nestedBase.base, { recursive: true, force: true });
      }
    }),
);

test("service 激活接线：构造期在 dataRoot 解析后、创建 ledger/decisions/pool 前调用初始化", async () => {
  // service.js 依赖宿主包（@deepseek-ai/dsh-session 等），单测环境导入不了；这里用仓库既有
  // 源码守卫确认唯一接线点，真正行为由上面的 initializePrivateStorage 回归覆盖。
  const source = await readFile(new URL("../lib/service.js", import.meta.url), "utf8");
  const code = source.replace(/\/\/[^\n]*/gu, "").replace(/\/\*[\s\S]*?\*\//gu, "");
  assert.match(
    code,
    /import \{ initializePrivateStorage \} from "\.\/private-storage\.js";/u,
    "service.js 必须接入私有存储初始化",
  );
  const dataRootAt = code.indexOf("this.dataRoot = resolveDataRoot(this.config);");
  const initAt = code.indexOf(
    "this.privateStorageReady = initializePrivateStorage(this.dataRoot, this.logger);",
  );
  assert.ok(dataRootAt >= 0, "构造器必须解析 this.dataRoot");
  assert.ok(initAt > dataRootAt, "初始化必须在 dataRoot 解析后立即触发（激活即触发）");
  for (const create of [
    "this.ledger = createLedger(",
    "this.decisions = createDecisionLog(",
    "this.pool = createBudgetPool(",
  ]) {
    assert.ok(code.indexOf(create) > initAt, `${create} 必须在初始化之后`);
  }
});
