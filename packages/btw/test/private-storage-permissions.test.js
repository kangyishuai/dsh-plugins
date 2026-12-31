// @ts-check
// POSIX 权限回归：btw 私有目录 0700、设置/历史新文件 0600、旧 0755/0644 迁移、符号链接 fail-closed。
import assert from "node:assert/strict";
import {
  chmod,
  link,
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

import { createCommandHandler } from "../lib/handle.js";
import { appendRecord, lastRecord, listRecent, readRecords } from "../lib/history.js";
import { FALLBACK } from "../lib/messages.js";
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
          (await readRecords(file, privateRoot)).map((record) => record.id),
          ["r1", "r2"],
        );
        assert.deepEqual(
          (await listRecent(file, 1, privateRoot)).map((record) => record.id),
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
          (await readRecords(history, privateRoot)).map((record) => record.id),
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
          (await readRecords(history, privateRoot)).map((record) => record.id),
          ["r1", "r2", "r3"],
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);

test(
  "迁移范围：只收紧已知私有文件；硬链接、.DS_Store、用户文件与目录不动",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const { root, dataRoot } = await makeDataRoot("btw-perm-scope-");
      try {
        const privateRoot = btwRoot(dataRoot);
        await mkdir(privateRoot);
        await chmod(privateRoot, 0o755);
        const history = historyFile(dataRoot, "s1");
        assert.ok(history !== undefined);
        await writeFile(history, '{"id":"known"}\n');
        await chmod(history, 0o644);

        const dsStore = join(privateRoot, ".DS_Store");
        await writeFile(dsStore, "mac metadata\n");
        await chmod(dsStore, 0o644);
        const notes = join(privateRoot, "user-notes.txt");
        await writeFile(notes, "user\n");
        await chmod(notes, 0o644);
        const miscDir = join(privateRoot, "misc");
        await mkdir(miscDir);
        await chmod(miscDir, 0o755);

        // 已知私有文件名但 nlink > 1：chmod inode 会误伤 btw 目录外的同一 inode。
        const externalSettings = join(root, "external-settings.json");
        await writeFile(externalSettings, '{"historyLimit":3}\n');
        await chmod(externalSettings, 0o644);
        const settings = settingsPath(dataRoot);
        await link(externalSettings, settings);
        const externalHistory = join(root, "external-history.jsonl");
        await writeFile(externalHistory, '{"id":"old"}\n');
        await chmod(externalHistory, 0o644);
        const hardHistory = historyFile(dataRoot, "hard");
        assert.ok(hardHistory !== undefined);
        await link(externalHistory, hardHistory);

        assert.equal(await initializePrivateStorage(dataRoot), true);
        assert.equal(await modeOf(privateRoot), 0o700);
        assert.equal(await modeOf(history), 0o600, "普通已知历史文件要迁移");
        assert.equal(await readFile(history, "utf8"), '{"id":"known"}\n');
        assert.equal(await modeOf(dsStore), 0o644, ".DS_Store 不属于迁移范围");
        assert.equal(await modeOf(notes), 0o644, "用户误放文件不属于迁移范围");
        assert.equal(await modeOf(miscDir), 0o755, "无关子目录不被递归 chmod");
        assert.equal(await modeOf(settings), 0o644, "硬链接不 chmod");
        assert.equal(await modeOf(externalSettings), 0o644);
        assert.equal(await modeOf(hardHistory), 0o644);
        assert.equal(await modeOf(externalHistory), 0o644);

        // 之后的写入用原子替换断开硬链接，新文件 0600，外部链接仍是旧的 0644 内容。
        await appendRecord(hardHistory, { id: "new" }, 50, privateRoot);
        assert.equal(await modeOf(hardHistory), 0o600);
        assert.equal(await modeOf(externalHistory), 0o644);
        assert.equal(await readFile(externalHistory, "utf8"), '{"id":"old"}\n');
        assert.deepEqual(
          (await readRecords(hardHistory, privateRoot)).map((record) => record.id),
          ["old", "new"],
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
        // 异步拒绝的 logger.warn 也不能留下 unhandledRejection。
        let unhandled = 0;
        const onUnhandled = () => {
          unhandled += 1;
        };
        process.on("unhandledRejection", onUnhandled);
        try {
          const asyncFailed = await initializePrivateStorage(dataRoot, {
            logger: {
              async warn() {
                throw new Error("async logger down");
              },
            },
          });
          await new Promise((resolve) => setImmediate(resolve));
          assert.equal(asyncFailed, false);
          assert.equal(unhandled, 0);
        } finally {
          process.off("unhandledRejection", onUnhandled);
        }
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
        await assert.rejects(readRecords(history, privateRoot), (error) =>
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
  const code = source.replace(/\/\/[^\n]*/gu, "").replace(/\/\*[\s\S]*?\*\//gu, "");
  assert.match(
    code,
    /import \{ initializePrivateStorage \} from "\.\/private-storage\.js";/u,
    "service.js 必须接入私有存储初始化",
  );
  assert.ok(
    code.includes("void initializePrivateStorage(this.dataRoot, { logger: this.logger });"),
    "构造期不 await 初始化（失败已在初始化函数内 warn），避免阻断宿主或产生未处理 rejection",
  );
});

test(
  "history API 缺少显式 root 时拒绝读写，不收紧任意父目录",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const root = await mkdtemp(join(tmpdir(), "btw-perm-root-required-"));
      try {
        await chmod(root, 0o755);
        const file = join(root, "s.jsonl");
        await assert.rejects(appendRecord(file, { id: "x" }), (error) =>
          isStorageError(error, "btw-storage-root-required"),
        );
        await assert.rejects(readRecords(file), (error) =>
          isStorageError(error, "btw-storage-root-required"),
        );
        await assert.rejects(listRecent(file, 5), (error) =>
          isStorageError(error, "btw-storage-root-required"),
        );
        await assert.rejects(lastRecord(file), (error) =>
          isStorageError(error, "btw-storage-root-required"),
        );
        assert.equal(await modeOf(root), 0o755, "缺 root 时绝不能把任意父目录 chmod 为 0700");
        assert.deepEqual(await readdir(root), [], "缺 root 时不应写入任何文件");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);

test(
  "handle 真实命令路径：把 btwRoot(dataRoot) 传给追加历史，写入 0700 目录 / 0600 文件",
  {
    skip: SKIP_POSIX,
  },
  async () =>
    withUmask022(async () => {
      const { root, dataRoot } = await makeDataRoot("btw-perm-handle-");
      try {
        const notices = { begin() {}, done() {}, fail() {} };
        const liveTracker = { begin: () => ({}), attachChild() {}, finish() {} };
        const scoped = {
          subagents: {
            async startActivation() {
              return {
                childId: "child-1",
                result: Promise.resolve({
                  output: [{ type: "text", text: "side answer" }],
                  stopReason: "end_turn",
                }),
              };
            },
          },
          agents: { get: () => undefined },
        };
        const handler = createCommandHandler({
          deps: {
            messages: FALLBACK,
            notices,
            liveTracker,
            followUps: { take: () => undefined },
            configAllowedTools: new Set(),
            scoped,
            dataRoot,
            usageBySession: new Map(),
            observeAgentCreated: undefined,
            logger: { warn() {} },
            withCostHint: (/** @type {string} */ text) => text,
            pressureOf: () => ({}),
            formatReopen: (/** @type {any} */ record) => String(record?.answer ?? ""),
            formatAnswer: (/** @type {any} */ record) => String(record?.answer ?? ""),
          },
        });
        const result = await handler({
          agent: { id: "session-handle" },
          rawInput: "what is this?",
          signal: undefined,
        });
        assert.equal(result.kind, "success");
        assert.equal(result.text, "side answer");

        const privateRoot = btwRoot(dataRoot);
        assert.equal(await modeOf(privateRoot), 0o700);
        assert.equal(await modeOf(dataRoot), 0o755);
        const file = historyFile(dataRoot, "session-handle");
        assert.ok(file !== undefined);
        assert.equal(await modeOf(file), 0o600);
        const records = await readRecords(file, privateRoot);
        assert.equal(records.length, 1);
        assert.equal(records[0].question, "what is this?");
        assert.equal(records[0].answer, "side answer");
        assert.equal(records[0].status, "done");
        assert.equal(records[0].childSessionId, "child-1");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
);
