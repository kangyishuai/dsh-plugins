// @ts-check
// POSIX 权限回归：projects 私有根 0700 / 文件 0600、旧 0755/0644 迁移、符号链接 fail-closed、
// 硬链接跳过（迁移）与写入拒绝、workspace 用户文件不递归 chmod，以及真实业务模块
// （ProjectStore / project-files / memory-store / project-content / project-trash /
// project-deletion / project-template-io）在临时目录里的行为。不触碰真实 ~/.dsh。
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { instructionsPath, memoryIndexPath } from "../lib/memory-layout.js";
import {
  addFragment,
  forgetMemoryItem,
  listFragmentFiles,
  listFragments,
  readFragment,
} from "../lib/memory-store.js";
import { projectWorkspaceDir } from "../lib/paths.js";
import {
  appendPrivateFileSync,
  assertPrivateDirSync,
  assertPrivateReadableSync,
  createPrivateFileExclusiveSync,
  ensurePrivateDirSync,
  ensureProjectCwdSync,
  ensureProjectWorkspaceDirSync,
  initializePrivateStorage,
  movePrivateEntrySync,
  ProjectsStorageError,
  privateTreeSizeSync,
  readdirPrivateSync,
  readPrivateFileSync,
  removePrivateEntrySync,
  removePrivateFileSync,
  removePrivateRootSync,
  statPrivateFileSync,
  writePrivateFileAtomicSync,
  writePrivateFileSync,
  writePrivateJsonAtomicSync,
} from "../lib/private-storage.js";
import { createProjectContent } from "../lib/project-content.js";
import { createProjectDeletion } from "../lib/project-deletion.js";
import { listMemoryFiles, readProjectFiles } from "../lib/project-files.js";
import { applyManagedTemplateSync, createProjectTemplateSync } from "../lib/project-template-io.js";
import { createProjectTrash } from "../lib/project-trash.js";
import { ProjectStore } from "../lib/store.js";
import { trashDirFor } from "../lib/trash.js";

const SKIP_POSIX = process.platform === "win32" ? "POSIX permission bits only" : false;
const FIXED_TIME = new Date("2026-01-01T00:00:00.000Z");

/** @type {string[]} */
const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** @param {string} prefix @returns {string} */
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

/** @param {string} target @returns {number} */
function modeOf(target) {
  return lstatSync(target).mode & 0o777;
}

/**
 * @param {string} target
 * @param {number} expected
 * @param {string} [label]
 */
function assertMode(target, expected, label = "") {
  assert.equal(
    modeOf(target),
    expected,
    `${label || target} 必须是 0${expected.toString(8)}（实际 0${modeOf(target).toString(8)}）`,
  );
}

/**
 * @param {unknown} error
 * @param {string} code
 */
function isStorageError(error, code) {
  return error instanceof ProjectsStorageError && error.code === code;
}

/**
 * @param {() => unknown} fn
 * @param {string} code
 */
function throwsStorage(fn, code) {
  assert.throws(fn, (error) => isStorageError(error, code), `expected ${code}`);
}

/**
 * 权限断言固定 umask 022；否则 umask 077 会让「漏传 mode」的 0600 用例假通过。
 * @template T
 * @param {() => T | Promise<T>} task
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
 * 临时公共父目录 + 私有根（root 可能尚不存在）。
 * @param {string} prefix
 */
function makeLayout(prefix) {
  const base = tempDir(prefix);
  const parent = join(base, "public");
  mkdirSync(parent);
  chmodSync(parent, 0o755);
  return { base, parent, root: join(parent, "projects") };
}

/**
 * 写一个旧版本 0644 文件，并固定 mtime 供迁移前后比较。
 * @param {string} file
 * @param {string} content
 */
function legacyFile(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  chmodSync(file, 0o644);
  utimesSync(file, FIXED_TIME, FIXED_TIME);
}

/**
 * 一个最小可用的 store 桩：trash/deletion 只需要这些方法。
 * @returns {any}
 */
function makeStubStore() {
  /** @type {Record<string, any>} */
  const projects = {};
  /** @type {{ threads: Record<string, any>, usage: Record<string, any> }} */
  const state = { threads: {}, usage: {} };
  /** @type {any[]} */
  const audit = [];
  return {
    state,
    audit,
    projects,
    getProject(/** @type {string} */ id) {
      return projects[id];
    },
    listProjects() {
      return Object.values(projects);
    },
    restoreProject(/** @type {any} */ input) {
      const id = String(input.project.id);
      if (projects[id]) throw new Error("already exists");
      projects[id] = { ...input.project };
      for (const thread of input.threads ?? []) {
        state.threads[thread.sessionId] = { ...thread, projectId: id };
      }
      if (input.usage) state.usage[id] = input.usage;
      return { project: projects[id], threadCount: (input.threads ?? []).length };
    },
    appendAudit(/** @type {any} */ entry) {
      audit.push(entry);
    },
    save() {},
  };
}

// ---------------------------------------------------------------------------
// 迁移：已知私有路径 0700/0600，内容与 mtime 不变，不递归 chmod workspace 用户文件
// ---------------------------------------------------------------------------
test(
  "迁移：已知根文件/workspaces 容器/项目内容/trash 收紧 0700/0600；内容与 mtime 不变；用户工作文件保持原权限",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { parent, root } = makeLayout("dsh-proj-perm-migrate-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      /** @type {Array<[string, string, number]>} */
      const known = [];
      /** @param {string} file @param {string} content */
      const track = (file, content) => {
        legacyFile(file, content);
        known.push([file, content, statSync(file).mtimeMs]);
      };

      track(join(root, "projects.json"), '{"format":1,"projects":{}}\n');
      track(join(root, "projects.json.corrupt-123"), "corrupt\n");
      track(join(root, "projects.json.tmp"), "old tmp\n");
      track(join(root, "projects.json.1234-1-abcd.tmp"), "atomic tmp\n");

      const workspace = join(root, "workspaces", "prj_ws");
      mkdirSync(workspace, { recursive: true });
      const workspaceScript = join(workspace, "run.sh");
      writeFileSync(workspaceScript, "#!/bin/sh\necho ok\n");
      chmodSync(workspaceScript, 0o755);
      const workspaceNote = join(workspace, "notes.txt");
      writeFileSync(workspaceNote, "user notes\n");
      chmodSync(workspaceNote, 0o644);

      const project = join(root, "prj_abc");
      mkdirSync(join(project, "custom"), { recursive: true });
      track(join(project, "instructions.md"), "# rules\n");
      track(join(project, "AGENTS.md"), "agents\n");
      track(join(project, "memory", "MEMORY.md"), "- memory\n");
      track(join(project, "memory", "fragments", "note.md"), "fragment\n");
      const customFile = join(project, "custom", "keep.txt");
      writeFileSync(customFile, "keep\n");
      chmodSync(customFile, 0o644);

      const trash = join(root, "trash");
      const entry = join(trash, "prj_abc-2026-12-31T00-00-00-000Z");
      mkdirSync(join(entry, "content", "memory", "fragments"), { recursive: true });
      mkdirSync(join(entry, "workspace"), { recursive: true });
      track(join(entry, "manifest.json"), '{"format":1}\n');
      track(join(entry, "content", "instructions.md"), "restored rules\n");
      track(join(entry, "content", "AGENTS.md"), "restored agents\n");
      track(join(entry, "content", "memory", "MEMORY.md"), "- restored\n");
      track(join(entry, "content", "memory", "fragments", "r.md"), "restored fragment\n");
      const trashScript = join(entry, "workspace", "run.sh");
      writeFileSync(trashScript, "#!/bin/sh\n");
      chmodSync(trashScript, 0o755);
      const trashNote = join(entry, "workspace", "data.txt");
      writeFileSync(trashNote, "data\n");
      chmodSync(trashNote, 0o644);
      track(join(trash, "purge-2026-12-31T00-00-00-000Z.md"), "# purge\n");

      assert.equal(initializePrivateStorage(root), true);

      assertMode(root, 0o700, "私有根");
      assertMode(parent, 0o755, "公共父目录");
      assertMode(join(root, "workspaces"), 0o700);
      assertMode(workspace, 0o700, "无目录 workspace 容器");
      assertMode(workspaceScript, 0o755, "workspace 内用户脚本不可被 chmod");
      assertMode(workspaceNote, 0o644, "workspace 内用户文件不可被 chmod");
      assertMode(project, 0o700);
      assertMode(join(project, "memory"), 0o700);
      assertMode(join(project, "memory", "fragments"), 0o700);
      assertMode(join(project, "custom"), 0o755, "未知子目录不递归 chmod");
      assertMode(customFile, 0o644, "未知子文件不 chmod");
      assertMode(trash, 0o700);
      assertMode(entry, 0o700);
      assertMode(join(entry, "content"), 0o700);
      assertMode(join(entry, "content", "memory"), 0o700);
      assertMode(join(entry, "content", "memory", "fragments"), 0o700);
      assertMode(join(entry, "workspace"), 0o700, "trash workspace 只收紧容器");
      assertMode(trashScript, 0o755, "trash workspace 内用户脚本不可被 chmod");
      assertMode(trashNote, 0o644, "trash workspace 内用户文件不可被 chmod");

      for (const [file, content, mtime] of known) {
        assert.equal(modeOf(file), 0o600, `已知文件应迁移为 0600：${file}`);
        assert.equal(readFileSync(file, "utf8"), content, `迁移只改权限，不改内容：${file}`);
        assert.equal(statSync(file).mtimeMs, mtime, `迁移不改 mtime：${file}`);
      }

      // 再次初始化幂等：内容/mtime 仍不变。
      assert.equal(initializePrivateStorage(root), true);
      for (const [file, content, mtime] of known) {
        assert.equal(readFileSync(file, "utf8"), content);
        assert.equal(statSync(file).mtimeMs, mtime);
      }
      assertMode(workspaceScript, 0o755);
    }),
);

// ---------------------------------------------------------------------------
// 迁移：未知顶层/未知条目/未知 symlink/硬链接不触碰；父目录不收紧
// ---------------------------------------------------------------------------
test(
  "迁移：未知顶层（briefs 模拟）/未知条目/未知 symlink/硬链接保持原样，不跟随也不 chmod 目标",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, parent, root } = makeLayout("dsh-proj-perm-unknown-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const victim = join(outside, "victim.txt");
      writeFileSync(victim, "victim\n");
      chmodSync(victim, 0o644);

      // 未知顶层：briefs 目录（仓库无代码引用，必须保留）、未知文件、未知符号链接。
      const briefs = join(root, "briefs");
      mkdirSync(briefs);
      chmodSync(briefs, 0o755);
      const daily = join(briefs, "2026-12-30.md");
      writeFileSync(daily, "# daily\n");
      chmodSync(daily, 0o644);
      const unknownRootFile = join(root, "keep.txt");
      writeFileSync(unknownRootFile, "keep\n");
      chmodSync(unknownRootFile, 0o644);
      symlinkSync(outside, join(root, "briefs-link"), "dir");

      // workspaces：安全 key 的真实目录收紧；未知名字/symlink/普通文件不动。
      const workspaces = join(root, "workspaces");
      mkdirSync(workspaces);
      chmodSync(workspaces, 0o755);
      const safeWorkspace = join(workspaces, "prj_safe");
      mkdirSync(safeWorkspace);
      chmodSync(safeWorkspace, 0o755);
      const safeFile = join(safeWorkspace, "tool.sh");
      writeFileSync(safeFile, "#!/bin/sh\n");
      chmodSync(safeFile, 0o755);
      const weirdKey = join(workspaces, "not a key!");
      mkdirSync(weirdKey);
      chmodSync(weirdKey, 0o755);
      const weirdFile = join(weirdKey, "file.txt");
      writeFileSync(weirdFile, "weird\n");
      chmodSync(weirdFile, 0o644);
      symlinkSync(outside, join(workspaces, "prj_linked"), "dir");
      const plainWorkspaceFile = join(workspaces, "prj_plain.txt");
      writeFileSync(plainWorkspaceFile, "plain\n");
      chmodSync(plainWorkspaceFile, 0o644);

      // 项目内容：已知 instructions 收紧；未知子项/未知 symlink 不触碰；硬链接文件跳过。
      const project = join(root, "prj_unknown");
      mkdirSync(join(project, "custom", "nested"), { recursive: true });
      mkdirSync(join(project, "memory"), { recursive: true });
      legacyFile(join(project, "instructions.md"), "# known\n");
      const customDir = join(project, "custom");
      chmodSync(customDir, 0o755);
      const customFile = join(project, "custom", "nested", "keep.txt");
      writeFileSync(customFile, "keep\n");
      chmodSync(customFile, 0o644);
      symlinkSync(outside, join(project, "unknown-link"), "dir");
      const hardExternal = join(outside, "hard-memory.md");
      writeFileSync(hardExternal, "hard memory\n");
      chmodSync(hardExternal, 0o644);
      const hardMemory = join(project, "memory", "MEMORY.md");
      linkSync(hardExternal, hardMemory);
      assert.equal(lstatSync(hardMemory).nlink, 2);

      // 根级已知文件硬链接：迁移必须跳过（否则 chmod 会改到外部 inode）。
      const hardRootExternal = join(base, "hard-root.txt");
      writeFileSync(hardRootExternal, "hard root\n");
      chmodSync(hardRootExternal, 0o644);
      linkSync(hardRootExternal, join(root, "projects.json.corrupt-hard"));

      // trash：未知条目目录/文件不触碰；只识别真实条目目录。
      const trash = join(root, "trash");
      mkdirSync(trash);
      chmodSync(trash, 0o755);
      const unknownEntry = join(trash, "notes");
      mkdirSync(unknownEntry);
      chmodSync(unknownEntry, 0o755);
      const unknownEntryFile = join(unknownEntry, "a.txt");
      writeFileSync(unknownEntryFile, "a\n");
      chmodSync(unknownEntryFile, 0o644);
      const unknownTrashFile = join(trash, "keep.txt");
      writeFileSync(unknownTrashFile, "keep\n");
      chmodSync(unknownTrashFile, 0o644);

      assert.equal(initializePrivateStorage(root), true);

      assertMode(root, 0o700);
      assertMode(parent, 0o755, "公共父目录不收紧");
      assertMode(outside, 0o755, "外部目录不触碰");
      assertMode(victim, 0o644);
      assertMode(briefs, 0o755, "未知 briefs/ 不递归 chmod");
      assertMode(daily, 0o644);
      assert.equal(readFileSync(daily, "utf8"), "# daily\n");
      assertMode(unknownRootFile, 0o644);
      assert.equal(lstatSync(join(root, "briefs-link")).isSymbolicLink(), true);
      assertMode(workspaces, 0o700);
      assertMode(safeWorkspace, 0o700);
      assertMode(safeFile, 0o755, "workspace 内容不递归 chmod");
      assertMode(weirdKey, 0o755, "非安全 key 的目录不触碰");
      assertMode(weirdFile, 0o644);
      assert.equal(lstatSync(join(workspaces, "prj_linked")).isSymbolicLink(), true);
      assertMode(plainWorkspaceFile, 0o644);
      assertMode(project, 0o700);
      assertMode(join(project, "instructions.md"), 0o600);
      assertMode(customDir, 0o755);
      assertMode(customFile, 0o644);
      assert.equal(lstatSync(join(project, "unknown-link")).isSymbolicLink(), true);
      assertMode(hardMemory, 0o644, "硬链接跳过迁移");
      assert.equal(lstatSync(hardMemory).nlink, 2);
      assertMode(hardExternal, 0o644);
      assert.equal(modeOf(join(root, "projects.json.corrupt-hard")), 0o644);
      assertMode(hardRootExternal, 0o644);
      assertMode(trash, 0o700);
      assertMode(unknownEntry, 0o755);
      assertMode(unknownEntryFile, 0o644);
      assertMode(unknownTrashFile, 0o644);
      assertMode(join(workspaces, "prj_plain.txt"), 0o644);
      assert.deepEqual(readdirSync(outside).sort(), ["hard-memory.md", "victim.txt"]);
    }),
);

// ---------------------------------------------------------------------------
// 迁移：根缺失创建 0700（父目录按默认权限），失败只 warn/false 且吞掉 logger 异常
// ---------------------------------------------------------------------------
test(
  "迁移：根缺失时只创建私有根 0700（父目录不动）；已知路径 symlink/非目录 fail-closed",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, parent, root } = makeLayout("dsh-proj-perm-missing-");
      assert.equal(existsSync(root), false);
      assert.equal(initializePrivateStorage(root), true);
      assertMode(root, 0o700, "缺失的私有根创建为 0700");
      assertMode(parent, 0o755, "公共父目录保持默认权限");

      // 根是符号链接：warn/false，不 chmod/chmod 目标。
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const linkRoot = join(parent, "linked-root");
      symlinkSync(outside, linkRoot, "dir");
      /** @type {string[]} */
      const warnings = [];
      assert.equal(
        initializePrivateStorage(linkRoot, {
          warn(/** @type {unknown} */ message) {
            warnings.push(String(message));
          },
        }),
        false,
      );
      assert.equal(warnings.length, 1);
      assert.match(warnings[0] ?? "", /unable to harden private storage/u);
      assert.match(warnings[0] ?? "", /refusing symlinked private storage/u);
      assertMode(outside, 0o755);
      assert.deepEqual(readdirSync(outside), []);

      // logger.warn 同步抛错 / 异步 reject 都不能变成未处理异常/rejection。
      assert.doesNotThrow(() => {
        assert.equal(
          initializePrivateStorage(linkRoot, {
            warn() {
              throw new Error("logger down");
            },
          }),
          false,
        );
      });
      let unhandled = 0;
      const onUnhandled = () => {
        unhandled += 1;
      };
      process.on("unhandledRejection", onUnhandled);
      try {
        assert.equal(
          initializePrivateStorage(linkRoot, {
            warn() {
              return Promise.reject(new Error("async logger down"));
            },
          }),
          false,
        );
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(unhandled, 0);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }

      // 已知根文件是 symlink：fail-closed，目标内容和权限不变。
      const fileLayout = makeLayout("dsh-proj-perm-known-link-");
      mkdirSync(fileLayout.root);
      const target = join(fileLayout.base, "outside-projects.json");
      writeFileSync(target, '{"outside":true}\n');
      chmodSync(target, 0o644);
      symlinkSync(target, join(fileLayout.root, "projects.json"), "file");
      assert.equal(initializePrivateStorage(fileLayout.root), false);
      assertMode(target, 0o644);
      assert.equal(readFileSync(target, "utf8"), '{"outside":true}\n');

      // 已知项目内容文件 / 已知子目录 / trash 条目 / manifest 是 symlink：fail-closed。
      const cases = [
        (/** @type {string} */ r) => {
          mkdirSync(join(r, "prj_abc", "memory"), { recursive: true });
          symlinkSync(target, join(r, "prj_abc", "instructions.md"), "file");
        },
        (/** @type {string} */ r) => {
          mkdirSync(join(r, "prj_abc"), { recursive: true });
          symlinkSync(outside, join(r, "prj_abc", "memory"), "dir");
        },
        (/** @type {string} */ r) => {
          mkdirSync(join(r, "trash"), { recursive: true });
          symlinkSync(outside, join(r, "trash", "prj_abc-2026-12-31T00-00-00-000Z"), "dir");
        },
        (/** @type {string} */ r) => {
          const entry = join(r, "trash", "prj_abc-2026-12-31T00-00-00-000Z");
          mkdirSync(entry, { recursive: true });
          symlinkSync(target, join(entry, "manifest.json"), "file");
        },
        (/** @type {string} */ r) => {
          symlinkSync(outside, join(r, "workspaces"), "dir");
        },
        (/** @type {string} */ r) => {
          symlinkSync(outside, join(r, "trash"), "dir");
        },
        (/** @type {string} */ r) => {
          symlinkSync(outside, join(r, "prj_linked"), "dir");
        },
      ];
      for (const setup of cases) {
        const layout = makeLayout("dsh-proj-perm-known-bad-");
        mkdirSync(layout.root);
        setup(layout.root);
        assert.equal(initializePrivateStorage(layout.root), false);
        assertMode(outside, 0o755);
      }
    }),
);

// ---------------------------------------------------------------------------
// 守卫：目录创建 / EEXIST 重验 / 越界 / 子目录符号链接
// ---------------------------------------------------------------------------
test(
  "守卫：逐段创建 0700、EEXIST 后重新 lstat 验证、越界与子目录符号链接拒绝",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, parent, root } = makeLayout("dsh-proj-perm-dirs-");
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const victim = join(outside, "victim.txt");
      writeFileSync(victim, "victim\n");
      chmodSync(victim, 0o644);

      const nested = join(root, "prj_abc", "memory", "fragments");
      ensurePrivateDirSync(root, nested);
      for (const dir of [root, join(root, "prj_abc"), join(root, "prj_abc", "memory"), nested]) {
        assertMode(dir, 0o700, "逐段创建/收紧为 0700");
      }
      assertMode(parent, 0o755, "公共父目录不收紧");
      assert.equal(assertPrivateDirSync(root, nested), true);
      assert.equal(assertPrivateDirSync(root, join(root, "missing")), false);

      // 已存在的真实目录：EEXIST 后重新 lstat 确认为目录并收紧为 0700。
      const existing = join(root, "existing");
      mkdirSync(existing);
      chmodSync(existing, 0o755);
      ensurePrivateDirSync(root, join(existing, "child"));
      assertMode(existing, 0o700);
      assertMode(join(existing, "child"), 0o700);

      // 已存在的符号链接（EEXIST 路径）必须 fail-closed，绝不 chmod 目标。
      const linked = join(root, "linked-dir");
      symlinkSync(outside, linked, "dir");
      throwsStorage(
        () => ensurePrivateDirSync(root, join(linked, "sub")),
        "projects-storage-symlink",
      );
      assertMode(outside, 0o755);
      assert.equal(existsSync(join(outside, "sub")), false);
      throwsStorage(() => ensurePrivateDirSync(root, linked), "projects-storage-symlink");

      // 已存在普通文件作为目录段：not-directory。
      const plainFile = join(root, "plain.txt");
      writePrivateFileSync(root, plainFile, "plain\n");
      throwsStorage(
        () => ensurePrivateDirSync(root, join(plainFile, "sub")),
        "projects-storage-not-directory",
      );
      assertMode(plainFile, 0o600);

      // 越界路径：outside-root，且不创建任何东西。
      throwsStorage(
        () => ensurePrivateDirSync(root, join(root, "..", "escaped")),
        "projects-storage-outside-root",
      );
      assert.equal(existsSync(join(parent, "escaped")), false);

      // root 本身是符号链接时 even ensure(root) 也 fail-closed。
      const linkedRoot = join(parent, "root-link");
      symlinkSync(outside, linkedRoot, "dir");
      throwsStorage(() => ensurePrivateDirSync(linkedRoot, linkedRoot), "projects-storage-symlink");
      assertMode(outside, 0o755);

      // 无目录 workspace 助手：创建容器 0700，不递归 chmod 内部用户文件。
      const wsRoot = join(base, "ws-root");
      const ws = ensureProjectWorkspaceDirSync(wsRoot, "prj_ws");
      assert.equal(ws, join(wsRoot, "workspaces", "prj_ws"));
      assertMode(ws, 0o700);
      const userScript = join(ws, "tool.sh");
      writeFileSync(userScript, "#!/bin/sh\n");
      chmodSync(userScript, 0o755);
      ensureProjectWorkspaceDirSync(wsRoot, "prj_ws");
      assertMode(userScript, 0o755, "workspace 内用户脚本不被 chmod");
      throwsStorage(
        () => ensureProjectWorkspaceDirSync(linkedRoot, "prj_ws"),
        "projects-storage-symlink",
      );

      // 用户目录（绑定了 dirs[0]）保持 mkdirSync 原语义：不 chmod。
      const userDir = join(base, "user-dir");
      mkdirSync(userDir);
      chmodSync(userDir, 0o755);
      ensureProjectCwdSync(wsRoot, { id: "prj_user", dirs: [userDir] }, userDir);
      assertMode(userDir, 0o755, "用户项目目录不被 chmod");
      assertMode(parent, 0o755);
      assert.equal(assertPrivateDirSync(root, root), true);
    }),
);

// ---------------------------------------------------------------------------
// 守卫：写入 / 追加 / 独占创建 / 原子写 0600，拒绝 symlink/硬链接/越界/非普通
// ---------------------------------------------------------------------------
test(
  "守卫：覆盖写/追加/独占创建/原子写 0600，拒绝符号链接、硬链接、越界与非普通目标",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-perm-write-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const outsideFile = join(outside, "secret.txt");
      writeFileSync(outsideFile, "outside secret\n");
      chmodSync(outsideFile, 0o644);

      const nested = join(root, "prj_abc", "memory");
      const file = join(nested, "note.md");
      writePrivateFileSync(root, file, "first\n");
      assertMode(root, 0o700);
      assertMode(nested, 0o700);
      assertMode(file, 0o600);
      assert.equal(readFileSync(file, "utf8"), "first\n");
      writePrivateFileSync(root, file, "x");
      assert.equal(readFileSync(file, "utf8"), "x", "覆盖写必须截断旧内容");
      appendPrivateFileSync(root, file, "more\n");
      assert.equal(readFileSync(file, "utf8"), "xmore\n");
      assertMode(file, 0o600);

      const jsonFile = join(root, "trash", "manifest.json");
      writePrivateJsonAtomicSync(root, jsonFile, { version: 1, moved: false });
      assertMode(jsonFile, 0o600);
      assert.deepEqual(JSON.parse(readFileSync(jsonFile, "utf8")), { version: 1, moved: false });
      assert.equal(
        readdirSync(dirname(jsonFile)).some((name) => name.includes(".tmp")),
        false,
        "原子写不应留下临时文件",
      );
      writePrivateFileAtomicSync(root, file, "atomic\n");
      assert.equal(readFileSync(file, "utf8"), "atomic\n");
      assertMode(file, 0o600);

      // 越界。
      throwsStorage(
        () => writePrivateFileSync(root, join(root, "..", "escaped.txt"), "x"),
        "projects-storage-outside-root",
      );
      throwsStorage(
        () => writePrivateJsonAtomicSync(root, join(root, "..", "escaped.json"), { x: 1 }),
        "projects-storage-outside-root",
      );
      assert.equal(existsSync(join(root, "..", "escaped.txt")), false);
      assert.equal(existsSync(join(root, "..", "escaped.json")), false);

      // 非普通目标 / 目录段。
      const plainFile = join(root, "plain.txt");
      writePrivateFileSync(root, plainFile, "plain\n");
      throwsStorage(
        () => writePrivateFileSync(root, join(plainFile, "sub"), "x"),
        "projects-storage-not-directory",
      );
      const dirTarget = join(root, "directory-target");
      ensurePrivateDirSync(root, dirTarget);
      for (const fn of [
        () => writePrivateFileSync(root, dirTarget, "x"),
        () => appendPrivateFileSync(root, dirTarget, "x"),
        () => writePrivateFileAtomicSync(root, dirTarget, "x"),
        () => writePrivateJsonAtomicSync(root, dirTarget, {}),
        () => createPrivateFileExclusiveSync(root, dirTarget, "x"),
      ]) {
        throwsStorage(fn, "projects-storage-not-file");
      }

      // 符号链接文件：所有写入口拒绝，目标不变。
      const linkFile = join(root, "linked.jsonl");
      symlinkSync(outsideFile, linkFile, "file");
      for (const [fn, code] of /** @type {Array<[() => unknown, string]>} */ ([
        [() => writePrivateFileSync(root, linkFile, "x"), "projects-storage-symlink"],
        [() => appendPrivateFileSync(root, linkFile, "x"), "projects-storage-symlink"],
        [() => writePrivateFileAtomicSync(root, linkFile, "x"), "projects-storage-symlink"],
        [() => writePrivateJsonAtomicSync(root, linkFile, {}), "projects-storage-symlink"],
        [() => createPrivateFileExclusiveSync(root, linkFile, "x"), "projects-storage-symlink"],
      ])) {
        throwsStorage(fn, code);
      }
      assertMode(outsideFile, 0o644);
      assert.equal(readFileSync(outsideFile, "utf8"), "outside secret\n");
      assert.equal(lstatSync(linkFile).isSymbolicLink(), true);

      // 符号链接目录段：写入口拒绝。
      const linkedDir = join(root, "linked-dir");
      symlinkSync(outside, linkedDir, "dir");
      throwsStorage(
        () => writePrivateFileSync(root, join(linkedDir, "f"), "x"),
        "projects-storage-symlink",
      );
      assert.deepEqual(readdirSync(outside), ["secret.txt"]);

      // 硬链接：写入/追加/原子写/独占创建拒绝（不改外部 inode）。
      const externalHard = join(base, "external-hard.txt");
      writeFileSync(externalHard, "hard external\n");
      chmodSync(externalHard, 0o644);
      const hard = join(root, "hard.jsonl");
      linkSync(externalHard, hard);
      throwsStorage(() => writePrivateFileSync(root, hard, "x"), "projects-storage-hardlink");
      throwsStorage(() => appendPrivateFileSync(root, hard, "x"), "projects-storage-hardlink");
      throwsStorage(() => writePrivateFileAtomicSync(root, hard, "x"), "projects-storage-hardlink");
      throwsStorage(() => writePrivateJsonAtomicSync(root, hard, {}), "projects-storage-hardlink");
      throwsStorage(
        () => createPrivateFileExclusiveSync(root, hard, "x"),
        "projects-storage-hardlink",
      );
      assertMode(externalHard, 0o644);
      assert.equal(readFileSync(externalHard, "utf8"), "hard external\n");
      assert.equal(lstatSync(externalHard).nlink, 2);

      // 独占创建：首次 0600；再次 EEXIST（只有真实已存在才是 EEXIST）。
      const exclusive = join(root, "prj_abc", "memory", "fragments", "x.md");
      createPrivateFileExclusiveSync(root, exclusive, "exclusive\n");
      assertMode(exclusive, 0o600);
      assert.equal(readFileSync(exclusive, "utf8"), "exclusive\n");
      assert.throws(
        () => createPrivateFileExclusiveSync(root, exclusive, "overwrite\n"),
        (error) => /** @type {any} */ (error)?.code === "EEXIST",
      );
      assert.equal(readFileSync(exclusive, "utf8"), "exclusive\n");
    }),
);

// ---------------------------------------------------------------------------
// 守卫：读取（硬链接只读允许）/ 删除 / 搬移 / 体积统计不跟随链接
// ---------------------------------------------------------------------------
test(
  "守卫：读取允许硬链接只读且不改 inode；删除/搬移/体积统计不跟随符号链接",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-perm-read-rm-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const victim = join(outside, "victim.txt");
      writeFileSync(victim, "outside victim\n");
      chmodSync(victim, 0o644);

      // 缺失语义。
      assert.equal(assertPrivateReadableSync(root, join(root, "missing.txt")), false);
      assert.equal(readPrivateFileSync(root, join(root, "missing.txt")), null);
      assert.equal(statPrivateFileSync(root, join(root, "missing.txt")), null);
      assert.deepEqual(readdirPrivateSync(root, join(root, "missing-dir")), []);
      throwsStorage(() => assertPrivateReadableSync(root, root), "projects-storage-not-file");

      // 普通文件读/stat；硬链接只读允许且不修改 inode。
      const file = join(root, "prj_abc", "instructions.md");
      writePrivateFileSync(root, file, "hello\n");
      assert.equal(assertPrivateReadableSync(root, file), true);
      assert.equal(readPrivateFileSync(root, file), "hello\n");
      const stat = statPrivateFileSync(root, file);
      assert.ok(stat);
      assert.equal(Number(stat?.size), 6);
      const externalHard = join(base, "hard-read.txt");
      writeFileSync(externalHard, "hard read\n");
      chmodSync(externalHard, 0o644);
      const hard = join(root, "hard-read.txt");
      linkSync(externalHard, hard);
      assert.equal(readPrivateFileSync(root, hard), "hard read\n");
      assert.equal(statPrivateFileSync(root, hard)?.size, 10);
      assertMode(externalHard, 0o644, "只读硬链接不修改 inode 权限");
      assert.equal(lstatSync(externalHard).mtimeMs, lstatSync(hard).mtimeMs);

      const linkFile = join(root, "linked.txt");
      symlinkSync(victim, linkFile, "file");
      throwsStorage(() => assertPrivateReadableSync(root, linkFile), "projects-storage-symlink");
      throwsStorage(() => readPrivateFileSync(root, linkFile), "projects-storage-symlink");
      throwsStorage(() => statPrivateFileSync(root, linkFile), "projects-storage-symlink");
      throwsStorage(
        () => assertPrivateReadableSync(root, join(root, "..", "outside.txt")),
        "projects-storage-outside-root",
      );
      const dirTarget = join(root, "dir-target");
      ensurePrivateDirSync(root, dirTarget);
      throwsStorage(() => readPrivateFileSync(root, dirTarget), "projects-storage-not-file");

      // 删除普通文件：缺失 false；符号链接/目录拒绝且目标不变。
      const removable = join(root, "removable.txt");
      writePrivateFileSync(root, removable, "byebye\n");
      assert.equal(removePrivateFileSync(root, removable), true);
      assert.equal(existsSync(removable), false);
      assert.equal(removePrivateFileSync(root, removable), false);
      throwsStorage(() => removePrivateFileSync(root, linkFile), "projects-storage-symlink");
      assert.equal(readFileSync(victim, "utf8"), "outside victim\n");
      assertMode(victim, 0o644);
      throwsStorage(() => removePrivateFileSync(root, dirTarget), "projects-storage-not-file");

      // 搬移：只移动目录项，不 chmod；硬链接搬移允许（外部不变）。
      const movable = join(root, "movable.txt");
      writePrivateFileSync(root, movable, "move me\n");
      const moved = join(root, "moved", "target.txt");
      movePrivateEntrySync(root, movable, moved);
      assert.equal(existsSync(movable), false);
      assertMode(moved, 0o600);
      assertMode(dirname(moved), 0o700);
      const hardMoved = join(root, "moved", "hard.txt");
      movePrivateEntrySync(root, hard, hardMoved);
      assertMode(hardMoved, 0o644, "搬移硬链接不改 inode 权限");
      assert.equal(lstatSync(externalHard).nlink, 2);
      throwsStorage(
        () => movePrivateEntrySync(root, linkFile, join(root, "moved-link.txt")),
        "projects-storage-symlink",
      );
      const linkTarget = join(root, "target-link");
      symlinkSync(outside, linkTarget, "dir");
      throwsStorage(
        () => movePrivateEntrySync(root, movable, linkTarget),
        "projects-storage-symlink",
      );
      throwsStorage(
        () => movePrivateEntrySync(root, join(root, "..", "outside.txt"), join(root, "x")),
        "projects-storage-outside-root",
      );
      throwsStorage(
        () => movePrivateEntrySync(root, root, join(root, "moved-root")),
        "projects-storage-not-file",
      );

      // removePrivateEntrySync：目录树内符号链接只 unlink 链接本身；目标目录本身是链接时拒绝。
      const tree = join(root, "tree");
      mkdirSync(tree, { recursive: true });
      writeFileSync(join(tree, "a.txt"), "a\n");
      const treeDir = join(tree, "sub");
      mkdirSync(treeDir, { recursive: true });
      writeFileSync(join(treeDir, "b.txt"), "b\n");
      symlinkSync(victim, join(tree, "link.txt"), "file");
      assert.equal(removePrivateEntrySync(root, tree), true);
      assert.equal(existsSync(tree), false);
      assert.equal(readFileSync(victim, "utf8"), "outside victim\n");
      assert.equal(lstatSync(victim).nlink, 1);
      throwsStorage(() => removePrivateEntrySync(root, linkFile), "projects-storage-symlink");
      throwsStorage(
        () => removePrivateEntrySync(root, join(root, "..", "outside")),
        "projects-storage-outside-root",
      );

      // 体积统计：跳过符号链接/外部 inode。
      const sizeDir = join(root, "size");
      mkdirSync(sizeDir);
      writeFileSync(join(sizeDir, "real.bin"), Buffer.alloc(10));
      symlinkSync(outside, join(sizeDir, "outside-link"), "dir");
      symlinkSync(victim, join(sizeDir, "victim-link"), "file");
      assert.equal(privateTreeSizeSync(root, sizeDir), 10);
      assert.equal(privateTreeSizeSync(root, join(root, "linked-size")), 0);
      const linkedSize = join(root, "linked-size");
      symlinkSync(outside, linkedSize, "dir");
      assert.equal(privateTreeSizeSync(root, linkedSize), 0);
      throwsStorage(
        () => privateTreeSizeSync(root, join(root, "..", "outside")),
        "projects-storage-outside-root",
      );

      // removePrivateRootSync：普通真实根可删；符号链接根拒绝且目标保留。
      const destroyRoot = join(base, "destroyable");
      mkdirSync(destroyRoot);
      writeFileSync(join(destroyRoot, "x.txt"), "x\n");
      removePrivateRootSync(destroyRoot);
      assert.equal(existsSync(destroyRoot), false);
      const linkedRoot = join(base, "linked-destroy");
      symlinkSync(outside, linkedRoot, "dir");
      throwsStorage(() => removePrivateRootSync(linkedRoot), "projects-storage-symlink");
      assertMode(outside, 0o755);
      assert.equal(readFileSync(victim, "utf8"), "outside victim\n");
    }),
);

// ---------------------------------------------------------------------------
// 真实模块：ProjectStore load/save/corrupt 隔离/符号链接 fail-closed/destroy
// ---------------------------------------------------------------------------
test(
  "真实模块：ProjectStore load/save 0600、损坏 JSON 隔离走守卫、symlink 读写失败、destroy 安全",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, parent, root } = makeLayout("dsh-proj-store-perm-");
      assert.equal(existsSync(root), false);
      const store = new ProjectStore({ root }).load();
      assertMode(root, 0o700, "load 缺失时创建根 0700");
      assertMode(parent, 0o755);
      const project = store.createProject("Permissions");
      store.save();
      assertMode(join(root, "projects.json"), 0o600);
      const reopened = new ProjectStore({ root }).load();
      assert.equal(reopened.getProject(project.id)?.name, "Permissions");

      // 损坏 JSON：隔离文件是真实文件、走守卫搬移，原错误信息保留。
      writeFileSync(join(root, "projects.json"), "{bad json", "utf8");
      chmodSync(join(root, "projects.json"), 0o644);
      assert.throws(
        () => new ProjectStore({ root, now: () => 12345 }).load(),
        /metadata is not valid JSON, quarantined to/u,
      );
      const quarantine = join(root, "projects.json.corrupt-12345");
      assert.equal(existsSync(quarantine), true);
      assert.equal(readFileSync(quarantine, "utf8"), "{bad json");
      assert.equal(existsSync(join(root, "projects.json")), false);

      // 符号链接 projects.json：load 绝不读目标、save 拒绝写目标。
      const linkRoot = join(base, "store-link");
      mkdirSync(linkRoot);
      const outsideTarget = join(base, "outside-projects.json");
      writeFileSync(
        outsideTarget,
        '{"format":1,"projects":{"prj_x":{"id":"prj_x","name":"OUTSIDE"}}}\n',
      );
      chmodSync(outsideTarget, 0o644);
      symlinkSync(outsideTarget, join(linkRoot, "projects.json"), "file");
      assert.throws(
        () => new ProjectStore({ root: linkRoot }).load(),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assert.equal(
        readFileSync(outsideTarget, "utf8"),
        '{"format":1,"projects":{"prj_x":{"id":"prj_x","name":"OUTSIDE"}}}\n',
      );
      const writer = new ProjectStore({ root: linkRoot });
      writer.createProject("Should Not Write");
      assert.throws(
        () => writer.save(),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assertMode(outsideTarget, 0o644);
      assert.equal(JSON.parse(readFileSync(outsideTarget, "utf8")).projects.prj_x.name, "OUTSIDE");

      // destroy：真实根可删；符号链接根拒绝且目标保留。
      const destroyRoot = join(base, "store-destroy");
      const destroyStore = new ProjectStore({ root: destroyRoot }).load();
      destroyStore.save();
      destroyStore.destroy();
      assert.equal(existsSync(destroyRoot), false);
      const linkedRoot = join(base, "store-destroy-link");
      symlinkSync(join(base, "outside"), linkedRoot, "dir");
      assert.throws(
        () => new ProjectStore({ root: linkedRoot }).destroy(),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
    }),
);

// ---------------------------------------------------------------------------
// 真实模块：project-files / memory-store / project-content
// ---------------------------------------------------------------------------
test(
  "真实模块：project-files 缺文件空语义、listMemoryFiles 跳过 symlink、readProjectFiles 拒绝 symlink",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-files-perm-");
      mkdirSync(root);
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const outsideMemory = join(outside, "secret.md");
      writeFileSync(outsideMemory, "OUTSIDE SECRET\n");
      chmodSync(outsideMemory, 0o644);

      // 缺失项目：空串 / null / []。
      const missing = readProjectFiles(root, "prj_missing");
      assert.equal(missing.instructions, "");
      assert.equal(missing.memoryIndex, "");
      assert.equal(missing.instructionsStat, null);
      assert.equal(missing.memoryStat, null);
      assert.deepEqual(listMemoryFiles(root, "prj_missing"), []);

      const project = join(root, "prj_files");
      mkdirSync(join(project, "memory"), { recursive: true });
      writeFileSync(join(project, "instructions.md"), "# rules\n");
      writeFileSync(join(project, "memory", "MEMORY.md"), "- memory\n");
      writeFileSync(join(project, "memory", "a.md"), "a\n");
      writeFileSync(join(project, "memory", "b.md"), "b\n");
      symlinkSync(outsideMemory, join(project, "memory", "linked.md"), "file");
      const files = readProjectFiles(root, "prj_files");
      assert.equal(files.instructions, "# rules");
      assert.equal(files.memoryIndex, "- memory");
      assert.ok(files.instructionsStat && files.instructionsStat.bytes > 0);
      assert.ok(files.memoryStat && files.memoryStat.bytes > 0);
      const listed = listMemoryFiles(root, "prj_files");
      assert.deepEqual(
        listed.map((item) => item.name),
        ["MEMORY.md", "a.md", "b.md"],
        "符号链接文件被跳过，不 stat 外部目标",
      );
      assert.equal(
        listed.some((item) => item.name === "linked.md"),
        false,
      );
      assertMode(outsideMemory, 0o644);

      // instructions.md 是符号链接：读取 fail-closed，不读目标。
      const linkedProject = join(root, "prj_link");
      mkdirSync(linkedProject, { recursive: true });
      writeFileSync(join(outside, "outside-instructions.md"), "# OUTSIDE\n");
      symlinkSync(
        join(outside, "outside-instructions.md"),
        join(linkedProject, "instructions.md"),
        "file",
      );
      assert.throws(
        () => readProjectFiles(root, "prj_link"),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );

      // 越界 projectId：守卫拒绝（不会读到 dataRoot 之外）。
      assert.throws(
        () => readProjectFiles(root, "../../etc"),
        (error) =>
          isStorageError(error, "projects-storage-outside-root") || error instanceof RangeError,
      );
    }),
);

test(
  "真实模块：memory-store 创建 0600 / 回滚 / 列表跳过 symlink / read+forget 安全失败",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-memory-perm-");
      mkdirSync(root);
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const outsideSecret = join(outside, "secret.md");
      writeFileSync(outsideSecret, "OUTSIDE SECRET\n");
      chmodSync(outsideSecret, 0o644);

      const added = addFragment(root, "prj_mem", "缓存层", "缓存层在 src/cache.ts");
      assert.equal(added.ok, true);
      const fragmentsDir = join(root, "prj_mem", "memory", "fragments");
      const fragmentFile = join(fragmentsDir, "缓存层.md");
      const indexFile = memoryIndexPath(root, "prj_mem");
      assertMode(root, 0o700);
      assertMode(join(root, "prj_mem"), 0o700);
      assertMode(join(root, "prj_mem", "memory"), 0o700);
      assertMode(fragmentsDir, 0o700);
      assertMode(fragmentFile, 0o600, "碎片文件 0600");
      assertMode(indexFile, 0o600, "索引文件 0600");
      assert.deepEqual(listFragmentFiles(fragmentsDir, root), ["缓存层.md"]);
      assert.equal(listFragments(root, "prj_mem").fragments.length, 1);
      const read = readFragment(root, "prj_mem", "缓存层");
      assert.equal(read.ok, true);

      // 把碎片替换为符号链接：列表跳过、读取/忘掉都返回安全失败且不读/不删目标。
      renameSync(fragmentFile, join(base, "fragment-backup.md"));
      symlinkSync(outsideSecret, fragmentFile, "file");
      const listed = listFragments(root, "prj_mem");
      assert.equal(listed.fragments.length, 0, "listFragments 跳过符号链接");
      const unsafeRead = readFragment(root, "prj_mem", "缓存层");
      assert.equal(unsafeRead.ok, false);
      if (!unsafeRead.ok) assert.equal(unsafeRead.reason, "fragment/unsafe-path");
      const indexBefore = readFileSync(indexFile, "utf8");
      const unsafeForget = forgetMemoryItem(root, "prj_mem", "fragment", "缓存层");
      assert.equal(unsafeForget.ok, false);
      if (!unsafeForget.ok) assert.equal(unsafeForget.reason, "forget/unsafe-path");
      assert.equal(readFileSync(indexFile, "utf8"), indexBefore, "拒绝时不能先改索引");
      assert.equal(readFileSync(outsideSecret, "utf8"), "OUTSIDE SECRET\n");
      assertMode(outsideSecret, 0o644);

      // 索引是符号链接：addFragment 必须回滚刚创建的碎片文件并返回安全失败。
      const rollbackProject = "prj_rollback";
      assert.equal(addFragment(root, rollbackProject, "X", "one").ok, true);
      const rollbackDir = join(root, rollbackProject, "memory", "fragments");
      const rollbackIndex = memoryIndexPath(root, rollbackProject);
      const outsideIndex = join(outside, "index.md");
      writeFileSync(outsideIndex, readFileSync(rollbackIndex, "utf8"));
      chmodSync(outsideIndex, 0o644);
      const outsideIndexBefore = readFileSync(outsideIndex, "utf8");
      renameSync(rollbackIndex, join(base, "index-backup.md"));
      symlinkSync(outsideIndex, rollbackIndex, "file");
      const failed = addFragment(root, rollbackProject, "Y", "two");
      assert.equal(failed.ok, false);
      if (!failed.ok) assert.equal(failed.reason, "fragment/unsafe-path");
      assert.deepEqual(
        readdirSync(rollbackDir).sort(),
        ["x.md"],
        "索引不安全时新碎片必须回滚（x.md 保留）",
      );
      assert.equal(readFileSync(outsideIndex, "utf8"), outsideIndexBefore);

      // 正常路径仍可读/忘掉（独立项目，不受符号链接布局影响）。
      assert.equal(addFragment(root, "prj_ok", "A", "甲").ok, true);
      assert.equal(addFragment(root, "prj_ok", "B", "乙").ok, true);
      const forgotten = forgetMemoryItem(root, "prj_ok", "fragment", "a");
      assert.equal(forgotten.ok, true);
      assert.equal(existsSync(join(root, "prj_ok", "memory", "fragments", "a.md")), false);
      const okList = listFragments(root, "prj_ok");
      assert.equal(okList.fragments.length, 1);
      assert.equal(
        readFileSync(join(root, "prj_ok", "memory", "fragments", "b.md"), "utf8").includes("乙"),
        true,
      );
    }),
);

test(
  "真实模块：project-content 写入 0600/清空删除/追加记忆；指令与索引 symlink 均拒绝",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-content-perm-");
      mkdirSync(root);
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const outsideFile = join(outside, "target.md");
      writeFileSync(outsideFile, "OUTSIDE\n");
      chmodSync(outsideFile, 0o644);
      const projects = new Set(["prj_content", "prj_content2"]);
      /** @type {any[]} */
      const audit = [];
      const store = {
        state: { audit },
        getProject(/** @type {string} */ id) {
          return projects.has(id) ? { id } : undefined;
        },
        appendAudit(/** @type {any} */ entry) {
          audit.push(entry);
        },
        save() {},
      };
      const content = createProjectContent({
        requireStore: () => store,
        dataRoot: root,
        listMemoryFragments: (/** @type {string} */ id) => listFragments(root, id),
      });

      const saved = content.setProjectInstructions({
        projectId: "prj_content",
        text: "# rules",
      });
      assert.deepEqual(saved, { ok: true, chars: 7 });
      const file = instructionsPath(root, "prj_content");
      assertMode(join(root, "prj_content"), 0o700);
      assertMode(file, 0o600);
      assert.equal(readFileSync(file, "utf8"), "# rules\n");
      assert.equal(
        audit.some((entry) => entry.action === "project/instructions-saved"),
        true,
      );

      const appended = content.appendMemory("prj_content", "- note");
      assert.equal(appended.ok, true);
      assert.equal(appended.added, true);
      const indexFile = memoryIndexPath(root, "prj_content");
      assertMode(join(root, "prj_content", "memory"), 0o700);
      assertMode(indexFile, 0o600);
      assert.match(readFileSync(indexFile, "utf8"), /- note/u);
      const read = content.getProjectContent("prj_content");
      assert.equal(read.instructions, "# rules");
      assert.match(read.memoryIndex, /- note/u);
      assert.ok(read.instructionsUpdatedAt);
      assert.ok(read.memoryUpdatedAt);
      assert.deepEqual(
        read.memoryFiles.map((/** @type {any} */ item) => item.name),
        ["MEMORY.md"],
      );

      const cleared = content.setProjectInstructions({ projectId: "prj_content", text: "   " });
      assert.deepEqual(cleared, { ok: true, chars: 0 });
      assert.equal(existsSync(file), false);
      assert.equal(
        audit.some((entry) => entry.action === "project/instructions-cleared"),
        true,
      );

      // instructions.md / MEMORY.md 是符号链接：写入与清空/追加都 fail-closed，目标不变。
      mkdirSync(join(root, "prj_content2", "memory"), { recursive: true });
      symlinkSync(outsideFile, instructionsPath(root, "prj_content2"), "file");
      assert.throws(
        () =>
          content.setProjectInstructions({
            projectId: "prj_content2",
            text: "# hacked",
          }),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assert.throws(
        () => content.setProjectInstructions({ projectId: "prj_content2", text: "" }),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      symlinkSync(outsideFile, memoryIndexPath(root, "prj_content2"), "file");
      assert.throws(
        () => content.appendMemory("prj_content2", "- hacked memory"),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assert.equal(readFileSync(outsideFile, "utf8"), "OUTSIDE\n");
      assertMode(outsideFile, 0o644);
    }),
);

// ---------------------------------------------------------------------------
// 真实模块：模板 folderless vs 绑定用户目录；workspace 创建不改用户目录
// ---------------------------------------------------------------------------
test(
  "真实模块：模板/受管 AGENTS.md folderless 走私有守卫 0600，绑定用户目录保持原语义且不改用户目录权限",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-template-perm-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const project = { id: "prj_tpl", name: "Tpl", dirs: [] };
      const created = createProjectTemplateSync({ dataRoot: root, project });
      assertMode(root, 0o700);
      assertMode(join(root, "prj_tpl"), 0o700);
      assertMode(join(root, "prj_tpl", "instructions.md"), 0o600);
      assert.equal(created.plan.skipped.length, 0);
      assert.equal(existsSync(join(root, "prj_tpl", "AGENTS.md")), false);

      const applied = applyManagedTemplateSync({
        dataRoot: root,
        project,
        instructions: instructionsPath(root, "prj_tpl"),
      });
      assert.equal(applied.instructionsCreated, false);
      assert.equal(applied.agentsCreated, true);
      const agents = join(root, "prj_tpl", "AGENTS.md");
      assertMode(agents, 0o600);
      assert.match(readFileSync(agents, "utf8"), /dsh-projects:begin/u);
      // 幂等：再次应用不重复叠加受管区块，权限保持 0600。
      applyManagedTemplateSync({
        dataRoot: root,
        project,
        instructions: instructionsPath(root, "prj_tpl"),
      });
      assertMode(agents, 0o600);
      assert.equal((readFileSync(agents, "utf8").match(/dsh-projects:begin/gu) ?? []).length, 1);

      // 绑定用户目录：AGENTS.md 仍是用户目录内的文件；不 chmod 用户目录/已有文件权限。
      const userDir = join(base, "user-repo");
      mkdirSync(userDir);
      chmodSync(userDir, 0o755);
      const userAgents = join(userDir, "AGENTS.md");
      writeFileSync(userAgents, "# my rules\n");
      chmodSync(userAgents, 0o644);
      const boundProject = { id: "prj_bound", name: "Bound", dirs: [userDir] };
      const boundInstructions = instructionsPath(root, "prj_bound");
      const boundApplied = applyManagedTemplateSync({
        dataRoot: root,
        project: boundProject,
        instructions: boundInstructions,
      });
      assert.equal(boundApplied.agentsPath, userAgents);
      assert.equal(boundApplied.agentsCreated, false);
      assert.match(readFileSync(userAgents, "utf8"), /# my rules/u);
      assert.match(readFileSync(userAgents, "utf8"), /dsh-projects:begin/u);
      assertMode(userDir, 0o755, "绑定用户目录不被 chmod");
      assertMode(userAgents, 0o644, "已有用户 AGENTS.md 权限不被改写");
      assertMode(root, 0o700, "插件私有根仍收紧");
      assertMode(boundInstructions, 0o600, "instructions.md 始终在插件根并 0600");
      assertMode(dirname(boundInstructions), 0o700);

      // 绑定用户目录的 createProjectTemplate 不创建私有 instructions.md，只写用户目录模板。
      const userDir2 = join(base, "user-repo-2");
      mkdirSync(userDir2);
      chmodSync(userDir2, 0o755);
      createProjectTemplateSync({
        dataRoot: root,
        project: { id: "prj_bound2", dirs: [userDir2] },
      });
      assert.equal(existsSync(join(root, "prj_bound2")), false);
      assert.equal(existsSync(join(userDir2, "instructions.md")), true);
      assertMode(userDir2, 0o755);

      // 已知指令/AGENTS 是 symlink：fail-closed，目标不变。
      const linkRoot = join(base, "template-link-root");
      mkdirSync(linkRoot);
      const outside = join(base, "template-outside");
      mkdirSync(outside);
      const outsideFile = join(outside, "instructions.md");
      writeFileSync(outsideFile, "OUTSIDE\n");
      chmodSync(outsideFile, 0o644);
      mkdirSync(join(linkRoot, "prj_link"), { recursive: true });
      symlinkSync(outsideFile, join(linkRoot, "prj_link", "instructions.md"), "file");
      assert.throws(
        () =>
          createProjectTemplateSync({
            dataRoot: linkRoot,
            project: { id: "prj_link", dirs: [] },
          }),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assert.equal(readFileSync(outsideFile, "utf8"), "OUTSIDE\n");
      assertMode(outsideFile, 0o644);
    }),
);

// ---------------------------------------------------------------------------
// 真实模块：回收站 list/delete/restore/purge 正常路径 + 符号链接 fail-closed
// ---------------------------------------------------------------------------
/** @param {string} root @param {string} entryId @returns {string} */
function makeTrashEntry(root, entryId) {
  const entry = join(root, "trash", entryId);
  mkdirSync(join(entry, "content", "memory", "fragments"), { recursive: true });
  mkdirSync(join(entry, "workspace"), { recursive: true });
  writeFileSync(
    join(entry, "manifest.json"),
    JSON.stringify({
      format: 1,
      deletedAt: "2026-12-31T00:00:00.000Z",
      project: { id: "prj_abc", name: "Trash Demo", state: "active" },
      threads: [{ sessionId: "session-1", state: "idle" }],
      usage: { days: { "2026-12-31": 12 } },
    }),
  );
  writeFileSync(join(entry, "content", "instructions.md"), "# restored rules\n");
  writeFileSync(join(entry, "content", "memory", "MEMORY.md"), "- restored\n");
  writeFileSync(join(entry, "content", "memory", "fragments", "r.md"), "restored fragment\n");
  const script = join(entry, "workspace", "run.sh");
  writeFileSync(script, "#!/bin/sh\n");
  chmodSync(script, 0o755);
  const note = join(entry, "workspace", "data.txt");
  writeFileSync(note, "data\n");
  chmodSync(note, 0o644);
  return entry;
}

test(
  "真实模块：回收站 list/delete/restore/purge 正常路径与 0700/0600、恢复后保持可读可恢复",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root } = makeLayout("dsh-proj-trash-perm-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const entryId = "prj_abc-2026-12-31T00-00-00-000Z";
      const entry = makeTrashEntry(root, entryId);
      // 旧回收站权限是 0755/0644；模块自身不依赖迁移，list/size 不应跟随 symlink。
      chmodSync(join(root, "trash"), 0o755);
      chmodSync(entry, 0o755);
      chmodSync(join(entry, "manifest.json"), 0o644);
      const store = makeStubStore();
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });

      const listed = trash.listTrash();
      assert.equal(listed.entries.length, 1);
      assert.equal(listed.entries[0].entryId, entryId);
      assert.equal(listed.entries[0].projectId, "prj_abc");
      assert.equal(listed.entries[0].restorable, true);
      assert.ok(listed.entries[0].sizeBytes > 0);

      // 恢复：metadata 回仓储；content/workspace 搬回；content metadata 权限复查为 0600；
      // workspace 只收紧容器，内部用户脚本 0755 保留。
      const restored = trash.restoreTrash(entryId);
      assert.equal(restored.ok, true);
      assert.equal(restored.projectId, "prj_abc");
      assert.equal(store.projects.prj_abc.name, "Trash Demo");
      assert.equal(store.state.threads["session-1"].projectId, "prj_abc");
      assert.equal(existsSync(entry), false);
      const restoredContent = join(root, "prj_abc");
      assert.equal(
        readFileSync(join(restoredContent, "instructions.md"), "utf8"),
        "# restored rules\n",
      );
      assertMode(restoredContent, 0o700);
      assertMode(join(restoredContent, "instructions.md"), 0o600);
      assertMode(join(restoredContent, "memory"), 0o700);
      assertMode(join(restoredContent, "memory", "MEMORY.md"), 0o600);
      assertMode(join(restoredContent, "memory", "fragments"), 0o700);
      assertMode(join(restoredContent, "memory", "fragments", "r.md"), 0o600);
      const restoredWorkspace = projectWorkspaceDir(root, "prj_abc");
      assertMode(restoredWorkspace, 0o700);
      assertMode(join(restoredWorkspace, "run.sh"), 0o755, "workspace 内用户脚本保留执行位");
      assertMode(join(restoredWorkspace, "data.txt"), 0o644);

      // deleteTrashEntry：confirm 语义 + 真正只删私有根内真实条目。
      store.projects.prj_abc = undefined;
      const deleteEntryId = "prj_del-2026-12-30T00-00-00-000Z";
      const deleteEntry = join(root, "trash", deleteEntryId);
      mkdirSync(deleteEntry, { recursive: true });
      writeFileSync(join(deleteEntry, "manifest.json"), '{"format":1}\n');
      const dry = trash.deleteTrashEntry({ entryId: deleteEntryId });
      assert.equal(dry.ok, false);
      assert.equal(dry.reason, "confirm-required");
      assert.equal(existsSync(deleteEntry), true);
      const removed = trash.deleteTrashEntry({ entryId: deleteEntryId, confirm: true });
      assert.equal(removed.ok, true);
      assert.equal(existsSync(deleteEntry), false);
      assert.equal(
        store.audit.some((/** @type {any} */ row) => row.action === "trash/entry-deleted"),
        true,
      );

      // purgeTrash：dry-run 不删；开关 + confirm 才删，manifest 写 0600。
      const purgeEntryId = "prj_old-2020-01-01T00-00-00-000Z";
      const purgeEntry = join(root, "trash", purgeEntryId);
      mkdirSync(purgeEntry, { recursive: true });
      writeFileSync(join(purgeEntry, "manifest.json"), '{"format":1,"project":{"id":"prj_old"}}\n');
      store.projects.prj_old = {
        id: "prj_old",
        name: "Old",
        policy: { danger: { purgeAfterRetention: true } },
      };
      const dryPurge = trash.purgeTrash({ dryRun: true, retentionDays: 1 });
      assert.equal(dryPurge.ok, true);
      assert.equal(dryPurge.purged.length, 0);
      assert.equal(existsSync(purgeEntry), true);
      const switchedOff = trash.purgeTrash({
        dryRun: false,
        confirm: "purge",
        retentionDays: 1,
        projectId: "prj_abc",
      });
      assert.equal(switchedOff.ok, false);
      assert.equal(switchedOff.reason, "switch-off");
      const purged = trash.purgeTrash({
        dryRun: false,
        confirm: "purge",
        retentionDays: 1,
        projectId: "prj_old",
      });
      assert.equal(purged.ok, true);
      assert.deepEqual(purged.purged, [purgeEntryId]);
      assert.equal(existsSync(purgeEntry), false);
      assert.ok(purged.manifestPath);
      const purgeManifest = String(purged.manifestPath);
      assert.equal(existsSync(purgeManifest), true);
      assertMode(purgeManifest, 0o600, "purge manifest 0600");
      assertMode(join(root, "trash"), 0o700);
      assert.equal(
        store.audit.some((/** @type {any} */ row) => row.action === "trash/purged"),
        true,
      );
    }),
);

test(
  "真实模块：回收站 symlink root/entry/manifest/content/workspace/target 全部 fail-closed，不读不删外部",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-trash-symlink-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const victim = join(outside, "victim.txt");
      writeFileSync(victim, "outside victim\n");
      chmodSync(victim, 0o644);
      const store = makeStubStore();
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });

      // 1) trash 根本身是符号链接：list/delete/restore/purge 都不得读/删外部。
      const linkedTrashRoot = join(base, "trash-root-link");
      mkdirSync(linkedTrashRoot);
      const outsideEntry = join(outside, "prj_abc-2026-12-31T00-00-00-000Z");
      mkdirSync(outsideEntry, { recursive: true });
      writeFileSync(
        join(outsideEntry, "manifest.json"),
        '{"deletedAt":"2026-12-31T00:00:00.000Z","project":{"id":"prj_abc","name":"OUTSIDE"}}\n',
      );
      symlinkSync(outside, join(linkedTrashRoot, "trash"), "dir");
      const linkedTrash = createProjectTrash({
        getStore: () => store,
        dataRoot: linkedTrashRoot,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(linkedTrashRoot, dir),
      });
      for (const fn of [
        () => linkedTrash.listTrash(),
        () =>
          linkedTrash.deleteTrashEntry({
            entryId: "prj_abc-2026-12-31T00-00-00-000Z",
            confirm: true,
          }),
        () => linkedTrash.restoreTrash("prj_abc-2026-12-31T00-00-00-000Z"),
        () => linkedTrash.purgeTrash({ dryRun: true }),
        () => linkedTrash.purgeTrash({ dryRun: false, confirm: "purge" }),
      ]) {
        assert.throws(fn, (error) => isStorageError(error, "projects-storage-symlink"));
      }
      assert.equal(existsSync(outsideEntry), true);
      assert.equal(
        readFileSync(join(outsideEntry, "manifest.json"), "utf8").includes("OUTSIDE"),
        true,
      );
      assert.equal(store.projects.prj_abc, undefined);

      // 2) 条目目录是符号链接：list 保留不可恢复线索但不读目标；delete/restore 拒绝。
      mkdirSync(join(root, "trash"), { recursive: true });
      symlinkSync(outsideEntry, join(root, "trash", "prj_abc-2026-12-31T00-00-00-000Z"), "dir");
      const listed = trash.listTrash();
      assert.equal(listed.entries.length, 1);
      assert.equal(listed.entries[0].restorable, false);
      assert.equal(listed.entries[0].name, "prj_abc-2026-12-31T00-00-00-000Z");
      assert.throws(
        () =>
          trash.deleteTrashEntry({
            entryId: "prj_abc-2026-12-31T00-00-00-000Z",
            confirm: true,
          }),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assert.throws(
        () => trash.restoreTrash("prj_abc-2026-12-31T00-00-00-000Z"),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assert.equal(existsSync(outsideEntry), true);

      // 3) manifest 是符号链接：list 保留不可恢复条目但不读目标；restore 拒绝；删条目只 unlink 链接。
      rmSync(join(root, "trash", "prj_abc-2026-12-31T00-00-00-000Z"), { force: true });
      const manifestEntryId = "prj_man-2026-12-31T00-00-00-000Z";
      const manifestEntry = join(root, "trash", manifestEntryId);
      mkdirSync(join(manifestEntry, "content"), { recursive: true });
      const outsideManifest = join(outside, "manifest.json");
      writeFileSync(
        outsideManifest,
        '{"deletedAt":"2026-12-31T00:00:00.000Z","project":{"id":"prj_man","name":"OUTSIDE"}}\n',
      );
      chmodSync(outsideManifest, 0o644);
      symlinkSync(outsideManifest, join(manifestEntry, "manifest.json"), "file");
      const listedManifest = trash
        .listTrash()
        .entries.find((/** @type {any} */ e) => e.entryId === manifestEntryId);
      assert.ok(listedManifest);
      assert.equal(listedManifest.restorable, false);
      assert.equal(listedManifest.projectId, "");
      assert.equal(readFileSync(outsideManifest, "utf8").includes("OUTSIDE"), true);
      assert.throws(
        () => trash.restoreTrash(manifestEntryId),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assert.equal(trash.deleteTrashEntry({ entryId: manifestEntryId, confirm: true }).ok, true);
      assert.equal(existsSync(manifestEntry), false);
      assert.equal(existsSync(outsideManifest), true, "删除条目只 unlink manifest 链接本身");

      // 4) content/workspace 源或恢复目标为符号链接：preflight 拒绝，元数据不恢复。
      const sourceCases = ["content", "workspace"];
      for (const name of sourceCases) {
        const id = `prj_${name}-2026-12-31T00-00-00-000Z`;
        const entry = join(root, "trash", id);
        mkdirSync(entry, { recursive: true });
        writeFileSync(
          join(entry, "manifest.json"),
          '{"deletedAt":"2026-12-31T00:00:00.000Z","project":{"id":"prj_new","name":"New"}}\n',
        );
        symlinkSync(outside, join(entry, name), "dir");
        assert.throws(
          () => trash.restoreTrash(id),
          (error) => isStorageError(error, "projects-storage-symlink"),
        );
        assert.equal(store.projects.prj_new, undefined, "预检失败不得先恢复元数据");
        assert.equal(existsSync(join(root, "prj_new")), false);
        assert.equal(existsSync(join(root, "workspaces", "prj_new")), false);
        assert.equal(existsSync(entry), true, "失败后回收站条目保留");
        assertMode(outside, 0o755);
      }

      // 5) 恢复目标为符号链接：preflight 拒绝，内容留在回收站，外部目标不动。
      for (const targetCase of ["content", "workspace"]) {
        const id = `prj_target-${targetCase}-2026-12-31T00-00-00-000Z`;
        const projectId = `prj_target_${targetCase}`;
        const entry = join(root, "trash", id);
        makeTrashEntry(root, id);
        // makeTrashEntry 的 manifest project.id 是 prj_abc，改成独立 id。
        writeFileSync(
          join(entry, "manifest.json"),
          JSON.stringify({
            format: 1,
            deletedAt: "2026-12-31T00:00:00.000Z",
            project: { id: projectId, name: "Target Link", state: "active" },
            threads: [],
          }),
        );
        if (targetCase === "content") {
          symlinkSync(outside, join(root, projectId), "dir");
        } else {
          mkdirSync(join(root, "workspaces"), { recursive: true });
          symlinkSync(outside, join(root, "workspaces", projectId), "dir");
        }
        assert.throws(
          () => trash.restoreTrash(id),
          (error) => isStorageError(error, "projects-storage-symlink"),
        );
        assert.equal(store.projects[projectId], undefined);
        assert.equal(existsSync(join(entry, "content", "instructions.md")), true);
        assert.equal(existsSync(entry), true);
        assertMode(outside, 0o755);
        assert.equal(existsSync(join(outside, "instructions.md")), false);
        // 清理：取消链接 + 移除条目，供下一轮使用。
        if (targetCase === "content") rmSync(join(root, projectId), { force: true });
        else rmSync(join(root, "workspaces", projectId), { force: true });
        rmSync(entry, { recursive: true, force: true });
      }
      assert.equal(readFileSync(victim, "utf8"), "outside victim\n");
    }),
);

// ---------------------------------------------------------------------------
// 真实模块：项目删除 preview/delete 进回收站可恢复；符号链接 fail-closed
// ---------------------------------------------------------------------------
/**
 * @param {string} root
 * @param {any} store
 * @returns {any}
 */
function deletionDeps(root, store) {
  return {
    getStore: () => store,
    dataRoot: root,
    liveSessionFacts: async () => ({ states: new Map() }),
    isThreadBusy: () => false,
    reconcileSchedules: async () => ({ failures: [], unavailable: 0, handled: [] }),
    detachSession: () => true,
  };
}

test(
  "真实模块：project-deletion 预览不跟随 symlink；正常删除进回收站可恢复且权限保留",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-delete-perm-");
      const store = new ProjectStore({ root }).load();
      const project = store.createProject("Delete Me");
      store.save();
      const contentDir = join(root, project.id);
      mkdirSync(join(contentDir, "memory"), { recursive: true });
      writeFileSync(join(contentDir, "instructions.md"), "# delete me\n");
      writeFileSync(join(contentDir, "memory", "MEMORY.md"), "- keep\n");
      const workspaceDir = projectWorkspaceDir(root, project.id);
      mkdirSync(join(workspaceDir, "scripts"), { recursive: true });
      const script = join(workspaceDir, "scripts", "run.sh");
      writeFileSync(script, "#!/bin/sh\necho hi\n");
      chmodSync(script, 0o755);
      const note = join(workspaceDir, "data.txt");
      writeFileSync(note, "user data\n");
      chmodSync(note, 0o644);
      assert.equal(initializePrivateStorage(root), true);

      const deletion = createProjectDeletion(deletionDeps(root, store));
      const preview = await deletion.previewDeleteProject(project.id);
      assert.equal(preview.impact.hasContentDir, true);
      assert.ok(preview.impact.contentBytes > 0);
      assert.equal(preview.hasWorkspaceDir, true);
      assert.equal(preview.workspaceDir, workspaceDir);

      const deleted = await deletion.deleteProject(project.id);
      assert.equal(deleted.deleted, true);
      assert.equal(store.getProject(project.id), undefined);
      assert.equal(existsSync(contentDir), false);
      assert.equal(existsSync(workspaceDir), false);
      const entryId = String(deleted.trashDir.split("/").at(-1));
      assert.equal(existsSync(deleted.trashDir), true);
      assertMode(deleted.trashDir, 0o700, "回收站条目目录 0700");
      assertMode(join(deleted.trashDir, "manifest.json"), 0o600, "manifest 0600");
      assertMode(join(deleted.trashDir, "content"), 0o700);
      assertMode(join(deleted.trashDir, "content", "instructions.md"), 0o600);
      assertMode(join(deleted.trashDir, "workspace"), 0o700);
      assertMode(join(deleted.trashDir, "workspace", "scripts", "run.sh"), 0o755);
      assert.equal(
        JSON.parse(readFileSync(join(deleted.trashDir, "manifest.json"), "utf8")).moved,
        true,
      );

      // 从回收站恢复：项目记录回来，内容与 workspace 搬回原位且权限保持/复查。
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });
      const restored = trash.restoreTrash(entryId);
      assert.equal(restored.ok, true);
      assert.equal(store.getProject(project.id)?.name, "Delete Me");
      assert.equal(readFileSync(join(contentDir, "instructions.md"), "utf8"), "# delete me\n");
      assertMode(join(contentDir, "instructions.md"), 0o600);
      assert.equal(
        readFileSync(join(workspaceDir, "scripts", "run.sh"), "utf8"),
        "#!/bin/sh\necho hi\n",
      );
      assertMode(join(workspaceDir, "scripts", "run.sh"), 0o755);
      assertMode(join(workspaceDir, "data.txt"), 0o644);

      // 预览/删除遇 content 或 workspace 符号链接：fail-closed，外部不动，记录保留。
      const projectLink = store.createProject("Content Link");
      store.save();
      const linkContent = join(root, projectLink.id);
      symlinkSync(base, linkContent, "dir");
      const deletion2 = createProjectDeletion(deletionDeps(root, store));
      await assert.rejects(
        () => deletion2.previewDeleteProject(projectLink.id),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      await assert.rejects(
        () => deletion2.deleteProject(projectLink.id),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assert.equal(store.getProject(projectLink.id)?.id, projectLink.id);
      assert.equal(lstatSync(linkContent).isSymbolicLink(), true);

      const projectWs = store.createProject("Workspace Link");
      store.save();
      mkdirSync(join(root, "workspaces"), { recursive: true });
      symlinkSync(base, projectWorkspaceDir(root, projectWs.id), "dir");
      await assert.rejects(
        () => deletion2.previewDeleteProject(projectWs.id),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      await assert.rejects(
        () => deletion2.deleteProject(projectWs.id),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assert.equal(store.getProject(projectWs.id)?.id, projectWs.id);
    }),
);

test(
  "真实模块：deleteProject 的 manifest 若被预先换成 symlink 则拒绝写入，内容不搬移、外部目标不变",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-delete-manifest-link-");
      const store = new ProjectStore({ root }).load();
      const project = store.createProject("Manifest Link");
      store.save();
      const contentDir = join(root, project.id);
      mkdirSync(join(contentDir, "memory"), { recursive: true });
      writeFileSync(join(contentDir, "instructions.md"), "# keep content\n");
      initializePrivateStorage(root);

      const outside = join(base, "outside");
      mkdirSync(outside);
      const outsideManifest = join(outside, "manifest.json");
      writeFileSync(outsideManifest, '{"outside":true}\n');
      chmodSync(outsideManifest, 0o644);
      // 固定时间让 trashDirFor 可预测：预置同名条目里的 manifest 为符号链接。
      const realNow = Date.now;
      const fixedNow = Date.UTC(2026, 11, 31, 0, 0, 0, 0);
      Date.now = () => fixedNow;
      try {
        const trashDir = trashDirFor({ dataRoot: root, projectId: project.id, now: fixedNow });
        mkdirSync(trashDir, { recursive: true });
        symlinkSync(outsideManifest, join(trashDir, "manifest.json"), "file");
        const deletion = createProjectDeletion(deletionDeps(root, store));
        await assert.rejects(
          () => deletion.deleteProject(project.id),
          (error) => isStorageError(error, "projects-storage-symlink"),
        );
        assert.equal(store.getProject(project.id)?.id, project.id, "记录必须保留");
        assert.equal(
          readFileSync(join(contentDir, "instructions.md"), "utf8"),
          "# keep content\n",
          "manifest 失败前不能搬走内容",
        );
        assert.equal(readFileSync(outsideManifest, "utf8"), '{"outside":true}\n');
        assertMode(outsideManifest, 0o644);
        assert.equal(lstatSync(join(trashDir, "manifest.json")).isSymbolicLink(), true);
      } finally {
        Date.now = realNow;
      }
    }),
);

test(
  "真实模块：ensureProjectCwdSync 只有无目录项目走 workspace 助手；用户目录 mkdirSync 原语义不改权限",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-cwd-perm-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const folderless = { id: "prj_nodir", dirs: [] };
      const cwd = projectWorkspaceDir(root, folderless.id);
      ensureProjectCwdSync(root, folderless, cwd);
      assertMode(root, 0o700);
      assertMode(join(root, "workspaces"), 0o700);
      assertMode(cwd, 0o700);
      // 非安全 key 的 projectId 也经过 workspaceKey 收敛（不越界）。
      const escaped = projectWorkspaceDir(root, "../../escape");
      ensureProjectCwdSync(root, { id: "../../escape", dirs: [] }, escaped);
      assert.equal(escaped.startsWith(join(root, "workspaces")), true);
      assertMode(escaped, 0o700);
      // 绑定用户目录：不存在则按 mkdirSync 默认权限创建（不套用 0700）。
      const userDir = join(base, "fresh-user-dir");
      ensureProjectCwdSync(root, { id: "prj_user", dirs: [userDir] }, userDir);
      assert.equal(existsSync(userDir), true);
      assertMode(userDir, 0o755, "用户目录使用 mkdirSync 默认权限");
      assert.equal(existsSync(join(root, "workspaces", "prj_user")), false);
      // workspace 已存在且内含用户文件：只收紧容器，不动内部文件。
      const ws = ensureProjectWorkspaceDirSync(root, "prj_keep");
      const userFile = join(ws, "keep.sh");
      writeFileSync(userFile, "#!/bin/sh\n");
      chmodSync(userFile, 0o755);
      assertMode(ws, 0o700);
      ensureProjectWorkspaceDirSync(root, "prj_keep");
      assertMode(userFile, 0o755);
      // root 是符号链接：workspace 助手 fail-closed。
      const linkedRoot = join(base, "cwd-linked-root");
      symlinkSync(base, linkedRoot, "dir");
      assert.throws(
        () => ensureProjectCwdSync(linkedRoot, folderless, cwd),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
    }),
);

test(
  "真实模块：addFragment/listFragments 的按名枚举与 readdir 守卫一致，缺失目录返回空",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root } = makeLayout("dsh-proj-memory-list-");
      mkdirSync(root);
      assert.deepEqual(listFragments(root, "prj_none").fragments, []);
      assert.deepEqual(listFragmentFiles(join(root, "prj_none", "memory", "fragments")), []);
      const dir = join(root, "prj_none", "memory", "fragments");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "b.md"), "b\n");
      writeFileSync(join(dir, "a.md"), "a\n");
      writeFileSync(join(dir, ".hidden.md"), "hidden\n");
      writeFileSync(join(dir, "c.txt"), "c\n");
      assert.deepEqual(listFragmentFiles(dir), ["a.md", "b.md"]);
      assert.deepEqual(listFragmentFiles(dir, root), ["a.md", "b.md"]);
      assert.deepEqual(
        listFragments(root, "prj_none").fragments.map((item) => item.slug),
        ["a", "b"],
      );
      // 目录本身是符号链接时，独立枚举返回 []，守卫枚举 fail-closed。
      const outside = tempDir("dsh-proj-memory-outside-");
      writeFileSync(join(outside, "a.md"), "x\n");
      rmSync(dir, { recursive: true, force: true });
      symlinkSync(outside, dir, "dir");
      assert.deepEqual(listFragmentFiles(dir), []);
      assert.throws(
        () => listFragmentFiles(dir, root),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
    }),
);

test("守卫：ProjectsService 构造前必须先初始化、所有已知私有入口接入守卫（源码守卫）", {
  skip: SKIP_POSIX,
}, () => {
  /** @param {string} source */
  const stripComments = (source) =>
    source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/.*$/gmu, "");
  const serviceSource = readFileSync(new URL("../lib/service.js", import.meta.url), "utf8");
  const initAt = serviceSource.indexOf("initializePrivateStorage(this.dataRoot, this.logger)");
  const loadAt = serviceSource.indexOf("new ProjectStore({ root: this.dataRoot }).load()");
  assert.ok(initAt > 0 && loadAt > initAt, "initializePrivateStorage 必须在 store.load() 之前");
  assert.match(serviceSource, /this\.privateStorageReady = initializePrivateStorage/u);
  for (const file of [
    "store.js",
    "project-trash.js",
    "project-deletion.js",
    "project-content.js",
    "project-files.js",
    "memory-store.js",
    "project-template-io.js",
    "thread.js",
    "routine-engine.js",
    "thread-provisioning.js",
  ]) {
    const source = readFileSync(new URL(`../lib/${file}`, import.meta.url), "utf8");
    assert.match(source, /private-storage\.js/u, `${file} 必须接入 private-storage 守卫`);
  }
  for (const file of ["store.js", "project-trash.js", "project-content.js", "project-files.js"]) {
    const source = readFileSync(new URL(`../lib/${file}`, import.meta.url), "utf8");
    const code = stripComments(source);
    assert.doesNotMatch(
      code,
      /\bimport\b[^;]*from "node:fs"/u,
      `${file} 不应直接 import node:fs（全部经 private-storage）`,
    );
    assert.doesNotMatch(
      code,
      /\b(?:readFileSync|writeFileSync|mkdirSync|renameSync|rmSync|readdirSync|statSync)\b/u,
      `${file} 不应再直接使用未守卫的 fs 读写`,
    );
  }
  const deletionSource = stripComments(
    readFileSync(new URL("../lib/project-deletion.js", import.meta.url), "utf8"),
  );
  assert.doesNotMatch(
    deletionSource,
    /\b(?:readFileSync|writeFileSync|mkdirSync|renameSync|rmSync|statSync|existsSync)\b/u,
    "project-deletion 的写/删/搬移必须经 private-storage（dirSize 可用 lstat/readdir 只读统计）",
  );
  const memorySource = stripComments(
    readFileSync(new URL("../lib/memory-store.js", import.meta.url), "utf8"),
  );
  assert.doesNotMatch(
    memorySource,
    /\b(?:readFileSync|writeFileSync|mkdirSync|renameSync|rmSync|statSync|existsSync)\b/u,
    "memory-store 的私有读写必须经 private-storage（独立枚举只允许 lstatSync/readdirSync）",
  );
});
