// @ts-check
// POSIX 权限回归：btw 私有目录 0700、设置/历史新文件 0600、旧 0755/0644 迁移、符号链接 fail-closed。
import assert from "node:assert/strict";
import {
  chmod,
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
import { test } from "node:test";

import { appendRecord, listRecent, readRecords } from "../lib/history.js";
import { btwRoot, historyFile } from "../lib/paths.js";
import {
  BtwStorageError,
  initializePrivateStorage,
  writePrivateFileAtomic,
} from "../lib/private-storage.js";
import { loadSettings, saveSettings, settingsPath } from "../lib/settings.js";

const SKIP_POSIX = process.platform === "win32" ? "POSIX permission bits only" : false;

/** @param {string} target */
async function modeOf(target) {
  return (await stat(target)).mode & 0o777;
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
 * 建一个 0755 的公共 dataRoot（用于断言插件不收紧公共目录）。
 * @param {string} prefix
 * @returns {Promise<{ root: string, dataRoot: string }>}
 */
async function makeDataRoot(prefix) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const dataRoot = join(root, "data");
  await mkdir(dataRoot);
  await chmod(dataRoot, 0o755);
  return { root, dataRoot };
}

/** @param {unknown} error @param {string} code */
function isStorageError(error, code) {
  return error instanceof BtwStorageError && error.code === code;
}

test(
  "新写入：btw 目录 0700、settings/history 文件 0600，公共 dataRoot 与其它文件不动",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const { root, dataRoot } = await makeDataRoot("btw-perm-new-");
      try {
        const siblingDir = join(root, "other");
        await mkdir(siblingDir);
        await chmod(siblingDir, 0o755);
        const siblingFile = join(root, "other.txt");
        await writeFile(siblingFile, "keep\n");
        await chmod(siblingFile, 0o644);

        assert.equal(await initializePrivateStorage(dataRoot), true);
        const privateRoot = btwRoot(dataRoot);
        assert.equal(await modeOf(privateRoot), 0o700);
        assert.equal(await modeOf(dataRoot), 0o755, "公共 dataRoot 不能被收紧");

        const saved = await saveSettings(dataRoot, {
          allowedTools: ["read"],
          historyLimit: 7,
          echoAnswer: false,
        });
        assert.deepEqual(saved.allowedTools, ["read"]);
        assert.equal(await modeOf(settingsPath(dataRoot)), 0o600);
        assert.deepEqual((await loadSettings(dataRoot)).allowedTools, ["read"]);

        const file = historyFile(dataRoot, "session-1");
        assert.ok(file !== undefined);
        const records = await appendRecord(
          file,
          { id: "r1", question: "q1", answer: "a1" },
          50,
          privateRoot,
        );
        assert.equal(records.length, 1);
        assert.equal(await modeOf(file), 0o600);
        await appendRecord(file, { id: "r2", question: "q2", answer: "a2" }, 50, privateRoot);
        assert.equal(await modeOf(file), 0o600);
        assert.deepEqual(
          (await readRecords(file)).map((record) => record.id),
          ["r1", "r2"],
        );
        assert.deepEqual(
          (await listRecent(file, 1)).map((record) => record.id),
          ["r2"],
        );

        assert.equal(await modeOf(siblingDir), 0o755);
        assert.equal(await modeOf(siblingFile), 0o644);
        assert.equal(await readFile(siblingFile, "utf8"), "keep\n");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);

test(
  "迁移：既有 0755 目录与 0644 settings/history 收紧为 0700/0600 且内容完整保留",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const { root, dataRoot } = await makeDataRoot("btw-perm-legacy-");
      try {
        const privateRoot = btwRoot(dataRoot);
        await mkdir(privateRoot);
        await chmod(privateRoot, 0o755);
        const settingsOld = `${JSON.stringify(
          {
            schemaVersion: 1,
            allowedTools: ["read"],
            historyLimit: 9,
            echoAnswer: false,
            boundedContext: true,
          },
          null,
          2,
        )}\n`;
        const historyOld = `${JSON.stringify({ id: "r1", question: "q1", answer: "a1" })}\n${JSON.stringify(
          { id: "r2", question: "q2", answer: "a2" },
        )}\n`;
        const settings = settingsPath(dataRoot);
        const history = historyFile(dataRoot, "session-1");
        assert.ok(history !== undefined);
        await writeFile(settings, settingsOld);
        await writeFile(history, historyOld);
        await chmod(settings, 0o644);
        await chmod(history, 0o644);

        assert.equal(await initializePrivateStorage(dataRoot), true);
        assert.equal(await modeOf(privateRoot), 0o700);
        assert.equal(await modeOf(settings), 0o600);
        assert.equal(await modeOf(history), 0o600);
        assert.equal(await readFile(settings, "utf8"), settingsOld, "迁移只 chmod，不改内容");
        assert.equal(await readFile(history, "utf8"), historyOld, "迁移只 chmod，不改内容");
        assert.equal(await modeOf(dataRoot), 0o755);

        const loaded = await loadSettings(dataRoot);
        assert.deepEqual(loaded.allowedTools, ["read"]);
        assert.equal(loaded.historyLimit, 9);
        assert.equal(loaded.echoAnswer, false);
        assert.equal(loaded.boundedContext, true);
        assert.deepEqual(
          (await readRecords(history)).map((record) => record.id),
          ["r1", "r2"],
        );

        // 再次初始化保持幂等。
        assert.equal(await initializePrivateStorage(dataRoot), true);
        assert.equal(await readFile(settings, "utf8"), settingsOld);
        assert.equal(await readFile(history, "utf8"), historyOld);

        // 旧的 0644 文件在后续保存/追加时仍保持 0600，且原有功能不回退。
        await saveSettings(dataRoot, { historyLimit: 5 });
        assert.equal(await modeOf(settings), 0o600);
        const merged = await loadSettings(dataRoot);
        assert.equal(merged.historyLimit, 5);
        assert.deepEqual(merged.allowedTools, ["read"]);
        await appendRecord(history, { id: "r3", question: "q3", answer: "a3" }, 5, privateRoot);
        assert.equal(await modeOf(history), 0o600);
        assert.deepEqual(
          (await readRecords(history)).map((record) => record.id),
          ["r1", "r2", "r3"],
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);

test(
  "符号链接：btw 根目录是指向外部目录的链接时拒绝，且不修改目标",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const { root, dataRoot } = await makeDataRoot("btw-perm-root-link-");
      try {
        const outside = join(root, "outside");
        await mkdir(outside);
        await chmod(outside, 0o755);
        await symlink(outside, btwRoot(dataRoot), "dir");

        /** @type {string[]} */
        const warnings = [];
        const ok = await initializePrivateStorage(dataRoot, {
          logger: {
            warn(message) {
              warnings.push(String(message));
            },
          },
        });
        assert.equal(ok, false);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /refusing symlinked private storage directory/u);
        assert.equal(await modeOf(outside), 0o755);
        assert.deepEqual(await readdir(outside), []);

        await assert.rejects(saveSettings(dataRoot, { historyLimit: 4 }), (error) =>
          isStorageError(error, "btw-storage-symlink"),
        );
        const history = historyFile(dataRoot, "session-1");
        assert.ok(history !== undefined);
        await assert.rejects(appendRecord(history, { id: "x" }, 50, btwRoot(dataRoot)), (error) =>
          isStorageError(error, "btw-storage-symlink"),
        );
        assert.equal(await modeOf(outside), 0o755);
        assert.deepEqual(await readdir(outside), []);

        // 日志钩子自己抛错也不能让初始化变成未处理 rejection。
        const failed = await initializePrivateStorage(dataRoot, {
          logger: {
            warn() {
              throw new Error("logger down");
            },
          },
        });
        assert.equal(failed, false);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);

test(
  "符号链接：settings / history 文件链接到外部文件时拒绝，不跟随读写也不改目标",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const { root, dataRoot } = await makeDataRoot("btw-perm-file-link-");
      try {
        const privateRoot = btwRoot(dataRoot);
        await mkdir(privateRoot);
        await chmod(privateRoot, 0o755);
        const outside = join(root, "outside");
        await mkdir(outside);
        await chmod(outside, 0o755);
        const settingsTarget = join(outside, "settings.json");
        const historyTarget = join(outside, "s1.jsonl");
        const settingsContent = `${JSON.stringify({ historyLimit: 3, echoAnswer: false })}\n`;
        const historyContent = `${JSON.stringify({ id: "outside" })}\n`;
        await writeFile(settingsTarget, settingsContent);
        await writeFile(historyTarget, historyContent);
        await chmod(settingsTarget, 0o644);
        await chmod(historyTarget, 0o644);
        await symlink(settingsTarget, settingsPath(dataRoot), "file");
        const history = historyFile(dataRoot, "s1");
        assert.ok(history !== undefined);
        await symlink(historyTarget, history, "file");

        /** @type {string[]} */
        const warnings = [];
        const ok = await initializePrivateStorage(dataRoot, {
          logger: {
            warn(message) {
              warnings.push(String(message));
            },
          },
        });
        assert.equal(ok, false);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /refusing symlinked private storage/u);

        // 读取不跟随链接；保存/追加拒绝。
        assert.deepEqual((await loadSettings(dataRoot)).allowedTools, []);
        assert.equal((await loadSettings(dataRoot)).historyLimit, 50);
        await assert.rejects(readRecords(history), (error) =>
          isStorageError(error, "btw-storage-symlink"),
        );
        await assert.rejects(saveSettings(dataRoot, { historyLimit: 4 }), (error) =>
          isStorageError(error, "btw-storage-symlink"),
        );
        await assert.rejects(appendRecord(history, { id: "new" }, 50, privateRoot), (error) =>
          isStorageError(error, "btw-storage-symlink"),
        );

        assert.equal(await readFile(settingsTarget, "utf8"), settingsContent);
        assert.equal(await readFile(historyTarget, "utf8"), historyContent);
        assert.equal(await modeOf(settingsTarget), 0o644);
        assert.equal(await modeOf(historyTarget), 0o644);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);

test(
  "符号链接与越界：私有子目录链接被拒绝，写到 btw 根之外 fail-closed",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const { root, dataRoot } = await makeDataRoot("btw-perm-subdir-link-");
      try {
        const privateRoot = btwRoot(dataRoot);
        await mkdir(privateRoot);
        await chmod(privateRoot, 0o755);
        const outside = join(root, "outside");
        await mkdir(outside);
        await chmod(outside, 0o755);
        await symlink(outside, join(privateRoot, "nested"), "dir");

        /** @type {string[]} */
        const warnings = [];
        const ok = await initializePrivateStorage(dataRoot, {
          logger: {
            warn(message) {
              warnings.push(String(message));
            },
          },
        });
        assert.equal(ok, false);
        assert.match(warnings[0] ?? "", /refusing symlinked private storage entry/u);
        assert.equal(await modeOf(outside), 0o755);
        assert.deepEqual(await readdir(outside), []);

        await assert.rejects(
          writePrivateFileAtomic(privateRoot, join(privateRoot, "nested", "s.jsonl"), "x"),
          (error) => isStorageError(error, "btw-storage-symlink"),
        );
        assert.equal(await modeOf(outside), 0o755);
        assert.deepEqual(await readdir(outside), []);

        await assert.rejects(
          writePrivateFileAtomic(privateRoot, join(dataRoot, "escaped.jsonl"), "x"),
          (error) => isStorageError(error, "btw-storage-outside-root"),
        );
        assert.equal(await modeOf(dataRoot), 0o755);
        assert.deepEqual((await readdir(dataRoot)).sort(), ["btw"]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);

test("service 激活接线：构造期调用 initializePrivateStorage，失败只 warn 不阻断", async () => {
  const source = await readFile(new URL("../lib/service.js", import.meta.url), "utf8");
  assert.match(
    source,
    /import \{ initializePrivateStorage \} from "\.\/private-storage\.js";/u,
    "service.js 必须接入私有存储初始化",
  );
  assert.ok(
    source.includes("void initializePrivateStorage(this.dataRoot, { logger: this.logger });"),
    "构造期不 await 初始化（失败已在初始化函数内 warn），避免阻断宿主或产生未处理 rejection",
  );
});

test("handle 写入历史时显式传入插件私有根（不把任意父目录当信任边界）", async () => {
  const source = await readFile(new URL("../lib/handle.js", import.meta.url), "utf8");
  assert.ok(
    source.includes("appendRecord(file, record, historyLimit, btwRoot(deps.dataRoot))"),
    "handle.js 必须把 btwRoot(dataRoot) 作为私有根传给 appendRecord",
  );
});
