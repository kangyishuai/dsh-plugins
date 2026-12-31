// @ts-check
// POSIX 权限回归（next-step）：私有目录 0700、文件/设置 0600、旧数据迁移、未知条目/硬链接不动、
// 符号链接 fail-closed、真实模块读写与滚动回归、并发首写/EEXIST 竞态、service 激活接线。
import assert from "node:assert/strict";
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
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  actionEvent,
  createEventLog,
  EVENTS_MAX_BYTES,
  eventsPathOf,
  eventsRolledPathOf,
  metaEvent,
  readAllEventsText,
} from "../lib/events.js";
import { eventsDirOf } from "../lib/paths.js";
import {
  appendPrivateJsonLine,
  assertPrivateDir,
  assertPrivateReadable,
  ensurePrivateDir,
  initializePrivateStorage,
  isReportFileName,
  listPrivateRegularFiles,
  NextStepStorageError,
  readPrivateFile,
  readPrivateSettingsFile,
  removePrivateFileIfRegular,
  statPrivateFile,
  writePrivateFileAtomic,
  writePrivateJsonAtomic,
  writePrivateSettingsJsonAtomic,
} from "../lib/private-storage.js";
import { REPORT_KEEP, reportFileName, writeReport } from "../lib/report.js";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  loadSettingsWithMeta,
  saveSettings,
  settingsPath,
} from "../lib/settings.js";

/** @type {string[]} */
const tempDirs = [];

after(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
});

const SKIP_POSIX = process.platform === "win32" ? "POSIX permission bits only" : false;
const POSIX_TEST = { skip: SKIP_POSIX };

/** @returns {Promise<string>} */
async function makeBase() {
  const base = await mkdtemp(join(tmpdir(), "ns-private-"));
  tempDirs.push(base);
  return base;
}

/** 建一个 0755 的公共 dataRoot。 @returns {Promise<{ base: string, dataRoot: string }>} */
async function makeDataRoot() {
  const base = await makeBase();
  const dataRoot = join(base, "data");
  await mkdir(dataRoot);
  await chmod(dataRoot, 0o755);
  return { base, dataRoot };
}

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

/** @param {unknown} error @param {string} code */
function isStorageError(error, code) {
  return error instanceof NextStepStorageError && error.code === code;
}

/** @param {string} target @param {string} content @param {number} mode */
async function writeMode(target, content, mode) {
  await writeFile(target, content, "utf8");
  await chmod(target, mode);
}

/** @returns {Record<string, string>} */
function legacyFiles() {
  return {
    "events.jsonl": `${JSON.stringify({ t: "turn", sid: "abcd1234", turn: 1 })}\n`,
    "events.jsonl.1": `${JSON.stringify({ t: "meta", at: 1, tier: "could" })}\n`,
    "report-20260101-000000.md": "# old report\n",
    "report-20260101-000001.md.tmp": "legacy report tmp\n",
    "events.jsonl.tmp": "legacy events tmp\n",
    "events.jsonl.123-1-abcd.tmp": "legacy events numbered tmp\n",
    "events.jsonl.1.9-2-dead.tmp": "legacy rolled tmp\n",
    "next-step.settings.json": `${JSON.stringify({ schemaVersion: 4, enabled: false }, null, 2)}\n`,
    "next-step.settings.json.tmp": "legacy settings tmp\n",
    "next-step.settings.json.999-7-feed.tmp": "legacy settings numbered tmp\n",
    "next-step.settings.json.tmp-legacy": "legacy settings tmp-\n",
  };
}

test(
  "迁移：旧 0755/0644 私有数据收紧为 0700/0600 且内容逐字节不变；公共/未知/外部/硬链接不动",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const root = eventsDirOf(dataRoot);
      await mkdir(root);
      await chmod(root, 0o755);

      const before = new Map();
      for (const [name, content] of Object.entries(legacyFiles())) {
        const target = join(name.startsWith("next-step.settings.json") ? dataRoot : root, name);
        await writeMode(target, content, 0o644);
        before.set(name, { target, content });
      }

      // 外部兄弟路径与链接目标：不属于插件，任何模式/内容都不许动。
      const outsideDir = join(base, "outside");
      await mkdir(outsideDir);
      await chmod(outsideDir, 0o755);
      const outsideTarget = join(base, "outside-target.txt");
      await writeMode(outsideTarget, "outside target\n", 0o644);
      const siblingDir = join(base, "other");
      await mkdir(siblingDir);
      await chmod(siblingDir, 0o755);
      const siblingFile = join(base, "other.txt");
      await writeMode(siblingFile, "keep sibling\n", 0o644);

      // 未知顶层（含未知符号链接与类似名字但不是临时残留的 .bak/.txt）。
      for (const name of [
        "other-plugin.json",
        "other.settings.json",
        "next-step.settings.json.bak",
        "next-step.settings.json.txt",
      ]) {
        await writeMode(join(dataRoot, name), `unknown ${name}\n`, 0o644);
      }
      const unknownTopDir = join(dataRoot, "other-plugin");
      await mkdir(unknownTopDir);
      await chmod(unknownTopDir, 0o755);
      await writeMode(join(unknownTopDir, "inside.jsonl"), "keep dir\n", 0o644);
      await symlink(outsideTarget, join(dataRoot, "unknown-top-link"), "file");

      // next-step/ 内的未知文件、未知子目录、未知符号链接、类似但不匹配的报告名。
      for (const name of [
        ".DS_Store",
        "user-notes.txt",
        "custom.jsonl",
        "report-20260101-000000.md.bak",
        "report-2026010-000000.md",
        "report-20260101-000000.txt",
      ]) {
        await writeMode(join(root, name), `unknown ${name}\n`, 0o644);
      }
      const unknownSubdir = join(root, "misc");
      await mkdir(unknownSubdir);
      await chmod(unknownSubdir, 0o755);
      await writeMode(join(unknownSubdir, "nested.jsonl"), "keep nested\n", 0o644);
      await symlink(outsideTarget, join(root, "mystery-link"), "file");

      // 硬链接已知文件（报告与设置临时残留）必须跳过，外部 inode 不动。
      const externalReport = join(base, "external-report.md");
      await writeMode(externalReport, "# external report\n", 0o644);
      await link(externalReport, join(root, "report-20260101-000002.md"));
      const externalSettingsTmp = join(base, "external-settings.tmp");
      await writeMode(externalSettingsTmp, "external settings tmp\n", 0o644);
      await link(externalSettingsTmp, join(dataRoot, "next-step.settings.json.123-4-dead.tmp"));

      /** @type {string[]} */
      const warnings = [];
      const logger = {
        warn(/** @type {string} */ message) {
          warnings.push(String(message));
        },
      };
      assert.equal(await initializePrivateStorage(dataRoot, logger), true);
      assert.deepEqual(warnings, []);

      assert.equal(await modeOf(dataRoot), 0o755, "公共 dataRoot 绝不能被 chmod");
      assert.equal(await modeOf(root), 0o700, "next-step 私有根收紧为 0700");
      for (const [name, expected] of before) {
        assert.equal(await modeOf(expected.target), 0o600, `${name} 应收紧为 0600`);
        assert.equal(
          await readFile(expected.target, "utf8"),
          expected.content,
          `${name} 内容必须逐字节不变`,
        );
      }

      // 硬链接跳过：root 内链接与外部 inode 都保持 0644，内容不变。
      for (const [linkPath, externalPath, content] of [
        [join(root, "report-20260101-000002.md"), externalReport, "# external report\n"],
        [
          join(dataRoot, "next-step.settings.json.123-4-dead.tmp"),
          externalSettingsTmp,
          "external settings tmp\n",
        ],
      ]) {
        assert.equal(await modeOf(linkPath), 0o644, `${linkPath} 硬链接不迁移`);
        assert.equal(await modeOf(externalPath), 0o644, "外部 inode 模式不动");
        assert.equal(await readFile(linkPath, "utf8"), content);
        assert.equal(await readFile(externalPath, "utf8"), content);
      }

      // 未知顶层 / 未知 next-step 条目 / 外部路径保持原模式与内容。
      for (const name of [
        "other-plugin.json",
        "other.settings.json",
        "next-step.settings.json.bak",
        "next-step.settings.json.txt",
      ]) {
        assert.equal(await modeOf(join(dataRoot, name)), 0o644, `${name} 不迁移`);
        assert.equal(await readFile(join(dataRoot, name), "utf8"), `unknown ${name}\n`);
      }
      assert.equal(await modeOf(unknownTopDir), 0o755);
      assert.equal(await modeOf(join(unknownTopDir, "inside.jsonl")), 0o644);
      assert.equal(await isSymlink(join(dataRoot, "unknown-top-link")), true);
      for (const name of [
        ".DS_Store",
        "user-notes.txt",
        "custom.jsonl",
        "report-20260101-000000.md.bak",
        "report-2026010-000000.md",
        "report-20260101-000000.txt",
      ]) {
        assert.equal(await modeOf(join(root, name)), 0o644, `${name} 不属于迁移范围`);
        assert.equal(await readFile(join(root, name), "utf8"), `unknown ${name}\n`);
      }
      assert.equal(await modeOf(unknownSubdir), 0o755, "未知目录不递归收紧");
      assert.equal(await modeOf(join(unknownSubdir, "nested.jsonl")), 0o644);
      assert.equal(await isSymlink(join(root, "mystery-link")), true);
      assert.equal(await modeOf(outsideDir), 0o755);
      assert.equal(await modeOf(outsideTarget), 0o644);
      assert.equal(await readFile(outsideTarget, "utf8"), "outside target\n");
      assert.equal(await modeOf(siblingDir), 0o755);
      assert.equal(await modeOf(siblingFile), 0o644);
      assert.equal(await readFile(siblingFile, "utf8"), "keep sibling\n");

      // 迁移后旧设置仍可读回；再次初始化幂等且不改内容。
      const loaded = await loadSettings({ home: dataRoot });
      assert.equal(loaded.enabled, false);
      assert.equal(await initializePrivateStorage(dataRoot), true);
      for (const [name, expected] of before) {
        assert.equal(await modeOf(expected.target), 0o600, `${name} 幂等保持 0600`);
        assert.equal(await readFile(expected.target, "utf8"), expected.content);
      }
    }),
);

test(
  "迁移：dataRoot 缺失时按默认权限创建、next-step 0700；dataRoot 为符号链接时不 chmod 目标",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const base = await makeBase();
      const missing = join(base, "nested", "data");
      assert.equal(await initializePrivateStorage(missing), true);
      assert.equal(await modeOf(join(base, "nested")), 0o755, "公共父目录按默认权限创建");
      assert.equal(await modeOf(missing), 0o755, "新 dataRoot 按默认权限创建，不收紧");
      assert.equal(await modeOf(eventsDirOf(missing)), 0o700);
      assert.deepEqual(await readdir(eventsDirOf(missing)), []);
      assert.deepEqual(await readdir(missing), ["next-step"], "初始化不创建设置文件");

      // dataRoot 自身是符号链接（常规配置）：不检查 root 以上路径、不 chmod dataRoot 目标。
      const linkBase = await makeBase();
      const realDataRoot = join(linkBase, "real-data");
      await mkdir(realDataRoot);
      await chmod(realDataRoot, 0o755);
      const dataRoot = join(linkBase, "data");
      await symlink(realDataRoot, dataRoot, "dir");
      assert.equal(await initializePrivateStorage(dataRoot), true);
      assert.equal(await isSymlink(dataRoot), true);
      assert.equal(await modeOf(realDataRoot), 0o755, "dataRoot 目标目录绝不被 chmod");
      assert.equal(await modeOf(join(realDataRoot, "next-step")), 0o700);
      assert.equal(await modeOf(eventsDirOf(dataRoot)), 0o700);

      const log = createEventLog({ home: dataRoot });
      assert.equal(await log.append(metaEvent({ at: 1, tier: "could" })), true);
      assert.equal(await modeOf(join(realDataRoot, "next-step", "events.jsonl")), 0o600);
      await saveSettings({ home: dataRoot, patch: { enabled: false } });
      assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);
      assert.equal(await modeOf(realDataRoot), 0o755);
    }),
);

test(
  "符号链接：next-step 目录是链接时初始化只 warn 返回 false，不跟随不改目标；真实读写拒绝",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const outside = join(base, "outside");
      await mkdir(outside);
      await chmod(outside, 0o755);
      const root = eventsDirOf(dataRoot);
      await symlink(outside, root, "dir");

      /** @type {string[]} */
      const warnings = [];
      const logger = {
        warn(/** @type {string} */ message) {
          warnings.push(String(message));
        },
      };
      assert.equal(await initializePrivateStorage(dataRoot, logger), false);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /refusing symlinked private storage directory/u);
      assert.equal(await modeOf(outside), 0o755);
      assert.deepEqual(await readdir(outside), []);

      const file = join(root, "events.jsonl");
      for (const call of [
        () => writePrivateFileAtomic(root, file, "x\n"),
        () => writePrivateJsonAtomic(root, file, { x: 1 }),
        () => appendPrivateJsonLine(root, file, { x: 1 }),
        () => readPrivateFile(root, file),
        () => statPrivateFile(root, file),
        () => assertPrivateDir(root, root),
        () => assertPrivateReadable(root, file),
        () => listPrivateRegularFiles(root, root),
        () => removePrivateFileIfRegular(root, file),
      ]) {
        await assert.rejects(call, (error) => isStorageError(error, "next-step-storage-symlink"));
      }

      // 真实模块：落盘失败只 warn，不跟随链接、不往外部目录写任何东西。
      const log = createEventLog({ home: dataRoot, logger });
      assert.equal(await log.append(metaEvent({ at: 1, tier: "could" })), false);
      assert.equal(await log.ensureMeta({ tier: "could" }), false);
      assert.deepEqual(await log.stats(), { path: eventsPathOf(dataRoot), bytes: 0, lines: 0 });
      await assert.rejects(readAllEventsText(dataRoot), (error) =>
        isStorageError(error, "next-step-storage-symlink"),
      );
      await assert.rejects(writeReport({ home: dataRoot, markdown: "# x\n" }), (error) =>
        isStorageError(error, "next-step-storage-symlink"),
      );
      assert.equal(await modeOf(outside), 0o755);
      assert.deepEqual(await readdir(outside), [], "链接目标目录保持为空");

      // 设置文件不依赖初始化：目录链接只影响 next-step/，设置仍能正常写入（dataRoot 不 chmod）。
      const saved = await saveSettings({ home: dataRoot, patch: { enabled: false } });
      assert.equal(saved.enabled, false);
      assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);
      assert.equal(await modeOf(dataRoot), 0o755);

      // 日志钩子同步抛错与异步拒绝都不能变成异常或未处理 rejection。
      let syncResult = true;
      try {
        syncResult = await initializePrivateStorage(dataRoot, {
          warn() {
            throw new Error("logger down");
          },
        });
      } catch {
        syncResult = true;
      }
      assert.equal(syncResult, false);
      let unhandled = 0;
      const onUnhandled = () => {
        unhandled += 1;
      };
      process.on("unhandledRejection", onUnhandled);
      try {
        const asyncResult = await initializePrivateStorage(dataRoot, {
          async warn() {
            throw new Error("async logger down");
          },
        });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(asyncResult, false);
        assert.equal(unhandled, 0);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    }),
);

test(
  "符号链接：events/.1/report/settings 为链接时读写不跟随、写入拒绝，目标不变",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const root = eventsDirOf(dataRoot);
      await mkdir(root);
      await chmod(root, 0o755);
      const outside = join(base, "outside");
      await mkdir(outside);
      await chmod(outside, 0o755);

      /** @type {Record<string, string>} */
      const targets = {
        events: join(outside, "events.jsonl"),
        rolled: join(outside, "events.jsonl.1"),
        report: join(outside, "report-20260101-000000.md"),
        settings: join(outside, "next-step.settings.json"),
      };
      /** @type {Record<string, string>} */
      const contents = {
        events: `${JSON.stringify({ t: "turn" })}\n`,
        rolled: `${JSON.stringify({ t: "meta" })}\n`,
        report: "# outside report\n",
        settings: `${JSON.stringify({ enabled: false })}\n`,
      };
      for (const key of Object.keys(targets)) {
        await writeMode(targets[key], contents[key], 0o644);
      }
      await symlink(targets.events, join(root, "events.jsonl"), "file");
      await symlink(targets.rolled, join(root, "events.jsonl.1"), "file");
      await symlink(targets.report, join(root, "report-20260101-000000.md"), "file");
      await symlink(targets.settings, settingsPath(dataRoot), "file");

      /** @type {string[]} */
      const warnings = [];
      const logger = {
        warn(/** @type {string} */ message) {
          warnings.push(String(message));
        },
      };
      assert.equal(await initializePrivateStorage(dataRoot, logger), false);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /refusing symlinked private storage file/u);

      for (const file of [
        join(root, "events.jsonl"),
        join(root, "events.jsonl.1"),
        join(root, "report-20260101-000000.md"),
      ]) {
        await assert.rejects(writePrivateFileAtomic(root, file, "x\n"), (error) =>
          isStorageError(error, "next-step-storage-symlink"),
        );
        await assert.rejects(writePrivateJsonAtomic(root, file, { x: 1 }), (error) =>
          isStorageError(error, "next-step-storage-symlink"),
        );
        await assert.rejects(appendPrivateJsonLine(root, file, { x: 1 }), (error) =>
          isStorageError(error, "next-step-storage-symlink"),
        );
        await assert.rejects(readPrivateFile(root, file), (error) =>
          isStorageError(error, "next-step-storage-symlink"),
        );
        await assert.rejects(statPrivateFile(root, file), (error) =>
          isStorageError(error, "next-step-storage-symlink"),
        );
        await assert.rejects(assertPrivateReadable(root, file), (error) =>
          isStorageError(error, "next-step-storage-symlink"),
        );
      }
      assert.equal(
        await removePrivateFileIfRegular(root, join(root, "report-20260101-000000.md")),
        false,
        "清理守卫不删除符号链接、也不跟随",
      );
      assert.equal(await isSymlink(join(root, "report-20260101-000000.md")), true);

      await assert.rejects(readPrivateSettingsFile(dataRoot), (error) =>
        isStorageError(error, "next-step-storage-symlink"),
      );
      await assert.rejects(writePrivateSettingsJsonAtomic(dataRoot, { enabled: true }), (error) =>
        isStorageError(error, "next-step-storage-symlink"),
      );
      const loaded = await loadSettings({ home: dataRoot, logger });
      assert.deepEqual(loaded, { ...DEFAULT_SETTINGS });
      assert.ok(warnings.length > 0, "设置读取失败要 warn 并回落默认值");
      const merged = await saveSettings({
        home: dataRoot,
        patch: { enabled: true },
        logger,
      });
      assert.equal(merged.enabled, true);
      assert.equal(await isSymlink(settingsPath(dataRoot)), true);

      // 真实模块读取向：缺失/不安全路径按各自既有语义降级，绝不读链接目标。
      const log = createEventLog({ home: dataRoot, logger });
      assert.equal(await log.append(metaEvent({ at: 1, tier: "could" })), false);
      assert.deepEqual(await log.stats(), { path: eventsPathOf(dataRoot), bytes: 0, lines: 0 });
      await assert.rejects(readAllEventsText(dataRoot), (error) =>
        isStorageError(error, "next-step-storage-symlink"),
      );

      // 报告清理：另一个时间戳的新报告成功写入；匹配报告名的链接不被删除、目标不变。
      const reportPath = await writeReport({
        home: dataRoot,
        markdown: "# new\n",
        now: Date.UTC(2026, 0, 2, 0, 0, 0),
      });
      assert.equal(await readFile(reportPath, "utf8"), "# new\n");
      assert.equal(await modeOf(reportPath), 0o600);
      assert.equal(await isSymlink(join(root, "report-20260101-000000.md")), true);
      assert.equal(await readFile(targets.report, "utf8"), contents.report);
      assert.equal(await modeOf(targets.report), 0o644);
      // 同名报告写入会拒绝符号链接，保持「写失败抛出」的原有语义。
      await assert.rejects(
        writeReport({
          home: dataRoot,
          markdown: "# blocked\n",
          now: Date.UTC(2026, 0, 1, 0, 0, 0),
        }),
        (error) => isStorageError(error, "next-step-storage-symlink"),
      );

      for (const key of Object.keys(targets)) {
        assert.equal(await modeOf(targets[key]), 0o644, `${key} 目标模式不变`);
        assert.equal(await readFile(targets[key], "utf8"), contents[key], `${key} 目标内容不变`);
      }
      assert.equal(await modeOf(dataRoot), 0o755);
      assert.equal(await modeOf(outside), 0o755);
    }),
);

test(
  "读写守卫：缺失返回空；越界拒绝；ensurePrivateDir 逐段 0700 且不 chmod dataRoot；硬链接写拒绝/读允许",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const root = eventsDirOf(dataRoot);
      const missing = join(root, "events.jsonl");
      assert.equal(await assertPrivateDir(root, root), false, "缺失目录返回 false");
      assert.equal(await assertPrivateReadable(root, missing), false);
      assert.equal(await readPrivateFile(root, missing), null);
      assert.equal(await statPrivateFile(root, missing), null);
      assert.equal(await readPrivateSettingsFile(dataRoot), null);
      assert.deepEqual(await listPrivateRegularFiles(root, root), []);
      assert.equal(await removePrivateFileIfRegular(root, missing), false);
      await assert.rejects(ensurePrivateDir(root, join(base, "escaped-dir")), (error) =>
        isStorageError(error, "next-step-storage-outside-root"),
      );
      await assert.rejects(assertPrivateDir(root, join(base, "escaped-dir")), (error) =>
        isStorageError(error, "next-step-storage-outside-root"),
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
        isStorageError(error, "next-step-storage-symlink"),
      );
      await assert.rejects(
        ensurePrivateDir(root, join(root, "nested", "link", "deeper")),
        (error) => isStorageError(error, "next-step-storage-symlink"),
      );
      await assert.rejects(
        writePrivateFileAtomic(root, join(root, "nested", "link", "x.jsonl"), "x\n"),
        (error) => isStorageError(error, "next-step-storage-symlink"),
      );
      await assert.rejects(
        readPrivateFile(root, join(root, "nested", "link", "x.jsonl")),
        (error) => isStorageError(error, "next-step-storage-symlink"),
      );
      assert.equal(await modeOf(nestedOutside), 0o755);
      assert.deepEqual(await readdir(nestedOutside), []);

      // 越界写不得在 root 之外创建/删除任何东西。
      await assert.rejects(
        writePrivateFileAtomic(root, join(dataRoot, "escaped.jsonl"), "x\n"),
        (error) => isStorageError(error, "next-step-storage-outside-root"),
      );
      await assert.rejects(
        writePrivateJsonAtomic(root, join(base, "escaped.json"), { x: 1 }),
        (error) => isStorageError(error, "next-step-storage-outside-root"),
      );
      await assert.rejects(
        appendPrivateJsonLine(root, join(base, "escaped.jsonl"), { x: 1 }),
        (error) => isStorageError(error, "next-step-storage-outside-root"),
      );
      await assert.rejects(assertPrivateReadable(root, join(base, "other.txt")), (error) =>
        isStorageError(error, "next-step-storage-outside-root"),
      );
      await assert.rejects(readPrivateFile(root, join(base, "other.txt")), (error) =>
        isStorageError(error, "next-step-storage-outside-root"),
      );
      await assert.rejects(statPrivateFile(root, join(base, "other.txt")), (error) =>
        isStorageError(error, "next-step-storage-outside-root"),
      );
      await assert.rejects(listPrivateRegularFiles(root, base), (error) =>
        isStorageError(error, "next-step-storage-outside-root"),
      );
      await assert.rejects(removePrivateFileIfRegular(root, join(base, "other.txt")), (error) =>
        isStorageError(error, "next-step-storage-outside-root"),
      );
      await assert.rejects(writePrivateJsonAtomic(root, root, { x: 1 }), (error) =>
        isStorageError(error, "next-step-storage-not-file"),
      );
      assert.deepEqual((await readdir(dataRoot)).sort(), ["next-step"], "越界写不得创建文件");
      assert.equal(await modeOf(dataRoot), 0o755);

      // 硬链接：写入/追加/原子写拒绝；读取允许且不改 inode；清理跳过。
      const external = join(base, "external-events.jsonl");
      await writeMode(external, `${JSON.stringify({ external: true })}\n`, 0o644);
      const hardlink = join(root, "events.jsonl");
      await link(external, hardlink);
      await assert.rejects(writePrivateFileAtomic(root, hardlink, "replaced\n"), (error) =>
        isStorageError(error, "next-step-storage-hardlink"),
      );
      await assert.rejects(writePrivateJsonAtomic(root, hardlink, { replaced: true }), (error) =>
        isStorageError(error, "next-step-storage-hardlink"),
      );
      await assert.rejects(appendPrivateJsonLine(root, hardlink, { appended: true }), (error) =>
        isStorageError(error, "next-step-storage-hardlink"),
      );
      assert.equal(await readFile(external, "utf8"), `${JSON.stringify({ external: true })}\n`);
      assert.equal(await modeOf(external), 0o644);
      assert.equal(await assertPrivateReadable(root, hardlink), true);
      assert.equal(
        (await readPrivateFile(root, hardlink))?.text,
        `${JSON.stringify({ external: true })}\n`,
      );
      assert.equal((await statPrivateFile(root, hardlink))?.nlink, 2);
      assert.deepEqual(await listPrivateRegularFiles(root, root), [], "硬链接不进入清理候选");
      assert.equal(await removePrivateFileIfRegular(root, hardlink), false);
      assert.equal(await readFile(external, "utf8"), `${JSON.stringify({ external: true })}\n`);

      // 旧 0644 普通文件被写入时显式收紧为 0600，并保留追加/覆盖语义。
      const oldAppend = join(root, "old.jsonl");
      await writeMode(oldAppend, `${JSON.stringify({ old: true })}\n`, 0o644);
      await appendPrivateJsonLine(root, oldAppend, { new: true });
      assert.equal(await modeOf(oldAppend), 0o600);
      assert.equal(
        await readFile(oldAppend, "utf8"),
        `${JSON.stringify({ old: true })}\n${JSON.stringify({ new: true })}\n`,
      );
      const oldAtomic = join(root, "old.json");
      await writeMode(oldAtomic, `${JSON.stringify({ old: true })}\n`, 0o644);
      await writePrivateJsonAtomic(root, oldAtomic, { replaced: true });
      assert.equal(await modeOf(oldAtomic), 0o600);
      assert.deepEqual(JSON.parse(await readFile(oldAtomic, "utf8")), { replaced: true });
      const oldFile = join(root, "old.txt");
      await writeMode(oldFile, "old\n", 0o644);
      await writePrivateFileAtomic(root, oldFile, "replaced\n");
      assert.equal(await modeOf(oldFile), 0o600);
      assert.equal(await readFile(oldFile, "utf8"), "replaced\n");
    }),
);

test(
  "真实模块（umask 022）：事件追加/meta/2MiB 滚动/守卫读取/统计，报告 0600 与 20 份清理，设置 0600/降级/迁移写回",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const root = eventsDirOf(dataRoot);
      const log = createEventLog({ home: dataRoot });
      assert.equal(await log.ensureMeta({ tier: "could" }), true);
      for (let index = 0; index < 3; index += 1) {
        assert.equal(
          await log.append(
            actionEvent({ at: index, sid: "abcd1234", turn: index, kind: "clicked" }),
          ),
          true,
        );
      }
      assert.equal(await modeOf(root), 0o700);
      assert.equal(await modeOf(eventsPathOf(dataRoot)), 0o600);
      assert.equal(await modeOf(dataRoot), 0o755);
      const stats = await log.stats();
      assert.equal(stats.lines, 4);
      assert.ok(stats.bytes > 0);

      // 2 MiB 边界滚动：当前文件正好在阈值（size <= limit），但本行写入会越界 → 仍先滚动；
      // 旧文件先收紧为 0600，改名后的 .1 也是 0600；守卫读取跨滚动边界。
      const big = "x".repeat(EVENTS_MAX_BYTES);
      await writeMode(eventsPathOf(dataRoot), big, 0o644);
      assert.equal(
        await log.append(actionEvent({ at: 9, sid: "abcd1234", turn: 9, kind: "dismissed" })),
        true,
      );
      const rolledPath = `${eventsPathOf(dataRoot)}.1`;
      assert.equal(await modeOf(rolledPath), 0o600, "滚动历史 .1 必须是 0600");
      assert.equal(await modeOf(eventsPathOf(dataRoot)), 0o600);
      assert.equal(await readFile(rolledPath, "utf8"), big);
      const guardedText = await readAllEventsText(dataRoot);
      assert.ok(guardedText.includes(big), "守卫读取必须跨滚动边界读到历史");
      assert.equal(guardedText.trim().split("\n").length, 2);

      // ensureMeta 并发只写一条 meta（串行链内部判空）。
      const metaHome = await makeBase();
      const metaLog = createEventLog({ home: metaHome });
      const metaResults = await Promise.all([
        metaLog.ensureMeta({ tier: "could" }),
        metaLog.ensureMeta({ tier: "could" }),
        metaLog.ensureMeta({ tier: "could" }),
      ]);
      assert.equal(metaResults.filter(Boolean).length, 1);
      const metaRows = (await readFile(eventsPathOf(metaHome), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.equal(metaRows.filter((row) => row.t === "meta").length, 1);

      // 报告：旧报告 0644 被清理为保留最新 20 份；新报告 0600；未知文件与匹配名的链接不动。
      for (let index = 0; index < REPORT_KEEP + 3; index += 1) {
        const at = Date.UTC(2026, 0, 1, 0, 0, index);
        await writeMode(join(root, reportFileName(at)), "old\n", 0o644);
      }
      const unknownReportNote = join(root, "notes.txt");
      await writeMode(unknownReportNote, "keep note\n", 0o644);
      const outsideReport = join(base, "outside-report.md");
      await writeMode(outsideReport, "# outside report\n", 0o644);
      const reportLink = join(root, "report-20260101-000099.md");
      await symlink(outsideReport, reportLink, "file");
      const reportPath = await writeReport({
        home: dataRoot,
        markdown: "# new\n",
        now: Date.UTC(2026, 0, 2, 0, 0, 0),
      });
      assert.equal(await readFile(reportPath, "utf8"), "# new\n");
      assert.equal(await modeOf(reportPath), 0o600);
      assert.equal(await modeOf(root), 0o700);
      assert.equal(await modeOf(unknownReportNote), 0o644);
      assert.equal(await readFile(unknownReportNote, "utf8"), "keep note\n");
      assert.equal(await isSymlink(reportLink), true);
      assert.equal(await readFile(outsideReport, "utf8"), "# outside report\n");
      assert.equal(await modeOf(outsideReport), 0o644);
      const reportNames = (await readdir(root)).filter((name) => isReportFileName(name));
      const regularReportNames = reportNames.filter((name) => name !== "report-20260101-000099.md");
      assert.equal(
        regularReportNames.length,
        REPORT_KEEP,
        `期望保留 ${REPORT_KEEP} 份普通报告，实际=${regularReportNames.length}`,
      );
      assert.equal(
        regularReportNames.includes(reportFileName(Date.UTC(2026, 0, 1, 0, 0, 0))),
        false,
        "最老的普通报告应被清理",
      );
      assert.equal(
        regularReportNames.includes(reportFileName(Date.UTC(2026, 0, 2, 0, 0, 0))),
        true,
        "新报告必须留下",
      );

      // 设置：0600 往返、损坏降级、v1 迁移读回后写回 0600。
      const saved = await saveSettings({ home: dataRoot, patch: { enabled: false } });
      assert.equal(saved.enabled, false);
      assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);
      assert.equal((await loadSettings({ home: dataRoot })).enabled, false);
      await writeMode(settingsPath(dataRoot), "{ not json", 0o644);
      /** @type {string[]} */
      const warnings = [];
      const broken = await loadSettings({
        home: dataRoot,
        logger: {
          warn(/** @type {string} */ message) {
            warnings.push(String(message));
          },
        },
      });
      assert.deepEqual(broken, { ...DEFAULT_SETTINGS });
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /next-step: cannot read/u);
      await writeMode(
        settingsPath(dataRoot),
        `${JSON.stringify({ enabled: false, maxCardsPerSession: 30 })}\n`,
        0o644,
      );
      const meta = await loadSettingsWithMeta({ home: dataRoot });
      assert.equal(meta.migrated, true);
      assert.equal(meta.settings.maxCardsPerSession, 60);
      await saveSettings({ home: dataRoot, patch: meta.settings });
      assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);
      const afterWrite = await loadSettingsWithMeta({ home: dataRoot });
      assert.equal(afterWrite.migrated, false);
      assert.equal(afterWrite.settings.enabled, false);
      assert.equal(await modeOf(dataRoot), 0o755);
    }),
);

test(
  "滚动：appendPrivateJsonLine 小阈值保留 rotate 语义（.1 为 0600）；旋转目标不安全/越界时继续追加旧文件",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      const root = eventsDirOf(dataRoot);
      await ensurePrivateDir(root, root);

      // 边界：当前 size <= limit，但 size + 本行字节数 > limit 时必须先滚动；
      // 恰好不越界（size + lineBytes === limit）时不得滚动。
      const incoming = `${JSON.stringify({ b: 2 })}\n`;
      const incomingBytes = Buffer.byteLength(incoming, "utf8");
      assert.equal(incomingBytes, 8);
      const noRoll = join(root, "boundary-no-roll.jsonl");
      const noRollSeed = "x".repeat(100 - incomingBytes);
      await writeMode(noRoll, noRollSeed, 0o644);
      await appendPrivateJsonLine(root, noRoll, { b: 2 }, { rotateBytes: 100 });
      assert.equal(
        await readFile(noRoll, "utf8"),
        `${noRollSeed}${incoming}`,
        "size + lineBytes 恰好等于阈值时不滚动，继续追加",
      );
      await assert.rejects(stat(`${noRoll}.1`), /ENOENT/u, "不越界时不应产生 .1");
      const roll = join(root, "boundary-roll.jsonl");
      const rollSeed = "x".repeat(100 - incomingBytes + 1);
      await writeMode(roll, rollSeed, 0o644);
      await appendPrivateJsonLine(root, roll, { b: 2 }, { rotateBytes: 100 });
      assert.equal(await readFile(`${roll}.1`, "utf8"), rollSeed, "旧内容必须滚到 .1");
      assert.equal(await readFile(roll, "utf8"), incoming, "新行必须落在 fresh 文件");
      assert.equal(await modeOf(`${roll}.1`), 0o600);
      assert.equal(await modeOf(roll), 0o600);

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
      await writeMode(blocked, `${JSON.stringify({ seed: "xxxxxxxxxxxxxxxx" })}\n`, 0o644);
      const outsideTarget = join(base, "outside-rotate-target.txt");
      await writeMode(outsideTarget, "outside rotate target\n", 0o644);
      const blockedRotate = `${blocked}.1`;
      await symlink(outsideTarget, blockedRotate, "file");
      await appendPrivateJsonLine(
        root,
        blocked,
        { appended: true },
        { rotateBytes: 5, rotateTo: blockedRotate },
      );
      assert.equal(
        await readFile(blocked, "utf8"),
        `${JSON.stringify({ seed: "xxxxxxxxxxxxxxxx" })}\n${JSON.stringify({ appended: true })}\n`,
      );
      assert.equal(await modeOf(blocked), 0o600);
      assert.equal(await isSymlink(blockedRotate), true, "旋转目标符号链接被跳过而非被替换");
      assert.equal(await modeOf(outsideTarget), 0o644);
      assert.equal(await readFile(outsideTarget, "utf8"), "outside rotate target\n");

      // 旋转目标是硬链接：同样拒绝滚动，外部 inode 模式/内容/链接数不变。
      const hardFile = join(root, "hard.jsonl");
      await writeMode(hardFile, `${JSON.stringify({ seed: "hhhhhhhhhhhhhhhh" })}\n`, 0o644);
      const externalHard = join(base, "external-rotate-target.jsonl");
      await writeMode(externalHard, "external hard target\n", 0o644);
      const hardRotate = `${hardFile}.1`;
      await link(externalHard, hardRotate);
      await appendPrivateJsonLine(
        root,
        hardFile,
        { appended: true },
        { rotateBytes: 5, rotateTo: hardRotate },
      );
      assert.equal(
        await readFile(hardFile, "utf8"),
        `${JSON.stringify({ seed: "hhhhhhhhhhhhhhhh" })}\n${JSON.stringify({ appended: true })}\n`,
      );
      assert.equal(await modeOf(hardFile), 0o600);
      assert.equal(await readFile(externalHard, "utf8"), "external hard target\n");
      assert.equal(await modeOf(externalHard), 0o644);
      assert.equal((await stat(externalHard)).nlink, 2);

      // 旋转目标越界：放弃滚动、继续追加旧文件，root 之外不创建任何文件。
      const escapedFile = join(root, "escaped-rotate.jsonl");
      await writeMode(escapedFile, `${JSON.stringify({ seed: "yyyyyyyyyyyyyyyy" })}\n`, 0o644);
      const escapedTarget = join(base, "escaped-rotate.jsonl.1");
      await appendPrivateJsonLine(
        root,
        escapedFile,
        { appended: true },
        { rotateBytes: 5, rotateTo: escapedTarget },
      );
      assert.equal(
        await readFile(escapedFile, "utf8"),
        `${JSON.stringify({ seed: "yyyyyyyyyyyyyyyy" })}\n${JSON.stringify({ appended: true })}\n`,
      );
      assert.equal(await modeOf(escapedFile), 0o600);
      await assert.rejects(stat(escapedTarget), /ENOENT/u);
      assert.equal(await modeOf(outsideTarget), 0o644);
      assert.equal(await modeOf(dataRoot), 0o755);
    }),
);

test(
  "settings 日志兜底：read/save 遇到 sync-throw 与 async-reject logger 都不 reject、不产生未处理 rejection",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      let unhandled = 0;
      const onUnhandled = () => {
        unhandled += 1;
      };
      process.on("unhandledRejection", onUnhandled);
      try {
        const { dataRoot } = await makeDataRoot();
        await writeMode(settingsPath(dataRoot), "{ not json", 0o644);
        const loggers = [
          {
            warn() {
              throw new Error("sync logger down");
            },
          },
          {
            async warn() {
              throw new Error("async logger down");
            },
          },
        ];
        for (const logger of loggers) {
          await writeMode(settingsPath(dataRoot), "{ not json", 0o644);
          const loaded = await loadSettings({ home: dataRoot, logger });
          assert.deepEqual(loaded, { ...DEFAULT_SETTINGS });
          const merged = await saveSettings({
            home: dataRoot,
            patch: { enabled: false },
            logger,
          });
          assert.equal(merged.enabled, false);
        }
        assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);

        // settings 是符号链接：读取降级、保存失败只 warn 并返回 merged；日志钩子失败同样不能逃逸。
        const { base: linkBase, dataRoot: linkRoot } = await makeDataRoot();
        const outside = join(linkBase, "outside-settings.json");
        await writeMode(outside, `${JSON.stringify({ enabled: false })}\n`, 0o644);
        await symlink(outside, settingsPath(linkRoot), "file");
        for (const logger of loggers) {
          const loaded = await loadSettings({ home: linkRoot, logger });
          assert.deepEqual(loaded, { ...DEFAULT_SETTINGS });
          const merged = await saveSettings({
            home: linkRoot,
            patch: { enabled: true },
            logger,
          });
          assert.equal(merged.enabled, true);
        }
        assert.equal(await isSymlink(settingsPath(linkRoot)), true);
        assert.equal(await readFile(outside, "utf8"), `${JSON.stringify({ enabled: false })}\n`);
        assert.equal(await modeOf(outside), 0o644);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(unhandled, 0, "日志钩子失败不得产生未处理 rejection");
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    }),
);

test(
  "文件名规则等值守卫：eventsPathOf/eventsRolledPathOf/reportFileName/settingsPath 生成名都被迁移识别",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { dataRoot } = await makeDataRoot();
      const root = eventsDirOf(dataRoot);
      await mkdir(root);
      await chmod(root, 0o755);
      const reportAt = (/** @type {number} */ second) =>
        join(root, reportFileName(Date.UTC(2026, 0, 1, 0, 0, second)));
      const legacy = [
        eventsPathOf(dataRoot),
        eventsRolledPathOf(dataRoot),
        reportAt(0),
        `${reportAt(1)}.tmp`,
        settingsPath(dataRoot),
        `${settingsPath(dataRoot)}.tmp`,
      ];
      for (const file of legacy) await writeMode(file, "legacy\n", 0o644);
      assert.equal(await initializePrivateStorage(dataRoot), true);
      for (const file of legacy) {
        assert.equal(await modeOf(file), 0o600, `${file} 必须被迁移规则识别`);
      }
      assert.equal(await modeOf(root), 0o700);
      assert.equal(await modeOf(dataRoot), 0o755);
      const generated = reportFileName(Date.UTC(2026, 0, 1, 0, 0, 2));
      assert.equal(isReportFileName(generated), true);
      assert.equal(isReportFileName(`${generated}.tmp`), false, "临时残留不是报表名");
    }),
);

test(
  "并发首写：空 dataRoot 下并发 append/init/settings/report 不因 EEXIST 丢数据；缺失 dataRoot 同样收敛",
  { ...POSIX_TEST, timeout: 20000 },
  async () =>
    withUmask022(async () => {
      const { dataRoot } = await makeDataRoot();
      const root = eventsDirOf(dataRoot);
      /** @type {string[]} */
      const warnings = [];
      const logger = {
        warn(/** @type {string} */ message) {
          warnings.push(String(message));
        },
      };
      const log = createEventLog({ home: dataRoot, logger });
      const results = await Promise.all([
        initializePrivateStorage(dataRoot, logger),
        initializePrivateStorage(dataRoot, logger),
        log.ensureMeta({ tier: "could" }),
        ...Array.from({ length: 30 }, (_item, index) =>
          log.append(actionEvent({ at: index, sid: "abcd1234", turn: index, kind: "clicked" })),
        ),
        saveSettings({ home: dataRoot, patch: { enabled: false }, logger }),
        writeReport({
          home: dataRoot,
          markdown: "# concurrent\n",
          now: Date.UTC(2026, 0, 2, 0, 0, 0),
        }),
        ...Array.from({ length: 10 }, (_item, index) =>
          appendPrivateJsonLine(root, join(root, `direct-${index}.jsonl`), { index }),
        ),
        ...Array.from({ length: 5 }, (_item, index) =>
          writePrivateJsonAtomic(root, join(root, `atomic-${index}.json`), { index, ok: true }),
        ),
      ]);
      assert.equal(results[0], true);
      assert.equal(results[1], true);
      assert.deepEqual(warnings, []);
      assert.equal(await modeOf(root), 0o700);
      assert.equal(await modeOf(dataRoot), 0o755, "公共 dataRoot 不 chmod");
      assert.equal(await modeOf(eventsPathOf(dataRoot)), 0o600);
      const eventRows = (await readFile(eventsPathOf(dataRoot), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.equal(eventRows.length, 31, "1 条 meta + 30 条事件不能丢行");
      assert.equal(eventRows.filter((row) => row.t === "meta").length, 1);
      assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);
      assert.equal((await loadSettings({ home: dataRoot })).enabled, false);
      const reportName = reportFileName(Date.UTC(2026, 0, 2, 0, 0, 0));
      assert.equal(await modeOf(join(root, reportName)), 0o600);
      for (let index = 0; index < 10; index += 1) {
        const file = join(root, `direct-${index}.jsonl`);
        assert.equal(await modeOf(file), 0o600);
        assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { index });
      }
      for (let index = 0; index < 5; index += 1) {
        const file = join(root, `atomic-${index}.json`);
        assert.equal(await modeOf(file), 0o600);
        assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { index, ok: true });
      }

      // 缺失 dataRoot（父目录也不存在）：并发首写自动以默认权限创建公共父目录与 0700 私有根。
      const missingBase = await makeBase();
      const missingDataRoot = join(missingBase, "nested", "data");
      const missingRoot = eventsDirOf(missingDataRoot);
      /** @type {string[]} */
      const missingWarnings = [];
      const missingLogger = {
        warn(/** @type {string} */ message) {
          missingWarnings.push(String(message));
        },
      };
      const missingResults = await Promise.all([
        initializePrivateStorage(missingDataRoot, missingLogger),
        ...Array.from({ length: 20 }, (_item, index) =>
          appendPrivateJsonLine(missingRoot, join(missingRoot, `m-${index}.jsonl`), { index }),
        ),
        ...Array.from({ length: 5 }, (_item, index) =>
          writePrivateJsonAtomic(missingRoot, join(missingRoot, `a-${index}.json`), { index }),
        ),
        saveSettings({ home: missingDataRoot, patch: { enabled: false }, logger: missingLogger }),
        writeReport({
          home: missingDataRoot,
          markdown: "# missing root\n",
          now: Date.UTC(2026, 0, 2, 0, 0, 0),
        }),
      ]);
      assert.equal(missingResults[0], true);
      assert.deepEqual(missingWarnings, []);
      assert.equal(await modeOf(join(missingBase, "nested")), 0o755);
      assert.equal(await modeOf(missingDataRoot), 0o755);
      assert.equal(await modeOf(missingRoot), 0o700);
      for (let index = 0; index < 20; index += 1) {
        const file = join(missingRoot, `m-${index}.jsonl`);
        assert.equal(await modeOf(file), 0o600);
        assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { index });
      }
      for (let index = 0; index < 5; index += 1) {
        const file = join(missingRoot, `a-${index}.json`);
        assert.equal(await modeOf(file), 0o600);
        assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { index });
      }
      assert.equal(await modeOf(settingsPath(missingDataRoot)), 0o600);
      assert.equal(
        await modeOf(join(missingRoot, reportFileName(Date.UTC(2026, 0, 2, 0, 0, 0)))),
        0o600,
      );

      // 多轮 init 与首写并发：每轮都必须收敛为 true、无告警、模式正确。
      for (let round = 0; round < 10; round += 1) {
        const base = await makeBase();
        const roundRoot = join(base, "data");
        await mkdir(roundRoot);
        await chmod(roundRoot, 0o755);
        const privateRoot = eventsDirOf(roundRoot);
        /** @type {string[]} */
        const roundWarnings = [];
        const roundLogger = {
          warn(/** @type {string} */ message) {
            roundWarnings.push(String(message));
          },
        };
        const roundResults = await Promise.all([
          initializePrivateStorage(roundRoot, roundLogger),
          initializePrivateStorage(roundRoot, roundLogger),
          ...Array.from({ length: 10 }, (_item, index) =>
            appendPrivateJsonLine(privateRoot, join(privateRoot, `race-${index}.jsonl`), {
              index,
            }),
          ),
          ...Array.from({ length: 5 }, (_item, index) =>
            writePrivateJsonAtomic(privateRoot, join(privateRoot, `race-${index}.json`), {
              index,
            }),
          ),
          saveSettings({ home: roundRoot, patch: { enabled: false }, logger: roundLogger }),
        ]);
        assert.equal(roundResults[0], true, `round ${round} init 必须收敛为 true`);
        assert.equal(roundResults[1], true);
        assert.deepEqual(roundWarnings, [], `round ${round} 不应告警`);
        assert.equal(await modeOf(privateRoot), 0o700);
        assert.equal(await modeOf(roundRoot), 0o755);
        assert.equal(await modeOf(settingsPath(roundRoot)), 0o600);
        for (let index = 0; index < 10; index += 1) {
          const file = join(privateRoot, `race-${index}.jsonl`);
          assert.equal(await modeOf(file), 0o600);
          assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { index });
        }
        for (let index = 0; index < 5; index += 1) {
          const file = join(privateRoot, `race-${index}.json`);
          assert.equal(await modeOf(file), 0o600);
          assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { index });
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
      const outsideDir = join(base, "outside");
      await mkdir(outsideDir);
      await chmod(outsideDir, 0o755);
      const root = eventsDirOf(dataRoot);
      await symlink(outsideDir, root, "dir");
      await assert.rejects(ensurePrivateDir(root, root, { lstat: staleOnce(root) }), (error) =>
        isStorageError(error, "next-step-storage-symlink"),
      );
      assert.equal(await isSymlink(root), true, "符号链接根不被替换/不跟随");
      assert.equal(await modeOf(outsideDir), 0o755);
      assert.deepEqual(await readdir(outsideDir), []);
      assert.equal(await modeOf(dataRoot), 0o755);

      const fileBase = await makeDataRoot();
      const fileRoot = eventsDirOf(fileBase.dataRoot);
      await writeMode(fileRoot, "not a directory\n", 0o644);
      await assert.rejects(
        ensurePrivateDir(fileRoot, fileRoot, { lstat: staleOnce(fileRoot) }),
        (error) => isStorageError(error, "next-step-storage-not-directory"),
      );
      assert.equal(await modeOf(fileRoot), 0o644);
      assert.equal(await readFile(fileRoot, "utf8"), "not a directory\n");
      assert.equal(await modeOf(fileBase.dataRoot), 0o755);

      const nestedBase = await makeDataRoot();
      const nestedRoot = eventsDirOf(nestedBase.dataRoot);
      await ensurePrivateDir(nestedRoot, nestedRoot);
      const nestedOutside = join(nestedBase.base, "nested-outside");
      await mkdir(nestedOutside);
      await chmod(nestedOutside, 0o755);
      const linkSegment = join(nestedRoot, "segment-link");
      await symlink(nestedOutside, linkSegment, "dir");
      await assert.rejects(
        ensurePrivateDir(nestedRoot, linkSegment, { lstat: staleOnce(linkSegment) }),
        (error) => isStorageError(error, "next-step-storage-symlink"),
      );
      assert.equal(await isSymlink(linkSegment), true);
      assert.equal(await modeOf(nestedOutside), 0o755);
      assert.deepEqual(await readdir(nestedOutside), []);
      assert.equal(await modeOf(nestedRoot), 0o700);

      const fileSegment = join(nestedRoot, "segment-file");
      await writeMode(fileSegment, "keep segment\n", 0o644);
      await assert.rejects(
        ensurePrivateDir(nestedRoot, fileSegment, { lstat: staleOnce(fileSegment) }),
        (error) => isStorageError(error, "next-step-storage-not-directory"),
      );
      assert.equal(await modeOf(fileSegment), 0o644);
      assert.equal(await readFile(fileSegment, "utf8"), "keep segment\n");
      assert.equal(await modeOf(nestedRoot), 0o700);
    }),
);

test(
  "readAllEventsText：省略 io 走私有读守卫（缺失空串、符号链接拒绝）；传入 io 保留既有 fake 契约",
  POSIX_TEST,
  async () =>
    withUmask022(async () => {
      const { base, dataRoot } = await makeDataRoot();
      assert.equal(await readAllEventsText(dataRoot), "");
      const root = eventsDirOf(dataRoot);
      await ensurePrivateDir(root, root);
      const outside = join(base, "outside-events.jsonl");
      await writeMode(outside, "outside events\n", 0o644);
      await symlink(outside, eventsPathOf(dataRoot), "file");
      await assert.rejects(readAllEventsText(dataRoot), (error) =>
        isStorageError(error, "next-step-storage-symlink"),
      );
      const text = await readAllEventsText(dataRoot, {
        readFile: async (path) => `fake:${path}`,
      });
      assert.equal(
        text,
        `fake:${eventsPathOf(dataRoot)}.1\nfake:${eventsPathOf(dataRoot)}`,
        "注入端口保持既有路径顺序与拼接语义（不经过私有读守卫）",
      );
      assert.equal(await readFile(outside, "utf8"), "outside events\n");
      assert.equal(await modeOf(outside), 0o644);
    }),
);

test("service 激活接线与模块守卫：构造期触发初始化，所有私有读写经 private-storage", async () => {
  // service.js 依赖宿主包（@deepseek-ai/dsh-session 等），单测环境导入不了；这里用仓库既有
  // 源码守卫确认唯一接线点与无裸 fs 读写，真正行为由上面的 helper / 真实模块回归覆盖。
  const serviceSource = await readFile(new URL("../lib/service.js", import.meta.url), "utf8");
  const serviceCode = serviceSource.replace(/\/\/[^\n]*/gu, "").replace(/\/\*[\s\S]*?\*\//gu, "");
  assert.match(
    serviceCode,
    /import \{ initializePrivateStorage \} from "\.\/private-storage\.js";/u,
    "service.js 必须接入私有存储初始化",
  );
  const dataRootAt = serviceCode.indexOf("this.dataRoot = resolveDataRoot(this.config);");
  const initAt = serviceCode.indexOf(
    "this.privateStorageReady = initializePrivateStorage(this.dataRoot, this.logger);",
  );
  assert.ok(dataRootAt >= 0, "构造器必须解析 this.dataRoot");
  assert.ok(initAt > dataRootAt, "初始化必须在 dataRoot 解析后立即触发（激活即触发）");
  for (const after of [
    "this.installProjection();",
    "this.installListener();",
    "this.installFollowupSweep();",
  ]) {
    assert.ok(serviceCode.indexOf(after) > initAt, `${after} 必须在初始化之后（不阻断注册）`);
  }
  assert.equal(
    /from "node:fs\/promises"/u.test(serviceCode),
    false,
    "service.js 不应再直接 import node:fs/promises",
  );
  assert.match(serviceCode, /readAllEventsText\(this\.dataRoot\)/u);
  assert.equal(
    serviceCode.includes("readAllEventsText(this.dataRoot, { readFile })"),
    false,
    "report() 必须走默认私有读守卫，而不是传裸 readFile",
  );

  const eventsSource = await readFile(new URL("../lib/events.js", import.meta.url), "utf8");
  assert.equal(/from "node:fs\/promises"/u.test(eventsSource), false, "events.js 不再裸读写");
  for (const symbol of ["appendPrivateJsonLine", "readPrivateFile", "statPrivateFile"]) {
    assert.ok(eventsSource.includes(symbol), `events.js 必须使用 ${symbol}`);
  }
  assert.ok(
    eventsSource.includes("serialize: false"),
    "events chain 内不得再入 serializeByPath 队列",
  );

  const reportSource = await readFile(new URL("../lib/report.js", import.meta.url), "utf8");
  assert.equal(/from "node:fs\/promises"/u.test(reportSource), false, "report.js 不再裸读写");
  for (const symbol of [
    "ensurePrivateDir",
    "writePrivateFileAtomic",
    "listPrivateRegularFiles",
    "removePrivateFileIfRegular",
    "isReportFileName",
  ]) {
    assert.ok(reportSource.includes(symbol), `report.js 必须使用 ${symbol}`);
  }

  const settingsSource = await readFile(new URL("../lib/settings.js", import.meta.url), "utf8");
  assert.equal(/from "node:fs\/promises"/u.test(settingsSource), false, "settings.js 不再裸读写");
  for (const symbol of ["readPrivateSettingsFile", "writePrivateSettingsJsonAtomic"]) {
    assert.ok(settingsSource.includes(symbol), `settings.js 必须使用 ${symbol}`);
  }
  assert.equal(
    settingsSource.includes("writeJsonAtomic"),
    false,
    "settings 外层 serializeByPath 已排队，原子写 helper 不得再嵌套同路径队列",
  );

  const privateStorageSource = await readFile(
    new URL("../lib/private-storage.js", import.meta.url),
    "utf8",
  );
  assert.equal(
    /from "\.\/events\.js"/u.test(privateStorageSource),
    false,
    "private-storage.js 不得反向 import events.js（避免循环依赖）",
  );
});
