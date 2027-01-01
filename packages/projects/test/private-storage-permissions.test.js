// @ts-check
// POSIX 权限回归（迁移与守卫）：projects 私有根 0700 / 文件 0600、旧 0755/0644 迁移、
// 符号链接/越界/硬链接拒绝、危险根防线、只读内容预检与 workspace/trash helper 行为。
// 全部在 mkdtemp 临时目录执行，不触碰真实 ~/.dsh。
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
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { projectWorkspaceDir, resolveDataRoot } from "../lib/paths.js";
import {
  appendPrivateFileSync,
  assertPrivateDirSync,
  assertPrivateReadableSync,
  assertPrivateRootSafeSync,
  assertProjectContentDirSafeSync,
  clearPrivateTrashEntriesSync,
  createPrivateFileExclusiveSync,
  ensurePrivateDirSync,
  ensureProjectCwdSync,
  ensureProjectWorkspaceDirSync,
  initializePrivateStorage,
  inspectPrivateTrashEntriesSync,
  movePrivateEntrySync,
  ProjectsStorageError,
  prepareProjectCwdSync,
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
import { ProjectStore } from "../lib/store.js";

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
      const hashedEntry = join(trash, `h~${"a".repeat(64)}-2026-12-31T00-00-00-000Z`);
      track(join(hashedEntry, "manifest.json"), '{"format":1}\n');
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
      assertMode(hashedEntry, 0o700, "hash 回收站条目（h~<sha256>-<stamp>）被识别并收紧");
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
  "迁移：未知顶层（unknown-notes 模拟）/未知条目/未知 symlink/硬链接保持原样，不跟随也不 chmod 目标",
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

      // 未知顶层：普通未知目录（必须保留）、未知文件、未知符号链接。
      const unknownNotes = join(root, "unknown-notes");
      mkdirSync(unknownNotes);
      chmodSync(unknownNotes, 0o755);
      const daily = join(unknownNotes, "2026-12-30.md");
      writeFileSync(daily, "# daily\n");
      chmodSync(daily, 0o644);
      const unknownRootFile = join(root, "keep.txt");
      writeFileSync(unknownRootFile, "keep\n");
      chmodSync(unknownRootFile, 0o644);
      symlinkSync(outside, join(root, "unknown-notes-link"), "dir");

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
      assertMode(unknownNotes, 0o755, "未知顶层目录不递归 chmod");
      assertMode(daily, 0o644);
      assert.equal(readFileSync(daily, "utf8"), "# daily\n");
      assertMode(unknownRootFile, 0o644);
      assert.equal(lstatSync(join(root, "unknown-notes-link")).isSymbolicLink(), true);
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
// 迁移：旧/自定义项目 id（p1、带连字符、Unicode）与对应 trash 条目
// ---------------------------------------------------------------------------
test(
  "迁移：projects.json 里的 p1 / prj_foo-bar / Unicode 项目目录与 trash 条目都收紧；未知顶层目录不触碰",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root } = makeLayout("dsh-proj-perm-legacy-ids-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const ids = ["p1", "prj_foo-bar", "我的项目"];
      writeFileSync(
        join(root, "projects.json"),
        `${JSON.stringify({
          format: 1,
          projects: Object.fromEntries(ids.map((id) => [id, { id, name: id }])),
        })}\n`,
      );
      chmodSync(join(root, "projects.json"), 0o644);
      for (const id of ids) {
        const dir = join(root, id);
        mkdirSync(join(dir, "memory"), { recursive: true });
        legacyFile(join(dir, "instructions.md"), `# ${id}\n`);
        legacyFile(join(dir, "memory", "MEMORY.md"), "- m\n");
        chmodSync(dir, 0o755);
        chmodSync(join(dir, "memory"), 0o755);
        const entry = join(root, "trash", `${id}-2026-12-31T00-00-00-000Z`);
        mkdirSync(join(entry, "content"), { recursive: true });
        legacyFile(join(entry, "manifest.json"), '{"format":1}\n');
        legacyFile(join(entry, "content", "instructions.md"), "# t\n");
      }
      const unknown = join(root, "unknown-notes");
      mkdirSync(unknown);
      chmodSync(unknown, 0o755);
      const note = join(unknown, "daily.md");
      writeFileSync(note, "# note\n");
      chmodSync(note, 0o644);

      assert.equal(initializePrivateStorage(root), true);
      assertMode(join(root, "projects.json"), 0o600);
      for (const id of ids) {
        assertMode(join(root, id), 0o700, `项目目录 ${id}`);
        assertMode(join(root, id, "instructions.md"), 0o600);
        assertMode(join(root, id, "memory"), 0o700);
        assertMode(join(root, id, "memory", "MEMORY.md"), 0o600);
        const entry = join(root, "trash", `${id}-2026-12-31T00-00-00-000Z`);
        assertMode(entry, 0o700, `回收站条目 ${id}`);
        assertMode(join(entry, "manifest.json"), 0o600);
        assertMode(join(entry, "content"), 0o700);
        assertMode(join(entry, "content", "instructions.md"), 0o600);
      }
      assertMode(unknown, 0o755, "未知顶层目录不触碰");
      assertMode(note, 0o644);
    }),
);

test(
  "迁移不再做内容嗅探：未知顶层目录含 AGENTS.md/instructions.md/memory/ 或已知名 symlink 都保持原样，真实 prj_real 仍收紧",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      // 1) projects.json 可读：只迁移登记 id + 旧 prj_*；未知目录即使含已知文件名也不触碰。
      const layout = makeLayout("dsh-proj-no-sniff-");
      const { base, root } = layout;
      mkdirSync(root);
      chmodSync(root, 0o755);
      writeFileSync(
        join(root, "projects.json"),
        '{"format":1,"projects":{"prj_real":{"id":"prj_real","name":"Real"}}}\n',
      );
      mkdirSync(join(root, "prj_real", "memory"), { recursive: true });
      legacyFile(join(root, "prj_real", "instructions.md"), "# real\n");
      legacyFile(join(root, "prj_real", "memory", "MEMORY.md"), "- real\n");
      const unknownAgents = join(root, "unknown-agents");
      mkdirSync(unknownAgents);
      chmodSync(unknownAgents, 0o755);
      legacyFile(join(unknownAgents, "AGENTS.md"), "# user agents\n");
      legacyFile(join(unknownAgents, "notes.md"), "# notes\n");
      const unknownInstructions = join(root, "unknown-instructions");
      mkdirSync(unknownInstructions);
      chmodSync(unknownInstructions, 0o755);
      legacyFile(join(unknownInstructions, "instructions.md"), "# user instructions\n");
      const unknownMemory = join(root, "unknown-memory");
      mkdirSync(join(unknownMemory, "memory"), { recursive: true });
      chmodSync(unknownMemory, 0o755);
      chmodSync(join(unknownMemory, "memory"), 0o755);
      legacyFile(join(unknownMemory, "memory", "MEMORY.md"), "- user memory\n");
      const outside = join(base, "outside");
      mkdirSync(outside);
      const outsideFile = join(outside, "victim.md");
      writeFileSync(outsideFile, "OUTSIDE\n");
      chmodSync(outsideFile, 0o644);
      const unknownLink = join(root, "unknown-link");
      mkdirSync(unknownLink);
      chmodSync(unknownLink, 0o755);
      symlinkSync(outsideFile, join(unknownLink, "AGENTS.md"), "file");

      assert.equal(initializePrivateStorage(root), true, "未知目录里的 symlink 不能中断迁移");
      assertMode(join(root, "projects.json"), 0o600);
      assertMode(join(root, "prj_real"), 0o700, "真实项目仍须收紧");
      assertMode(join(root, "prj_real", "instructions.md"), 0o600);
      assertMode(join(root, "prj_real", "memory", "MEMORY.md"), 0o600);
      for (const dir of [unknownAgents, unknownInstructions, unknownMemory, unknownLink]) {
        assertMode(dir, 0o755, `未知顶层目录不 chmod：${dir}`);
      }
      assertMode(join(unknownAgents, "AGENTS.md"), 0o644);
      assertMode(join(unknownAgents, "notes.md"), 0o644);
      assertMode(join(unknownInstructions, "instructions.md"), 0o644);
      assertMode(join(unknownMemory, "memory"), 0o755);
      assertMode(join(unknownMemory, "memory", "MEMORY.md"), 0o644);
      assert.equal(lstatSync(join(unknownLink, "AGENTS.md")).isSymbolicLink(), true);
      assertMode(outsideFile, 0o644);
      assert.equal(readFileSync(outsideFile, "utf8"), "OUTSIDE\n");

      // 2) 没有 projects.json：不按内容布局猜测；只有旧 prj_* 兼容形状被收紧。
      const noJson = makeLayout("dsh-proj-no-json-no-sniff-");
      const root2 = noJson.root;
      mkdirSync(root2);
      chmodSync(root2, 0o755);
      mkdirSync(join(root2, "prj_legacy-foo"), { recursive: true });
      chmodSync(join(root2, "prj_legacy-foo"), 0o755);
      legacyFile(join(root2, "prj_legacy-foo", "instructions.md"), "# legacy\n");
      const p1 = join(root2, "p1");
      mkdirSync(p1);
      chmodSync(p1, 0o755);
      legacyFile(join(p1, "AGENTS.md"), "# p1\n");
      legacyFile(join(p1, "memory-notes.md"), "# m\n");
      const unknownNotes = join(root2, "unknown-notes");
      mkdirSync(join(unknownNotes, "memory"), { recursive: true });
      chmodSync(unknownNotes, 0o755);
      chmodSync(join(unknownNotes, "memory"), 0o755);
      legacyFile(join(unknownNotes, "instructions.md"), "# notes\n");
      legacyFile(join(unknownNotes, "memory", "MEMORY.md"), "- notes\n");
      assert.equal(initializePrivateStorage(root2), true);
      assertMode(join(root2, "prj_legacy-foo"), 0o700);
      assertMode(join(root2, "prj_legacy-foo", "instructions.md"), 0o600);
      assertMode(p1, 0o755, "未登记的旧/自定义 id 不做内容嗅探");
      assertMode(join(p1, "AGENTS.md"), 0o644);
      assertMode(unknownNotes, 0o755);
      assertMode(join(unknownNotes, "instructions.md"), 0o644);
      assertMode(join(unknownNotes, "memory"), 0o755);
      assertMode(join(unknownNotes, "memory", "MEMORY.md"), 0o644);
    }),
);

// ---------------------------------------------------------------------------
// 危险根：拒绝文件系统根 / home / 公共 DSH 根；默认 <DSH_HOME>/projects 仍允许
// ---------------------------------------------------------------------------
test(
  "危险根：拒绝 /、home、公共 DSH 根；初始化 warn+false 且不改共享目录；<DSH_HOME>/projects 仍可初始化",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      assert.throws(
        () => assertPrivateRootSafeSync("/"),
        (error) => isStorageError(error, "projects-storage-unsafe-root"),
      );
      assert.throws(
        () => assertPrivateRootSafeSync(homedir()),
        (error) => isStorageError(error, "projects-storage-unsafe-root"),
      );
      assert.throws(
        () => assertPrivateRootSafeSync(resolveDataRoot(undefined)),
        (error) => isStorageError(error, "projects-storage-unsafe-root"),
      );
      throwsStorage(() => ensurePrivateDirSync("/", "/"), "projects-storage-unsafe-root");

      const base = tempDir("dsh-proj-danger-root-");
      chmodSync(base, 0o755);
      const keep = join(base, "keep.txt");
      writeFileSync(keep, "keep\n");
      chmodSync(keep, 0o644);
      const previousHome = process.env.DSH_HOME;
      process.env.DSH_HOME = base;
      try {
        // 即使 DSH_HOME 指向别处，~/.dsh 仍是公共根，必须拒绝（只做纯路径判定，不触碰真实目录）。
        assert.throws(
          () => assertPrivateRootSafeSync(join(homedir(), ".dsh")),
          (error) => isStorageError(error, "projects-storage-unsafe-root"),
        );
        assert.throws(
          () => assertPrivateRootSafeSync(base),
          (error) => isStorageError(error, "projects-storage-unsafe-root"),
        );
        /** @type {string[]} */
        const warnings = [];
        assert.equal(
          initializePrivateStorage(base, {
            warn(/** @type {unknown} */ message) {
              warnings.push(String(message));
            },
          }),
          false,
        );
        assert.equal(warnings.length, 1);
        assert.match(
          warnings[0] ?? "",
          /refusing shared directory as projects private storage root/u,
        );
        assertMode(base, 0o755, "公共 DSH 根不被 chmod");
        assertMode(keep, 0o644);
        assert.equal(readFileSync(keep, "utf8"), "keep\n");
        assert.throws(
          () => new ProjectStore({ root: base }).load(),
          (error) => isStorageError(error, "projects-storage-unsafe-root"),
        );
        throwsStorage(() => assertPrivateDirSync(base, base), "projects-storage-unsafe-root");
        throwsStorage(() => removePrivateRootSync(base), "projects-storage-unsafe-root");
        assert.equal(readFileSync(keep, "utf8"), "keep\n", "危险根不被删除/修改");
        // 默认子目录 <DSH_HOME>/projects 是专用私有根：允许且创建/收紧 0700。
        const projectsDir = join(base, "projects");
        assert.equal(initializePrivateStorage(projectsDir), true);
        assertMode(projectsDir, 0o700);
        assertMode(base, 0o755);
        assertMode(keep, 0o644);
      } finally {
        if (previousHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = previousHome;
      }
    }),
);

// ---------------------------------------------------------------------------
// 只读内容预检 / cwd 准备 / trash 清理 helper
// ---------------------------------------------------------------------------
test(
  "只读预检 assertProjectContentDirSafeSync：安全布局不改权限；嵌套 symlink/非预期类型 fail-closed；缺失返回 false",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-content-safe-");
      mkdirSync(root);
      const outside = join(base, "outside");
      mkdirSync(outside);
      const outsideSecret = join(outside, "secret.md");
      writeFileSync(outsideSecret, "SECRET\n");
      chmodSync(outsideSecret, 0o644);
      const content = join(root, "content");
      mkdirSync(join(content, "memory", "fragments"), { recursive: true });
      writeFileSync(join(content, "instructions.md"), "# rules\n");
      writeFileSync(join(content, "AGENTS.md"), "# agents\n");
      writeFileSync(join(content, "memory", "MEMORY.md"), "- m\n");
      writeFileSync(join(content, "memory", "fragments", "a.md"), "a\n");
      writeFileSync(join(content, "unknown.txt"), "unknown\n");
      symlinkSync(outside, join(content, "unknown-link"), "dir");
      chmodSync(content, 0o755);
      chmodSync(join(content, "instructions.md"), 0o644);
      assert.equal(assertProjectContentDirSafeSync(root, content), true);
      assertMode(content, 0o755, "只读预检不 chmod 目录");
      assertMode(join(content, "instructions.md"), 0o644, "只读预检不 chmod 文件");
      assert.equal(assertProjectContentDirSafeSync(root, join(root, "missing")), false);
      throwsStorage(
        () => assertProjectContentDirSafeSync(root, root),
        "projects-storage-not-directory",
      );

      rmSync(join(content, "memory", "fragments", "a.md"));
      symlinkSync(outsideSecret, join(content, "memory", "fragments", "a.md"), "file");
      throwsStorage(
        () => assertProjectContentDirSafeSync(root, content),
        "projects-storage-symlink",
      );
      rmSync(join(content, "memory", "fragments", "a.md"));
      writeFileSync(join(content, "memory", "fragments", "a.md"), "a\n");
      rmSync(join(content, "memory"), { recursive: true });
      symlinkSync(outside, join(content, "memory"), "dir");
      throwsStorage(
        () => assertProjectContentDirSafeSync(root, content),
        "projects-storage-symlink",
      );
      rmSync(join(content, "memory"), { force: true });
      mkdirSync(join(content, "memory", "fragments"), { recursive: true });
      rmSync(join(content, "instructions.md"));
      mkdirSync(join(content, "instructions.md"));
      throwsStorage(
        () => assertProjectContentDirSafeSync(root, content),
        "projects-storage-not-file",
      );
      assert.equal(readFileSync(outsideSecret, "utf8"), "SECRET\n");
    }),
);

test(
  "helper：prepareProjectCwdSync 对无目录项目 symlink workspace 返回失败；trash inspect/clear 对 symlink 根/条目 fail-closed",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-helpers-");
      mkdirSync(root);
      const outside = join(base, "outside");
      mkdirSync(outside);
      const victim = join(outside, "victim.txt");
      writeFileSync(victim, "victim\n");
      chmodSync(victim, 0o644);

      const folderless = { id: "prj_helper", dirs: [] };
      const cwd = projectWorkspaceDir(root, folderless.id);
      assert.deepEqual(prepareProjectCwdSync(root, folderless, cwd), {
        ok: true,
        reason: "",
      });
      assertMode(cwd, 0o700);
      rmSync(cwd, { recursive: true });
      symlinkSync(outside, cwd, "dir");
      const failed = prepareProjectCwdSync(root, folderless, cwd);
      assert.equal(failed.ok, false);
      assert.equal(failed.reason, "workspace-unavailable");
      assert.equal(lstatSync(cwd).isSymbolicLink(), true);
      assertMode(outside, 0o755);
      assert.equal(readFileSync(victim, "utf8"), "victim\n");
      const userDir = join(base, "user-dir");
      mkdirSync(userDir);
      chmodSync(userDir, 0o755);
      assert.deepEqual(prepareProjectCwdSync(root, { id: "prj_user", dirs: [userDir] }, userDir), {
        ok: true,
        reason: "",
      });
      assertMode(userDir, 0o755);

      // inspect/clear：真实条目 OK；symlink 根/条目 fail-closed 且外部不动。
      const trash = join(root, "trash");
      const entry = join(trash, "prj_ok-2026-12-31T00-00-00-000Z");
      mkdirSync(entry, { recursive: true });
      writeFileSync(join(entry, "data.bin"), Buffer.alloc(10));
      const purge = join(trash, "purge-2026-12-31T00-00-00-000Z.md");
      writeFileSync(purge, "# purge\n");
      const inspected = inspectPrivateTrashEntriesSync(root, trash);
      assert.equal(inspected.names.includes("prj_ok-2026-12-31T00-00-00-000Z"), true);
      assert.equal(inspected.names.includes("purge-2026-12-31T00-00-00-000Z.md"), true);
      assert.ok(inspected.bytes >= 10);
      const removed = clearPrivateTrashEntriesSync(root, trash);
      assert.equal(removed.length, 2);
      assert.deepEqual(readdirSync(trash), []);

      const missing = join(root, "trash-missing");
      assert.deepEqual(inspectPrivateTrashEntriesSync(root, missing), { names: [], bytes: 0 });
      assert.deepEqual(clearPrivateTrashEntriesSync(root, missing), []);

      const linkedTrashRoot = join(root, "trash-link");
      symlinkSync(outside, linkedTrashRoot, "dir");
      throwsStorage(
        () => inspectPrivateTrashEntriesSync(root, linkedTrashRoot),
        "projects-storage-symlink",
      );
      throwsStorage(
        () => clearPrivateTrashEntriesSync(root, linkedTrashRoot),
        "projects-storage-symlink",
      );
      symlinkSync(outside, join(trash, "prj_link-2026-12-31T00-00-00-000Z"), "dir");
      throwsStorage(() => inspectPrivateTrashEntriesSync(root, trash), "projects-storage-symlink");
      throwsStorage(() => clearPrivateTrashEntriesSync(root, trash), "projects-storage-symlink");
      assert.equal(existsSync(join(trash, "prj_link-2026-12-31T00-00-00-000Z")), true);
      assert.equal(existsSync(victim), true);
    }),
);

test(
  "迁移失败传播：根/ projects.json 不安全时 store.load 也不可用；仅非根已知路径失败时 store 仍可加载",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-migrate-propagation-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      writeFileSync(
        join(root, "projects.json"),
        '{"format":1,"projects":{"p1":{"id":"p1","name":"P1"}}}\n',
      );
      mkdirSync(join(root, "p1"), { recursive: true });
      const outside = join(base, "outside.md");
      writeFileSync(outside, "OUTSIDE\n");
      symlinkSync(outside, join(root, "p1", "instructions.md"), "file");
      /** @type {string[]} */
      const warnings = [];
      assert.equal(
        initializePrivateStorage(root, {
          warn(/** @type {unknown} */ message) {
            warnings.push(String(message));
          },
        }),
        false,
      );
      assert.equal(warnings.length, 1);
      assert.match(warnings[0] ?? "", /refusing symlinked private storage file/u);
      const store = new ProjectStore({ root }).load();
      assert.equal(store.getProject("p1")?.name, "P1");
      assert.equal(readFileSync(outside, "utf8"), "OUTSIDE\n");

      // 根是符号链接：initialize false；store.load 也失败（service 会记 store unavailable）。
      const linkRoot = join(base, "linked-root");
      symlinkSync(base, linkRoot, "dir");
      assert.equal(initializePrivateStorage(linkRoot), false);
      assert.throws(
        () => new ProjectStore({ root: linkRoot }).load(),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
    }),
);
