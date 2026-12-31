// @ts-check
// artifacts 私有存储回归：迁移（0700/0600、只收紧已知路径）、守卫（symlink/越界/硬链接、
// 原子写/独占发布、搬移/删除不跟随)、真实 store（create/append/archive/notes/回收站）、
// 并发首写/初始化、service 接线与源码守卫。全部在 mkdtemp 临时目录执行，不触碰真实 ~/.dsh。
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
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { isTempSibling } from "../lib/fs-atomic.js";
import { createArtifactLibrary } from "../lib/library.js";
import { resolveDataRoot } from "../lib/paths.js";
import {
  assertPrivateAreaDir,
  assertPrivateRootSafe,
  ensurePrivateAreaDir,
  initializePrivateStorage,
  isArtifactsStorageError,
  lstatPrivateAreaEntry,
  movePrivateAreaEntry,
  publishPrivateAreaFileExclusive,
  readdirPrivateArea,
  readPrivateAreaFileBytes,
  removePrivateAreaEntry,
  statPrivateAreaFile,
  writePrivateAreaFileAtomic,
  writePrivateAreaJsonAtomic,
} from "../lib/private-storage.js";
import { ArtifactError, createArtifactStore } from "../lib/store.js";
import { createToolDefinition } from "../lib/tool.js";

const SKIP_POSIX = process.platform === "win32" ? "POSIX permission bits only" : false;
const SKIP_UNREADABLE =
  SKIP_POSIX ||
  (typeof process.getuid === "function" && process.getuid() === 0
    ? "unreadable directory semantics require a non-root POSIX user"
    : false);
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
 * @param {string} prefix
 */
function makeLayout(prefix) {
  const base = tempDir(prefix);
  chmodSync(base, 0o755);
  const dataRoot = join(base, "shared");
  mkdirSync(dataRoot);
  chmodSync(dataRoot, 0o755);
  return {
    base,
    dataRoot,
    artifacts: join(dataRoot, "artifacts"),
    trash: join(dataRoot, "artifacts-trash"),
  };
}

/**
 * 写一个旧版本 0644 文件，并固定 mtime 供迁移前后比较。
 * @param {string} file
 * @param {string} content
 * @param {number} [mode]
 */
function legacyFile(file, content, mode = 0o644) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  chmodSync(file, mode);
  utimesSync(file, FIXED_TIME, FIXED_TIME);
}

/** @param {string} file @returns {number} */
function mtimeOf(file) {
  return statSync(file).mtimeMs;
}

/**
 * @param {() => Promise<unknown>} fn
 * @param {string} code
 */
async function rejectsStorage(fn, code) {
  await assert.rejects(
    fn,
    (error) => isArtifactsStorageError(error) && /** @type {any} */ (error).code === code,
    `expected storage error ${code}`,
  );
}

/**
 * @param {string} prefix
 */
async function makeStore(prefix) {
  const root = tempDir(prefix);
  const store = createArtifactStore({ root });
  const library = createArtifactLibrary({ store });
  return { root, store, library };
}

/**
 * 在临时 dataRoot 下建一个带已知文件的真实 artifact 目录。
 * @param {string} artifactsRoot
 * @param {string} id
 * @param {string} content
 */
function seedArtifact(artifactsRoot, id, content = "<h1>v1</h1>", ext = "html") {
  const dir = join(artifactsRoot, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "meta.json"),
    JSON.stringify({
      id,
      title: id,
      kind: ext === "md" ? "markdown" : "html",
      mime: ext === "md" ? "text/markdown; charset=utf-8" : "text/html; charset=utf-8",
      ext,
      latest: 1,
      createdAt: 1,
      updatedAt: 1,
      versions: [{ version: 1, bytes: Buffer.byteLength(content), sha256: "", at: 1 }],
    }),
  );
  writeFileSync(join(dir, `v1.${ext}`), content);
  return dir;
}

// ---------------------------------------------------------------------------
// 迁移：已知私有路径 0700/0600，内容与 mtime 不变，未知项/硬链接不触碰
// ---------------------------------------------------------------------------
test(
  "迁移：已知 artifact/trash 目录与文件收紧 0700/0600；内容与 mtime 不变；未知项/硬链接不触碰",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, dataRoot, artifacts, trash } = makeLayout("dsh-art-migrate-");
      // 公共根里的其它插件/用户文件：绝不能 chmod。
      const otherDir = join(dataRoot, "other-plugin");
      mkdirSync(otherDir);
      chmodSync(otherDir, 0o755);
      const otherFile = join(otherDir, "state.json");
      legacyFile(otherFile, '{"other":true}\n', 0o644);
      const userFile = join(dataRoot, "user-notes.txt");
      legacyFile(userFile, "USER\n", 0o644);

      mkdirSync(artifacts);
      chmodSync(artifacts, 0o755);
      const folder = join(base, "folder");
      mkdirSync(folder);
      chmodSync(folder, 0o755);
      const outsideFile = join(folder, "outside.txt");
      legacyFile(outsideFile, "OUTSIDE\n", 0o644);
      const hardTarget = join(base, "hard-target.txt");
      legacyFile(hardTarget, '{"hard":true}\n', 0o644);

      /** @type {Array<[string, string, number]>} */
      const known = [];
      /** @param {string} file @param {string} content @param {number} [mode] */
      const track = (file, content, mode = 0o644) => {
        legacyFile(file, content, mode);
        known.push([file, content, mtimeOf(file)]);
      };

      // 一个普通的已知 artifact：meta/notes/vN/可识别临时残留。
      const alpha = join(artifacts, "alpha-111111");
      mkdirSync(alpha);
      chmodSync(alpha, 0o755);
      track(join(alpha, "meta.json"), '{"id":"alpha-111111"}\n');
      track(join(alpha, "notes.json"), "[]\n");
      track(join(alpha, "v1.html"), "<h1>alpha</h1>\n");
      track(join(alpha, "v2.json"), '{"ok":true}\n');
      track(join(alpha, "meta.json.1234-1-abcd.tmp"), "tmp-meta\n");
      track(join(alpha, "notes.json.tmp"), "tmp-notes\n");
      track(join(alpha, "v1.html.999-2-dead.tmp"), "tmp-v1\n");
      track(join(alpha, "v3.csv.tmp-abc"), "tmp-v3\n");
      // 未知子项：普通文件、未知目录（内有已知文件名）、未知 symlink。
      const unknownChild = join(alpha, "extra.bin");
      legacyFile(unknownChild, "UNKNOWN\n");
      const alphaDotChild = join(alpha, ".child");
      legacyFile(alphaDotChild, "ALPHA CHILD\n");
      const nestedUnknown = join(alpha, "nested", "meta.json");
      legacyFile(nestedUnknown, "NESTED\n");
      const unknownLink = join(alpha, "extra-link");
      symlinkSync(outsideFile, unknownLink, "file");

      // 硬链接的已知文件：迁移跳过（不改 inode 的 mode）。
      const beta = join(artifacts, "beta-222222");
      mkdirSync(beta);
      chmodSync(beta, 0o755);
      const hardMeta = join(beta, "meta.json");
      linkSync(hardTarget, hardMeta);
      track(join(beta, "v1.html"), "<h1>beta</h1>\n");

      // 未知顶层：点文件 / 点目录，不触碰、不递归。
      const dotFile = join(artifacts, ".DS_Store");
      legacyFile(dotFile, "apple\n");
      const dotDir = join(artifacts, ".hidden-dir");
      mkdirSync(dotDir);
      chmodSync(dotDir, 0o755);
      const dotNested = join(dotDir, "meta.json");
      legacyFile(dotNested, "HIDDEN\n");

      // 回收站（含 .base36 后缀条目）。
      mkdirSync(trash);
      chmodSync(trash, 0o755);
      for (const key of ["alpha-111111", "alpha-111111.abc123"]) {
        const entry = join(trash, key);
        mkdirSync(entry);
        chmodSync(entry, 0o755);
        track(join(entry, "meta.json"), `{"id":"alpha-111111","key":"${key}"}\n`);
        track(join(entry, "notes.json"), "[]\n");
        track(join(entry, "v1.html"), "<h1>trash</h1>\n");
        track(join(entry, "v1.html.tmp-7"), "tmp\n");
        const trashUnknown = join(entry, ".child");
        legacyFile(trashUnknown, "CHILD\n");
      }
      const trashDotFile = join(trash, ".trash-dot");
      legacyFile(trashDotFile, "DOT\n");

      const first = await initializePrivateStorage(dataRoot, { warn() {} });
      assert.equal(first, true);

      assertMode(artifacts, 0o700, "artifacts root");
      assertMode(trash, 0o700, "artifacts-trash root");
      assertMode(alpha, 0o700, "known artifact dir");
      assertMode(beta, 0o700, "known artifact dir with hard link");
      assertMode(join(trash, "alpha-111111"), 0o700, "known trash dir");
      assertMode(join(trash, "alpha-111111.abc123"), 0o700, "known trash .base36 dir");
      for (const [file, content, mtime] of known) {
        assertMode(file, 0o600, `known file ${file}`);
        assert.equal(readFileSync(file, "utf8"), content, `content unchanged: ${file}`);
        assert.equal(mtimeOf(file), mtime, `mtime unchanged: ${file}`);
      }
      // 硬链接跳过：两个目录项仍是 0644、nlink 2，外部 inode 未被 chmod。
      assertMode(hardTarget, 0o644, "hard-link target");
      assertMode(hardMeta, 0o644, "hard-linked known file");
      assert.equal(statSync(hardTarget).nlink, 2);
      assert.equal(readFileSync(hardTarget, "utf8"), '{"hard":true}\n');

      // 公共根、其它插件、用户文件不变。
      assertMode(dataRoot, 0o755, "public dataRoot");
      assertMode(base, 0o755, "public parent");
      assertMode(otherDir, 0o755, "other plugin dir");
      assertMode(otherFile, 0o644, "other plugin file");
      assertMode(userFile, 0o644, "user file");
      // 未知项/未知 symlink 不变、不递归、不跟随。
      assertMode(unknownChild, 0o644, "unknown child");
      assert.equal(readFileSync(unknownChild, "utf8"), "UNKNOWN\n");
      assertMode(join(alpha, "nested"), 0o755, "unknown nested dir");
      assertMode(nestedUnknown, 0o644, "nested known-name file");
      assert.equal(lstatSync(unknownLink).isSymbolicLink(), true);
      assertMode(outsideFile, 0o644, "unknown symlink target");
      assert.equal(readFileSync(outsideFile, "utf8"), "OUTSIDE\n");
      assertMode(dotFile, 0o644, "dotfile top-level");
      assertMode(dotDir, 0o755, "dotdir top-level");
      assertMode(dotNested, 0o644, "nested dotdir file");
      assertMode(alphaDotChild, 0o644, "unknown dot child");
      assertMode(join(trash, "alpha-111111", ".child"), 0o644, "trash unknown child");
      assertMode(trashDotFile, 0o644, "trash dotfile");

      // 重复初始化幂等：权限/内容/mtime 都不再变化。
      const second = await initializePrivateStorage(dataRoot, { warn() {} });
      assert.equal(second, true);
      assertMode(artifacts, 0o700);
      assertMode(trash, 0o700);
      for (const [file, content, mtime] of known) {
        assertMode(file, 0o600);
        assert.equal(readFileSync(file, "utf8"), content);
        assert.equal(mtimeOf(file), mtime);
      }
      assertMode(hardTarget, 0o644);
      assertMode(otherDir, 0o755);
    }),
);

test(
  "迁移范围：缺失的公共父链按默认权限创建且不 chmod；trash 缺失不创建；重复初始化幂等",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const base = tempDir("dsh-art-fresh-");
      chmodSync(base, 0o755);
      const dataRoot = join(base, "new-parent", "shared");
      /** @type {string[]} */
      const warned = [];
      const ok = await initializePrivateStorage(dataRoot, {
        warn(/** @type {unknown} */ message) {
          warned.push(String(message));
        },
      });
      assert.equal(ok, true);
      assert.deepEqual(warned, []);
      assertMode(join(base, "new-parent"), 0o755, "created public parent");
      assertMode(dataRoot, 0o755, "created public dataRoot");
      assertMode(base, 0o755, "public base");
      assertMode(join(dataRoot, "artifacts"), 0o700, "created private artifacts root");
      assert.equal(existsSync(join(dataRoot, "artifacts-trash")), false, "trash is not created");
      assert.equal(await initializePrivateStorage(dataRoot), true);
      assert.equal(existsSync(join(dataRoot, "artifacts-trash")), false);
    }),
);

test(
  "迁移：dataRoot 是共享目录/符号链接路径时只收紧其 artifacts 子目录，公共根与其它文件不变",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const base = tempDir("dsh-art-shared-link-");
      const realShared = join(base, "real-shared");
      mkdirSync(realShared);
      chmodSync(realShared, 0o755);
      const otherDir = join(realShared, "other-plugin");
      mkdirSync(otherDir);
      chmodSync(otherDir, 0o755);
      const otherFile = join(otherDir, "data.json");
      legacyFile(otherFile, "{}\n");
      const userFile = join(realShared, "notes.txt");
      legacyFile(userFile, "USER\n");
      const legacy = seedArtifact(join(realShared, "artifacts"), "legacy-333333");
      chmodSync(join(realShared, "artifacts"), 0o755);
      chmodSync(legacy, 0o755);
      chmodSync(join(legacy, "meta.json"), 0o644);
      chmodSync(join(legacy, "v1.html"), 0o644);
      const linkPath = join(base, "shared-link");
      symlinkSync(realShared, linkPath, "dir");

      assert.equal(await initializePrivateStorage(linkPath, { warn() {} }), true);
      assert.equal(lstatSync(linkPath).isSymbolicLink(), true, "dataRoot symlink stays a symlink");
      assertMode(realShared, 0o755, "public shared dir unchanged");
      assertMode(otherDir, 0o755);
      assertMode(otherFile, 0o644);
      assertMode(userFile, 0o644);
      assertMode(join(realShared, "artifacts"), 0o700);
      assertMode(legacy, 0o700);
      assertMode(join(legacy, "meta.json"), 0o600);
      assertMode(join(legacy, "v1.html"), 0o600);
      assert.equal(existsSync(join(realShared, "artifacts-trash")), false);
      assert.equal(await initializePrivateStorage(linkPath), true);
      assertMode(realShared, 0o755);
    }),
);

test(
  "迁移 fail-closed：已知路径 symlink/非目录不改目标；logger 同步抛错/异步 reject 被吞",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const base = tempDir("dsh-art-migrate-fail-");
      const outsideDir = join(base, "outside-dir");
      mkdirSync(outsideDir);
      chmodSync(outsideDir, 0o755);
      const outsideFile = join(base, "outside-file");
      legacyFile(outsideFile, "SECRET\n", 0o644);

      // 顶层 symlink（即使名字像条目）是未知项：跳过/告警，不 chmod/不进入目标、不使初始化失败。
      const rootA = join(base, "root-a");
      mkdirSync(join(rootA, "artifacts"), { recursive: true });
      chmodSync(join(rootA, "artifacts"), 0o755);
      symlinkSync(outsideDir, join(rootA, "artifacts", "linked-111111"), "dir");
      /** @type {string[]} */
      const warningsA = [];
      assert.equal(
        await initializePrivateStorage(rootA, {
          warn(/** @type {unknown} */ message) {
            warningsA.push(String(message));
          },
        }),
        true,
      );
      assert.equal(warningsA.length, 1);
      assert.match(warningsA[0] ?? "", /skipping unknown top-level entry/u);
      assert.equal(lstatSync(join(rootA, "artifacts", "linked-111111")).isSymbolicLink(), true);
      assertMode(outsideDir, 0o755, "symlink target dir untouched");
      assertMode(join(rootA, "artifacts"), 0o700);

      // 已知文件是 symlink：不改目标、不读目标。
      const rootB = join(base, "root-b");
      const artifactB = join(rootB, "artifacts", "id-222222");
      mkdirSync(artifactB, { recursive: true });
      chmodSync(join(rootB, "artifacts"), 0o755);
      chmodSync(artifactB, 0o755);
      symlinkSync(outsideFile, join(artifactB, "meta.json"), "file");
      assert.equal(await initializePrivateStorage(rootB, { warn() {} }), false);
      assert.equal(lstatSync(join(artifactB, "meta.json")).isSymbolicLink(), true);
      assertMode(outsideFile, 0o644, "known-file symlink target untouched");
      assert.equal(readFileSync(outsideFile, "utf8"), "SECRET\n");

      // 已知文件是非普通文件（目录）：fail-closed，不改目标。
      const rootC = join(base, "root-c");
      const artifactC = join(rootC, "artifacts", "id-333333");
      mkdirSync(artifactC, { recursive: true });
      chmodSync(join(rootC, "artifacts"), 0o755);
      mkdirSync(join(artifactC, "notes.json"));
      chmodSync(join(artifactC, "notes.json"), 0o755);
      assert.equal(await initializePrivateStorage(rootC, { warn() {} }), false);
      assertMode(join(artifactC, "notes.json"), 0o755, "non-file known path untouched");

      // artifacts-trash 根是 symlink：fail-closed。
      const rootD = join(base, "root-d");
      mkdirSync(join(rootD, "artifacts"), { recursive: true });
      chmodSync(join(rootD, "artifacts"), 0o755);
      symlinkSync(outsideDir, join(rootD, "artifacts-trash"), "dir");
      assert.equal(await initializePrivateStorage(rootD, { warn() {} }), false);
      assertMode(outsideDir, 0o755, "trash symlink target untouched");
      assert.equal(lstatSync(join(rootD, "artifacts-trash")).isSymbolicLink(), true);

      // logger 同步抛错与返回 rejected Promise 都不能变成未处理异常/rejection。
      const badLayout = join(base, "root-e");
      mkdirSync(join(badLayout, "artifacts", "id-444444", "notes.json"), { recursive: true });
      const syncLogger = {
        warn() {
          throw new Error("sync logger boom");
        },
      };
      assert.equal(await initializePrivateStorage(badLayout, syncLogger), false);
      const asyncLogger = {
        warn() {
          return Promise.reject(new Error("async logger boom"));
        },
      };
      assert.equal(await initializePrivateStorage(badLayout, asyncLogger), false);
      assert.equal(
        await initializePrivateStorage(badLayout, {
          warn() {
            return undefined;
          },
        }),
        false,
      );
    }),
);

test(
  "迁移布局识别：未知顶层目录/文件/symlink 不触碰且初始化成功；真实 artifact/trash 条目仍收紧",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, dataRoot, artifacts, trash } = makeLayout("dsh-art-layout-");
      mkdirSync(artifacts);
      chmodSync(artifacts, 0o755);
      mkdirSync(trash);
      chmodSync(trash, 0o755);
      const outsideDir = join(base, "outside-dir");
      mkdirSync(outsideDir);
      chmodSync(outsideDir, 0o755);
      const outsideFile = join(outsideDir, "secret.txt");
      legacyFile(outsideFile, "SECRET\n", 0o644);

      // 未知顶层：非点目录、普通文件、symlink（即使名字像条目）都不能被 chmod/递归/置失败。
      const unknownBefore = join(artifacts, "My Exports");
      mkdirSync(unknownBefore);
      chmodSync(unknownBefore, 0o755);
      const unknownBeforeFile = join(unknownBefore, "report.txt");
      legacyFile(unknownBeforeFile, "USER EXPORT\n", 0o644);
      const unknownNotes = join(artifacts, "unknown-notes");
      mkdirSync(unknownNotes);
      chmodSync(unknownNotes, 0o755);
      const unknownNotesFile = join(unknownNotes, "readme.txt");
      legacyFile(unknownNotesFile, "NOT AN ARTIFACT\n", 0o644);
      const unknownReadme = join(artifacts, "README.txt");
      legacyFile(unknownReadme, "README\n", 0o644);
      const unknownLink = join(artifacts, "unknown-link");
      symlinkSync(outsideDir, unknownLink, "dir");
      const unknownAfter = join(artifacts, "exports-after");
      mkdirSync(unknownAfter);
      chmodSync(unknownAfter, 0o755);
      const unknownAfterFile = join(unknownAfter, "data.bin");
      legacyFile(unknownAfterFile, "DATA\n", 0o644);

      // 真实 artifact 布局（meta/notes/version/临时残留）必须仍被收紧。
      const realA = seedArtifact(artifacts, "real-111111", "<h1>real-a</h1>");
      chmodSync(realA, 0o755);
      const realAMeta = join(realA, "meta.json");
      const realAContent = readFileSync(realAMeta, "utf8");
      chmodSync(realAMeta, 0o644);
      utimesSync(realAMeta, FIXED_TIME, FIXED_TIME);
      const realAMtime = mtimeOf(realAMeta);
      legacyFile(join(realA, "notes.json"), "[]\n");
      chmodSync(join(realA, "v1.html"), 0o644);
      const realATmp = join(realA, "v1.html.9-1-abcd.tmp");
      legacyFile(realATmp, "tmp\n");
      const unknownChild = join(realA, "user-extra.txt");
      legacyFile(unknownChild, "KEEP\n");

      // 顺序无关：未知项可夹在多个真实条目之间；所有真实条目都应收紧。
      const realB = join(artifacts, "real-222222");
      mkdirSync(realB);
      chmodSync(realB, 0o755);
      const realBVersion = join(realB, "v1.json");
      legacyFile(realBVersion, "{}\n");

      // artifacts-trash 同理：未知目录/文件/symlink 跳过，真实回收站条目收紧。
      const trashUnknown = join(trash, "My Trash Exports");
      mkdirSync(trashUnknown);
      chmodSync(trashUnknown, 0o755);
      const trashUnknownFile = join(trashUnknown, "export.txt");
      legacyFile(trashUnknownFile, "TRASH USER\n", 0o644);
      const trashReadme = join(trash, "README.txt");
      legacyFile(trashReadme, "TRASH README\n", 0o644);
      const trashUnknownLink = join(trash, "trash-link");
      symlinkSync(outsideDir, trashUnknownLink, "dir");
      const trashReal = join(trash, "real-111111.abc123");
      mkdirSync(trashReal);
      chmodSync(trashReal, 0o755);
      const trashMeta = join(trashReal, "meta.json");
      legacyFile(trashMeta, '{"id":"real-111111"}\n');
      const trashTemp = join(trashReal, "meta.json.tmp");
      legacyFile(trashTemp, "tmp\n");

      /** @type {string[]} */
      const warnings = [];
      const ok = await initializePrivateStorage(dataRoot, {
        warn(/** @type {unknown} */ message) {
          warnings.push(String(message));
        },
      });
      assert.equal(ok, true);
      assert.ok(warnings.length > 0, "unknown top-level entries should be warned about");
      assertMode(artifacts, 0o700);
      assertMode(trash, 0o700);
      // 未知项全部保持原权限/内容/链接目标不变。
      assertMode(unknownBefore, 0o755, "unknown non-dot dir");
      assertMode(unknownBeforeFile, 0o644);
      assertMode(unknownNotes, 0o755, "unknown notes dir");
      assertMode(unknownNotesFile, 0o644);
      assertMode(unknownReadme, 0o644, "unknown top-level file");
      assert.equal(readFileSync(unknownReadme, "utf8"), "README\n");
      assert.equal(lstatSync(unknownLink).isSymbolicLink(), true);
      assertMode(outsideDir, 0o755, "unknown symlink target");
      assertMode(outsideFile, 0o644);
      assert.equal(readFileSync(outsideFile, "utf8"), "SECRET\n");
      assertMode(unknownAfter, 0o755, "unknown dir after known");
      assertMode(unknownAfterFile, 0o644);
      assertMode(unknownChild, 0o644, "unknown child inside real artifact");
      assert.equal(readFileSync(unknownChild, "utf8"), "KEEP\n");

      // 真实条目：目录 0700，已知文件 0600，内容/mtime 不变。
      assertMode(realA, 0o700);
      assertMode(realAMeta, 0o600);
      assert.equal(readFileSync(realAMeta, "utf8"), realAContent);
      assert.equal(mtimeOf(realAMeta), realAMtime);
      assertMode(join(realA, "notes.json"), 0o600);
      assertMode(join(realA, "v1.html"), 0o600);
      assertMode(realATmp, 0o600);
      assertMode(realB, 0o700);
      assertMode(realBVersion, 0o600);
      assertMode(trashUnknown, 0o755, "unknown trash non-dot dir");
      assertMode(trashUnknownFile, 0o644);
      assertMode(trashReadme, 0o644);
      assert.equal(lstatSync(trashUnknownLink).isSymbolicLink(), true);
      assertMode(outsideDir, 0o755);
      assertMode(trashReal, 0o700);
      assertMode(trashMeta, 0o600);
      assertMode(trashTemp, 0o600);
      assertMode(dataRoot, 0o755);
    }),
);

test(
  "迁移：不可读未知顶层目录（0000）告警跳过，不使初始化失败、不中断真实条目",
  { skip: SKIP_UNREADABLE },
  async () =>
    withUmask022(async () => {
      const { dataRoot, artifacts, trash } = makeLayout("dsh-art-unreadable-");
      mkdirSync(artifacts);
      chmodSync(artifacts, 0o755);
      mkdirSync(trash);
      chmodSync(trash, 0o755);
      const unreadable = join(artifacts, "unreadable-unknown");
      mkdirSync(unreadable);
      const unreadableMeta = join(unreadable, "meta.json");
      legacyFile(unreadableMeta, "{}\n");
      chmodSync(unreadable, 0o000);
      const unreadableTrash = join(trash, "unreadable-trash-entry");
      mkdirSync(unreadableTrash);
      const unreadableTrashMeta = join(unreadableTrash, "meta.json");
      legacyFile(unreadableTrashMeta, "{}\n");
      chmodSync(unreadableTrash, 0o000);

      const real = seedArtifact(artifacts, "real-555555", "<h1>real</h1>");
      chmodSync(real, 0o755);
      chmodSync(join(real, "meta.json"), 0o644);
      chmodSync(join(real, "v1.html"), 0o644);
      const realTrash = join(trash, "real-555555.abc");
      mkdirSync(realTrash);
      chmodSync(realTrash, 0o755);
      const realTrashMeta = join(realTrash, "meta.json");
      legacyFile(realTrashMeta, "{}\n");

      /** @type {string[]} */
      const warnings = [];
      try {
        const ok = await initializePrivateStorage(dataRoot, {
          warn(/** @type {unknown} */ message) {
            warnings.push(String(message));
          },
        });
        assert.equal(ok, true);
        assert.ok(
          warnings.some((message) => /skipping unreadable top-level entry/u.test(message)),
          "unreadable directory should be warned about",
        );
        assertMode(unreadable, 0o000, "unreadable unknown dir is not chmod'ed");
        assertMode(unreadableTrash, 0o000, "unreadable unknown trash dir is not chmod'ed");
        assertMode(real, 0o700, "real artifact after unreadable entry still tightened");
        assertMode(join(real, "meta.json"), 0o600);
        assertMode(join(real, "v1.html"), 0o600);
        assertMode(realTrash, 0o700, "real trash entry still tightened");
        assertMode(realTrashMeta, 0o600);
      } finally {
        chmodSync(unreadable, 0o700);
        chmodSync(unreadableTrash, 0o700);
      }
      assertMode(unreadableMeta, 0o644, "unreadable unknown file untouched");
      assertMode(unreadableTrashMeta, 0o644, "unreadable unknown trash file untouched");
    }),
);

test("危险根防线：拒绝文件系统根/home/公共 DSH 根作为插件私有根；dataRoot 共享根仍允许", {
  skip: SKIP_POSIX,
}, async () => {
  const home = resolve(homedir());
  /** @param {string} target */
  const rejectsUnsafe = (target) => {
    assert.throws(
      () => assertPrivateRootSafe(target),
      (error) =>
        isArtifactsStorageError(error) &&
        /** @type {any} */ (error).code === "artifacts-storage-unsafe-root",
      `expected unsafe root: ${target}`,
    );
  };
  rejectsUnsafe("/");
  rejectsUnsafe(home);
  rejectsUnsafe(join(home, ".dsh"));
  rejectsUnsafe(resolveDataRoot(undefined));
  rejectsUnsafe("/artifacts");
  rejectsUnsafe(join(home, "artifacts"));
  const dataRoot = tempDir("dsh-art-safe-root-");
  assert.doesNotThrow(() => assertPrivateRootSafe(join(dataRoot, "artifacts")));
  assert.doesNotThrow(() => assertPrivateRootSafe(join(dataRoot, "artifacts-trash")));

  // canonical 防线：dataRoot 路径中的符号链接指向 home/根时，<link>/artifacts 也必须拒绝。
  const linkBase = tempDir("dsh-art-safe-links-");
  const homeLink = join(linkBase, "home-link");
  symlinkSync(homedir(), homeLink, "dir");
  rejectsUnsafe(join(homeLink, "artifacts"));
  const rootLink = join(linkBase, "root-link");
  symlinkSync("/", rootLink, "dir");
  rejectsUnsafe(join(rootLink, "artifacts"));
  // 初始化回归只在进程内 fake HOME 上执行，绝不对真实 home 路径调用初始化。
  const fakeBase = tempDir("dsh-art-safe-fakehome-");
  const fakeHome = join(fakeBase, "home");
  mkdirSync(fakeHome);
  chmodSync(fakeHome, 0o755);
  const fakeHomeLink = join(fakeBase, "home-link");
  symlinkSync(fakeHome, fakeHomeLink, "dir");
  const previousHome = process.env.HOME;
  process.env.HOME = fakeHome;
  try {
    assert.equal(resolve(homedir()), resolve(fakeHome), "HOME override should isolate homedir()");
    rejectsUnsafe(join(fakeHomeLink, "artifacts"));
    assert.equal(await initializePrivateStorage(fakeHomeLink, { warn() {} }), false);
    assert.equal(existsSync(join(fakeHome, "artifacts")), false);
    assertMode(fakeHome, 0o755, "fake home untouched");
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  }

  // dataRoot 符号链接指向公共 DSH 根的父目录，使 <link>/artifacts 撞上 DSH 根：canonical 拒绝。
  const collisionBase = tempDir("dsh-art-safe-canonical-");
  const collisionShared = join(collisionBase, "shared");
  const collisionRoot = join(collisionShared, "artifacts");
  mkdirSync(collisionRoot, { recursive: true });
  chmodSync(collisionRoot, 0o755);
  writeFileSync(join(collisionRoot, "marker.txt"), "canonical-keep\n");
  const linkToSharedParent = join(collisionBase, "shared-link");
  symlinkSync(collisionShared, linkToSharedParent, "dir");
  const previousForCanonical = process.env.DSH_HOME;
  process.env.DSH_HOME = collisionRoot;
  try {
    rejectsUnsafe(join(linkToSharedParent, "artifacts"));
    assert.equal(await initializePrivateStorage(linkToSharedParent, { warn() {} }), false);
    assertMode(collisionRoot, 0o755, "canonical shared-root collision untouched");
    assert.equal(readFileSync(join(collisionRoot, "marker.txt"), "utf8"), "canonical-keep\n");
  } finally {
    if (previousForCanonical === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousForCanonical;
  }

  // DSH_HOME 恰好等于插件目录时（dataRoot 的父目录下 artifacts 撞公共根）拒绝且不改目录。
  const base = tempDir("dsh-art-safe-env-");
  const shared = join(base, "shared");
  const collision = join(shared, "artifacts");
  mkdirSync(collision, { recursive: true });
  chmodSync(collision, 0o755);
  writeFileSync(join(collision, "marker.txt"), "keep\n");
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = collision;
  try {
    assert.equal(await initializePrivateStorage(shared, { warn() {} }), false);
    assertMode(collision, 0o755, "shared-root collision untouched");
    assert.equal(readFileSync(join(collision, "marker.txt"), "utf8"), "keep\n");
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  }
});

// ---------------------------------------------------------------------------
// 守卫：读写符号链接/越界/硬链接，原子写与独占发布
// ---------------------------------------------------------------------------
test(
  "守卫：读取 symlink/越界/非普通 fail-closed；缺失返回 null；硬链接只读；写入/原子写/发布拒绝硬链接",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const base = tempDir("dsh-art-guards-");
      const dataRoot = join(base, "shared");
      mkdirSync(dataRoot);
      chmodSync(dataRoot, 0o755);
      const outsideDir = join(base, "outside");
      mkdirSync(outsideDir);
      chmodSync(outsideDir, 0o755);
      const secret = join(outsideDir, "secret.txt");
      legacyFile(secret, "SECRET\n");

      await ensurePrivateAreaDir(dataRoot, "artifacts");
      assertMode(join(dataRoot, "artifacts"), 0o700);
      // 缺失语义。
      assert.equal(await readPrivateAreaFileBytes(dataRoot, "artifacts", "ghost/meta.json"), null);
      assert.equal(await statPrivateAreaFile(dataRoot, "artifacts", "ghost/meta.json"), null);
      assert.equal(await assertPrivateAreaDir(dataRoot, "artifacts", "ghost"), false);
      assert.deepEqual(await readdirPrivateArea(dataRoot, "artifacts"), []);
      assert.deepEqual(await readdirPrivateArea(dataRoot, "trash"), []);
      assert.equal(await lstatPrivateAreaEntry(dataRoot, "artifacts", "ghost"), null);

      // 真实文件 + 符号链接文件/目录。
      const id = "id-111111";
      const dir = join(dataRoot, "artifacts", id);
      await ensurePrivateAreaDir(dataRoot, "artifacts", id);
      assertMode(dir, 0o700);
      const real = join(dir, "real.json");
      await writePrivateAreaJsonAtomic(dataRoot, "artifacts", `${id}/real.json`, { ok: true });
      assertMode(real, 0o600);
      assert.deepEqual(JSON.parse(readFileSync(real, "utf8")), { ok: true });
      assert.equal(
        (await readPrivateAreaFileBytes(dataRoot, "artifacts", `${id}/real.json`))?.toString(
          "utf8",
        ),
        '{\n  "ok": true\n}\n',
      );

      symlinkSync(secret, join(dir, "meta.json"), "file");
      await rejectsStorage(
        () => readPrivateAreaFileBytes(dataRoot, "artifacts", `${id}/meta.json`),
        "artifacts-storage-symlink",
      );
      await rejectsStorage(
        () => statPrivateAreaFile(dataRoot, "artifacts", `${id}/meta.json`),
        "artifacts-storage-symlink",
      );
      symlinkSync(outsideDir, join(dataRoot, "artifacts", "linkdir"), "dir");
      await rejectsStorage(
        () => readPrivateAreaFileBytes(dataRoot, "artifacts", "linkdir/secret.txt"),
        "artifacts-storage-symlink",
      );
      await rejectsStorage(
        () => ensurePrivateAreaDir(dataRoot, "artifacts", "linkdir"),
        "artifacts-storage-symlink",
      );
      assertMode(outsideDir, 0o755, "symlink dir target untouched");
      // 越界（相对/绝对）。
      await rejectsStorage(
        () => readPrivateAreaFileBytes(dataRoot, "artifacts", "../outside/secret.txt"),
        "artifacts-storage-outside-root",
      );
      await rejectsStorage(
        () => readPrivateAreaFileBytes(dataRoot, "artifacts", secret),
        "artifacts-storage-outside-root",
      );
      await rejectsStorage(
        () => writePrivateAreaFileAtomic(dataRoot, "artifacts", "../outside/evil.txt", "EVIL"),
        "artifacts-storage-outside-root",
      );
      assert.equal(existsSync(join(base, "outside", "evil.txt")), false);
      // 非普通文件。
      mkdirSync(join(dir, "dirfile"));
      await rejectsStorage(
        () => readPrivateAreaFileBytes(dataRoot, "artifacts", `${id}/dirfile`),
        "artifacts-storage-not-file",
      );
      await rejectsStorage(
        () => statPrivateAreaFile(dataRoot, "artifacts", `${id}/dirfile`),
        "artifacts-storage-not-file",
      );
      await rejectsStorage(
        () => writePrivateAreaJsonAtomic(dataRoot, "artifacts", `${id}/dirfile`, { x: 1 }),
        "artifacts-storage-not-file",
      );
      await rejectsStorage(
        () =>
          publishPrivateAreaFileExclusive(dataRoot, "artifacts", `${id}/dirfile`, Buffer.from("x")),
        "artifacts-storage-not-file",
      );

      // 硬链接：只读允许且不改 inode/mode/nlink；写入、原子写、独占发布全部拒绝。
      const hardOutside = join(outsideDir, "hard.txt");
      legacyFile(hardOutside, "HARD\n", 0o644);
      const hardInside = join(dir, "hard.json");
      linkSync(hardOutside, hardInside);
      const readHard = await readPrivateAreaFileBytes(dataRoot, "artifacts", `${id}/hard.json`);
      assert.equal(readHard?.toString("utf8"), "HARD\n");
      const hardStat = await statPrivateAreaFile(dataRoot, "artifacts", `${id}/hard.json`);
      assert.equal(hardStat?.nlink, 2);
      assertMode(hardOutside, 0o644, "hard-link target mode unchanged after read");
      await rejectsStorage(
        () => writePrivateAreaFileAtomic(dataRoot, "artifacts", `${id}/hard.json`, "CHANGED"),
        "artifacts-storage-hardlink",
      );
      await rejectsStorage(
        () =>
          writePrivateAreaJsonAtomic(dataRoot, "artifacts", `${id}/hard.json`, { changed: true }),
        "artifacts-storage-hardlink",
      );
      await rejectsStorage(
        () =>
          publishPrivateAreaFileExclusive(
            dataRoot,
            "artifacts",
            `${id}/hard.json`,
            Buffer.from("X"),
          ),
        "artifacts-storage-hardlink",
      );
      assert.equal(readFileSync(hardOutside, "utf8"), "HARD\n");
      assertMode(hardOutside, 0o644, "hard-link target mode unchanged after rejected writes");
      assert.equal(statSync(hardOutside).nlink, 2);

      // 原子写新建/覆盖：0600、无临时残留；父目录 0700。
      const other = join(dataRoot, "artifacts", "id-222222");
      await ensurePrivateAreaDir(dataRoot, "artifacts", "id-222222");
      const textFile = join(other, "payload.txt");
      legacyFile(textFile, "old\n", 0o644);
      await writePrivateAreaFileAtomic(dataRoot, "artifacts", "id-222222/payload.txt", "new\n");
      assertMode(textFile, 0o600);
      assert.equal(readFileSync(textFile, "utf8"), "new\n");
      await writePrivateAreaJsonAtomic(dataRoot, "artifacts", "id-333333/nested/meta.json", {
        n: 1,
      });
      assertMode(join(dataRoot, "artifacts", "id-333333"), 0o700);
      assertMode(join(dataRoot, "artifacts", "id-333333", "nested"), 0o700);
      assertMode(join(dataRoot, "artifacts", "id-333333", "nested", "meta.json"), 0o600);
      for (const name of readdirSync(other).concat(
        readdirSync(join(dataRoot, "artifacts", "id-333333", "nested")),
      )) {
        assert.equal(isTempSibling(name), false, `unexpected temp leftover: ${name}`);
      }

      // 独占发布：新文件 0600；已存在保留真实 EEXIST 且内容不变；symlink 目标拒绝。
      const versionRel = "id-222222/v1.html";
      const versionFile = join(dataRoot, "artifacts", versionRel);
      await publishPrivateAreaFileExclusive(
        dataRoot,
        "artifacts",
        versionRel,
        Buffer.from("<h1>one</h1>"),
      );
      assertMode(versionFile, 0o600);
      assert.equal(readFileSync(versionFile, "utf8"), "<h1>one</h1>");
      await assert.rejects(
        () =>
          publishPrivateAreaFileExclusive(
            dataRoot,
            "artifacts",
            versionRel,
            Buffer.from("<h1>two</h1>"),
          ),
        (error) => /** @type {any} */ (error)?.code === "EEXIST",
      );
      assert.equal(readFileSync(versionFile, "utf8"), "<h1>one</h1>");
      const symlinkVersion = join(other, "v2.html");
      symlinkSync(secret, symlinkVersion, "file");
      await rejectsStorage(
        () =>
          publishPrivateAreaFileExclusive(
            dataRoot,
            "artifacts",
            "id-222222/v2.html",
            Buffer.from("X"),
          ),
        "artifacts-storage-symlink",
      );
      assert.equal(readFileSync(secret, "utf8"), "SECRET\n");
      assertMode(secret, 0o644);
      assert.equal(lstatSync(symlinkVersion).isSymbolicLink(), true);
      for (const name of readdirSync(other)) {
        assert.equal(isTempSibling(name), false, `unexpected temp leftover after publish: ${name}`);
      }
    }),
);

test(
  "守卫：move/remove 只动插件目录，拒绝目标 symlink；内部 symlink 只 unlink 自身",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const base = tempDir("dsh-art-move-");
      const dataRoot = join(base, "shared");
      mkdirSync(dataRoot);
      chmodSync(dataRoot, 0o755);
      const outsideDir = join(base, "outside");
      mkdirSync(outsideDir);
      chmodSync(outsideDir, 0o755);
      const victim = join(outsideDir, "victim.txt");
      legacyFile(victim, "VICTIM\n", 0o644);

      await ensurePrivateAreaDir(dataRoot, "artifacts");
      await ensurePrivateAreaDir(dataRoot, "trash");
      await ensurePrivateAreaDir(dataRoot, "artifacts", "src-111111");
      const src = join(dataRoot, "artifacts", "src-111111");
      await writePrivateAreaJsonAtomic(dataRoot, "artifacts", "src-111111/meta.json", {
        id: "src-111111",
      });
      const internalLink = join(src, "bad-link");
      symlinkSync(victim, internalLink, "file");

      await movePrivateAreaEntry(dataRoot, "artifacts", "src-111111", "trash", "src-111111");
      assert.equal(existsSync(src), false);
      const trashRoot = join(dataRoot, "artifacts-trash");
      assertMode(trashRoot, 0o700);
      assertMode(join(trashRoot, "src-111111"), 0o700);
      assertMode(join(trashRoot, "src-111111", "meta.json"), 0o600);
      assert.equal(lstatSync(join(trashRoot, "src-111111", "bad-link")).isSymbolicLink(), true);

      // 目标已存在 / 目标 symlink：拒绝，源与外部都不动。
      await ensurePrivateAreaDir(dataRoot, "artifacts", "live-222222");
      await rejectsStorage(
        () => movePrivateAreaEntry(dataRoot, "trash", "src-111111", "artifacts", "live-222222"),
        "artifacts-storage-target-exists",
      );
      assert.equal(existsSync(join(trashRoot, "src-111111", "meta.json")), true);
      const targetLink = join(dataRoot, "artifacts", "target-link");
      symlinkSync(outsideDir, targetLink, "dir");
      await rejectsStorage(
        () => movePrivateAreaEntry(dataRoot, "trash", "src-111111", "artifacts", "target-link"),
        "artifacts-storage-symlink",
      );
      assertMode(outsideDir, 0o755);
      assert.equal(existsSync(join(trashRoot, "src-111111", "meta.json")), true);

      // 源 symlink / 越界拒绝。
      symlinkSync(outsideDir, join(trashRoot, "link-key"), "dir");
      await rejectsStorage(
        () => movePrivateAreaEntry(dataRoot, "trash", "link-key", "artifacts", "restored"),
        "artifacts-storage-symlink",
      );
      assert.equal(lstatSync(join(trashRoot, "link-key")).isSymbolicLink(), true);
      assertMode(outsideDir, 0o755);
      await rejectsStorage(
        () => movePrivateAreaEntry(dataRoot, "trash", "src-111111", "artifacts", "../outside/evil"),
        "artifacts-storage-outside-root",
      );
      assert.equal(existsSync(join(base, "outside", "evil")), false);

      // 正常移回。
      await movePrivateAreaEntry(dataRoot, "trash", "src-111111", "artifacts", "restored-333333");
      assertMode(join(dataRoot, "artifacts", "restored-333333"), 0o700);
      assert.equal(existsSync(join(trashRoot, "src-111111")), false);

      // remove：目标 symlink 拒绝；内部 symlink 只 unlink 自身，不跟外部目标。
      await ensurePrivateAreaDir(dataRoot, "trash", "purge-444444");
      const purgeDir = join(trashRoot, "purge-444444");
      await writePrivateAreaJsonAtomic(dataRoot, "trash", "purge-444444/meta.json", {
        id: "purge-444444",
      });
      symlinkSync(victim, join(purgeDir, "bad-link"), "file");
      assert.equal(await removePrivateAreaEntry(dataRoot, "trash", "purge-444444"), true);
      assert.equal(existsSync(purgeDir), false);
      assert.equal(readFileSync(victim, "utf8"), "VICTIM\n");
      assertMode(victim, 0o644);
      assert.equal(lstatSync(join(outsideDir, "victim.txt")).isFile(), true);

      symlinkSync(outsideDir, join(trashRoot, "entry-link"), "dir");
      await rejectsStorage(
        () => removePrivateAreaEntry(dataRoot, "trash", "entry-link"),
        "artifacts-storage-symlink",
      );
      assert.equal(lstatSync(join(trashRoot, "entry-link")).isSymbolicLink(), true);
      assertMode(outsideDir, 0o755);
      assert.equal(await removePrivateAreaEntry(dataRoot, "trash", "missing-entry"), false);
      await rejectsStorage(
        () => removePrivateAreaEntry(dataRoot, "trash", "../outside/victim.txt"),
        "artifacts-storage-outside-root",
      );
      assert.equal(readFileSync(victim, "utf8"), "VICTIM\n");
    }),
);

test(
  "守卫并发：并发初始化与首写不丢数据；独占发布一成一 EEXIST；并发 ensure 目录",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const base = tempDir("dsh-art-concurrent-");
      const dataRoot = join(base, "shared");
      const writes = Array.from({ length: 6 }, (_, index) => index);
      const results = await Promise.all([
        initializePrivateStorage(dataRoot, { warn() {} }),
        initializePrivateStorage(dataRoot, { warn() {} }),
        ensurePrivateAreaDir(dataRoot, "artifacts"),
        ...writes.map((index) =>
          writePrivateAreaJsonAtomic(dataRoot, "artifacts", `id-${index}/meta.json`, {
            id: `id-${index}`,
            index,
          }),
        ),
        ...writes.map((index) => ensurePrivateAreaDir(dataRoot, "artifacts", `id-${index}`)),
      ]);
      assert.equal(results[0], true);
      assert.equal(results[1], true);
      assertMode(join(dataRoot, "artifacts"), 0o700);
      for (const index of writes) {
        const dir = join(dataRoot, "artifacts", `id-${index}`);
        assertMode(dir, 0o700);
        const file = join(dir, "meta.json");
        assertMode(file, 0o600);
        assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
          id: `id-${index}`,
          index,
        });
      }

      // 同一目标并发独占发布：一个成功，另一个拿到真实 EEXIST；最终文件是赢家的完整字节。
      const one = Buffer.from("<h1>one</h1>");
      const two = Buffer.from("<h1>two</h1>");
      const settled = await Promise.allSettled([
        publishPrivateAreaFileExclusive(dataRoot, "artifacts", "id-0/v1.html", one),
        publishPrivateAreaFileExclusive(dataRoot, "artifacts", "id-0/v1.html", two),
      ]);
      const fulfilled = settled.filter((item) => item.status === "fulfilled");
      const rejected = settled.filter((item) => item.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      const failure = /** @type {PromiseRejectedResult} */ (rejected[0]).reason;
      assert.equal(/** @type {any} */ (failure)?.code, "EEXIST");
      const finalVersion = join(dataRoot, "artifacts", "id-0", "v1.html");
      assertMode(finalVersion, 0o600);
      const winner = settled[0].status === "fulfilled" ? "<h1>one</h1>" : "<h1>two</h1>";
      assert.equal(readFileSync(finalVersion, "utf8"), winner);
      for (const name of readdirSync(join(dataRoot, "artifacts", "id-0"))) {
        assert.equal(isTempSibling(name), false, `unexpected temp leftover: ${name}`);
      }
    }),
);

// ---------------------------------------------------------------------------
// 真实 store：权限、normal/回收站路径、symlink/硬链接 fail-closed
// ---------------------------------------------------------------------------
test(
  "真实 store：create/append/archive/notes 权限 0700/0600、原子写无临时残留、metadata/版本可读",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root, store } = await makeStore("dsh-art-store-perm-");
      const meta = await store.create({ title: "Private", html: "<h1>v1</h1>" });
      const artifactsRoot = join(root, "artifacts");
      const dir = join(artifactsRoot, meta.id);
      assertMode(artifactsRoot, 0o700);
      assertMode(dir, 0o700);
      assertMode(join(dir, "meta.json"), 0o600);
      assertMode(join(dir, "v1.html"), 0o600);
      assert.deepEqual(await store.readNotes(meta.id), []);

      const second = await store.append(meta.id, { html: "<h1>v2</h1>" });
      assert.equal(second.latest, 2);
      assertMode(join(dir, "meta.json"), 0o600);
      assertMode(join(dir, "v2.html"), 0o600);
      assert.equal((await store.read(meta.id))?.html, "<h1>v2</h1>");

      await store.writeNotes(meta.id, [{ version: 2, text: "note", createdAt: 1, author: "" }]);
      assertMode(join(dir, "notes.json"), 0o600);
      assert.equal((await store.readNotes(meta.id)).length, 1);
      assert.equal((await store.readNotes(meta.id))[0]?.text, "note");

      const archived = await store.archive(meta.id, true);
      assert.equal(archived?.archived, true);
      assertMode(join(dir, "meta.json"), 0o600);
      for (const name of readdirSync(dir)) {
        assert.equal(isTempSibling(name), false, `no temp leftovers: ${name}`);
        if (["meta.json", "notes.json"].includes(name) || /^v\d+\.[a-z0-9]+$/u.test(name)) {
          assertMode(join(dir, name), 0o600, `known private file ${name}`);
        }
      }
      assert.equal(existsSync(join(root, "artifacts-trash")), false);

      // 已有旧权限（0755/0644）再经 store 写入：父目录被收紧 0700，目标最终 0600。
      chmodSync(dir, 0o755);
      chmodSync(join(dir, "meta.json"), 0o644);
      await store.archive(meta.id, false);
      assertMode(dir, 0o700);
      assertMode(join(dir, "meta.json"), 0o600);
    }),
);

test(
  "真实 store：remove/listTrash/restore/purge 正常回收站操作保留 0700/0600，未知条目保留",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root, store } = await makeStore("dsh-art-store-trash-");
      const meta = await store.create({ title: "Trash", html: "<h1>v1</h1>" });
      await store.append(meta.id, { html: "<h1>v2</h1>" });
      await store.writeNotes(meta.id, [{ version: 2, text: "keep", createdAt: 1, author: "" }]);

      assert.equal(await store.remove(meta.id), true);
      const trashRoot = join(root, "artifacts-trash");
      const trashed = join(trashRoot, meta.id);
      assert.equal(existsSync(join(root, "artifacts", meta.id)), false);
      assertMode(trashRoot, 0o700);
      assertMode(trashed, 0o700);
      for (const name of ["meta.json", "notes.json", "v1.html", "v2.html"]) {
        assertMode(join(trashed, name), 0o600);
      }
      const rows = await store.listTrash();
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.trashKey, meta.id);

      // 未知/隐藏条目保留；listTrash 不删除也不把它们当工件。
      const unknown = join(trashRoot, "unknown-dir");
      mkdirSync(unknown);
      legacyFile(join(unknown, "junk.txt"), "JUNK\n");
      chmodSync(unknown, 0o755);
      const hidden = join(trashRoot, ".hidden");
      mkdirSync(hidden);
      chmodSync(hidden, 0o755);
      const outside = join(root, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const outsideFile = join(outside, "victim.txt");
      legacyFile(outsideFile, "VICTIM\n");
      symlinkSync(outside, join(trashRoot, "link-entry"), "dir");

      assert.equal((await store.listTrash()).length, 1);
      assert.equal(existsSync(unknown), true);
      assertMode(join(unknown, "junk.txt"), 0o644);
      assert.equal(lstatSync(join(trashRoot, "link-entry")).isSymbolicLink(), true);
      assert.equal(await store.purge("unknown-dir"), false);
      assert.equal(existsSync(unknown), true);
      await rejectsStorage(() => store.purge("link-entry"), "artifacts-storage-symlink");
      assert.equal(lstatSync(join(trashRoot, "link-entry")).isSymbolicLink(), true);
      assertMode(outside, 0o755);
      assert.equal(readFileSync(outsideFile, "utf8"), "VICTIM\n");

      // restore 正常路径：回原 id，目录/文件权限恢复 0700/0600。
      assert.equal(await store.restore(meta.id), true);
      const restored = join(root, "artifacts", meta.id);
      assertMode(restored, 0o700);
      assertMode(join(restored, "meta.json"), 0o600);
      assertMode(join(restored, "v2.html"), 0o600);
      assert.equal((await store.readNotes(meta.id))[0]?.text, "keep");
      assert.equal(await store.restore(meta.id), false);

      // purge 正常路径：清回收站；未知/隐藏/symlink 仍保留。
      await store.remove(meta.id);
      const beforePurge = await store.listTrash();
      assert.equal(beforePurge.length, 1);
      // 条目内放一个符号链接：purge 只 unlink 链接本身，不跟外部目标。
      symlinkSync(outsideFile, join(trashRoot, meta.id, "bad-link"), "file");
      assert.equal(await store.purge(meta.id), true);
      assert.equal(existsSync(join(trashRoot, meta.id)), false);
      assert.equal(existsSync(unknown), true);
      assert.equal(existsSync(hidden), true);
      assert.equal(readFileSync(outsideFile, "utf8"), "VICTIM\n");
      assertMode(outsideFile, 0o644);
      assert.deepEqual(
        (await store.listTrash()).map((row) => row.trashKey),
        [],
      );
    }),
);

test(
  "真实 store：symlink/硬链接/越界 fail-closed 不读不改外部目标；library 返回 artifacts/failed 信封",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const base = tempDir("dsh-art-store-attack-");
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const outsideArtifacts = join(outside, "fake-artifacts");
      const escapeId = "escape-111111";
      const escapeDir = seedArtifact(outsideArtifacts, escapeId, "<h1>SECRET-VERSION</h1>");
      chmodSync(outsideArtifacts, 0o755);
      chmodSync(escapeDir, 0o755);
      chmodSync(join(escapeDir, "meta.json"), 0o644);
      chmodSync(join(escapeDir, "v1.html"), 0o644);
      const secretMeta = join(escapeDir, "meta.json");
      const outsideMetaText = readFileSync(secretMeta, "utf8");

      const root = join(base, "root");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const artifactsRoot = join(root, "artifacts");
      symlinkSync(outsideArtifacts, artifactsRoot, "dir");
      const store = createArtifactStore({ root });
      const library = createArtifactLibrary({ store });
      await rejectsStorage(() => store.readMeta(escapeId), "artifacts-storage-symlink");
      await rejectsStorage(() => store.list(), "artifacts-storage-symlink");
      await rejectsStorage(() => store.read(escapeId), "artifacts-storage-symlink");
      await rejectsStorage(
        () => store.create({ title: "x", html: "<p>x</p>" }),
        "artifacts-storage-symlink",
      );
      const failed = await library.list({});
      assert.equal(failed.ok, false);
      assert.equal(failed.code, "artifacts/failed");
      assert.equal(JSON.stringify(failed).includes("SECRET-VERSION"), false);
      assert.equal(lstatSync(artifactsRoot).isSymbolicLink(), true);
      assertMode(outsideArtifacts, 0o755);
      assertMode(escapeDir, 0o755);
      assertMode(secretMeta, 0o644);
      assert.equal(readFileSync(secretMeta, "utf8"), outsideMetaText);
      assert.equal(readFileSync(join(escapeDir, "v1.html"), "utf8"), "<h1>SECRET-VERSION</h1>");

      // 换回真实私有根，测 artifact 目录 / meta / notes / version 的 symlink 与硬链接。
      rmSync(artifactsRoot, { force: true });
      await ensurePrivateAreaDir(root, "artifacts");
      const meta = await store.create({ title: "Target", kind: "markdown", content: "# safe" });
      const dir = join(artifactsRoot, meta.id);
      const outsideLinkDir = join(outside, "linked-artifact");
      seedArtifact(outside, "linked-artifact", "# OUTSIDE", "md");
      chmodSync(outsideLinkDir, 0o755);

      // artifact 目录换成 symlink：readMeta/read/remove fail-closed；list 跳过不跟。
      const savedDir = join(base, "saved-artifact");
      rmSync(savedDir, { recursive: true, force: true });
      // 先复制真实目录到别处，再替换成 symlink（避免破坏原目录做后续测试）。
      mkdirSync(savedDir);
      writeFileSync(join(savedDir, "meta.json"), readFileSync(join(dir, "meta.json")));
      writeFileSync(join(savedDir, "v1.md"), readFileSync(join(dir, "v1.md")));
      chmodSync(savedDir, 0o700);
      rmSync(dir, { recursive: true, force: true });
      symlinkSync(outsideLinkDir, dir, "dir");
      await rejectsStorage(() => store.readMeta(meta.id), "artifacts-storage-symlink");
      await rejectsStorage(() => store.read(meta.id), "artifacts-storage-symlink");
      await rejectsStorage(() => store.remove(meta.id), "artifacts-storage-symlink");
      assert.equal((await store.list()).length, 0);
      assert.equal(lstatSync(dir).isSymbolicLink(), true);
      assertMode(outsideLinkDir, 0o755);
      assert.equal(readFileSync(join(outsideLinkDir, "v1.md"), "utf8"), "# OUTSIDE");
      rmSync(dir, { force: true });
      mkdirSync(dir);
      chmodSync(dir, 0o700);
      writeFileSync(join(dir, "meta.json"), readFileSync(join(savedDir, "meta.json")));
      writeFileSync(join(dir, "v1.md"), readFileSync(join(savedDir, "v1.md")));
      chmodSync(join(dir, "meta.json"), 0o600);
      chmodSync(join(dir, "v1.md"), 0o600);

      // meta.json 是 symlink：不读目标、不改权限；library 信封是 artifacts/failed。
      const outsideMeta = join(outside, "meta.json");
      writeFileSync(outsideMeta, outsideMetaText);
      chmodSync(outsideMeta, 0o644);
      rmSync(join(dir, "meta.json"));
      symlinkSync(outsideMeta, join(dir, "meta.json"), "file");
      await rejectsStorage(() => store.readMeta(meta.id), "artifacts-storage-symlink");
      await rejectsStorage(() => store.list(), "artifacts-storage-symlink");
      const latestFail = await library.latest({ id: meta.id });
      assert.equal(latestFail.ok, false);
      assert.equal(latestFail.code, "artifacts/failed");
      assertMode(outsideMeta, 0o644);
      assert.equal(readFileSync(outsideMeta, "utf8"), outsideMetaText);
      rmSync(join(dir, "meta.json"), { force: true });
      writeFileSync(join(dir, "meta.json"), readFileSync(join(savedDir, "meta.json")));
      chmodSync(join(dir, "meta.json"), 0o600);

      // notes.json 是 symlink：readNotes/writeNotes fail-closed，外部不变。
      const outsideNotes = join(outside, "notes.json");
      writeFileSync(outsideNotes, "[]\n");
      chmodSync(outsideNotes, 0o644);
      symlinkSync(outsideNotes, join(dir, "notes.json"), "file");
      await rejectsStorage(() => store.readNotes(meta.id), "artifacts-storage-symlink");
      await rejectsStorage(
        () => store.writeNotes(meta.id, [{ version: 1, text: "x", createdAt: 1, author: "" }]),
        "artifacts-storage-symlink",
      );
      assert.equal(readFileSync(outsideNotes, "utf8"), "[]\n");
      assertMode(outsideNotes, 0o644);
      rmSync(join(dir, "notes.json"), { force: true });

      // 版本文件是 symlink：read fail-closed，不返回外部目标内容。
      const outsideVersion = join(outside, "version.md");
      writeFileSync(outsideVersion, "# SECRET-VERSION\n");
      chmodSync(outsideVersion, 0o644);
      rmSync(join(dir, "v1.md"));
      symlinkSync(outsideVersion, join(dir, "v1.md"), "file");
      await rejectsStorage(() => store.read(meta.id), "artifacts-storage-symlink");
      assert.equal(readFileSync(outsideVersion, "utf8"), "# SECRET-VERSION\n");
      assertMode(outsideVersion, 0o644);
      rmSync(join(dir, "v1.md"), { force: true });
      writeFileSync(join(dir, "v1.md"), readFileSync(join(savedDir, "v1.md")));
      chmodSync(join(dir, "v1.md"), 0o600);

      // meta.json 是硬链接：读允许，写（archive）拒绝且外部 inode 不变。
      const hardMetaOutside = join(outside, "hard-meta.json");
      writeFileSync(hardMetaOutside, readFileSync(join(dir, "meta.json")));
      chmodSync(hardMetaOutside, 0o644);
      rmSync(join(dir, "meta.json"));
      linkSync(hardMetaOutside, join(dir, "meta.json"));
      assert.equal((await store.readMeta(meta.id))?.id, meta.id);
      await rejectsStorage(() => store.archive(meta.id, true), "artifacts-storage-hardlink");
      assertMode(hardMetaOutside, 0o644);
      assert.equal(
        readFileSync(hardMetaOutside, "utf8"),
        readFileSync(join(savedDir, "meta.json"), "utf8"),
      );
      assert.equal(statSync(hardMetaOutside).nlink, 2);

      // 越界 id：artifacts/invalid，且外部目录未被读取/改动。
      await assert.rejects(
        () => store.readMeta("../outside/escape-111111"),
        (error) => error instanceof ArtifactError && error.code === "artifacts/invalid",
      );
      assertMode(outsideArtifacts, 0o755);
      assertMode(outsideLinkDir, 0o755);
    }),
);

test(
  "真实 store：remove/restore/purge 拒绝 symlink root/条目/meta/source/target，后缀键逻辑保留",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root, store } = await makeStore("dsh-art-store-trash-guards-");
      const trashRoot = join(root, "artifacts-trash");
      const artifactsRoot = join(root, "artifacts");
      const outside = join(root, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const victim = join(outside, "victim.txt");
      legacyFile(victim, "VICTIM\n");

      // 1) 目标 artifacts/<id> 是 symlink：restore fail-closed，不覆盖/不跟外部。
      const a = await store.create({ title: "Restore", html: "<h1>a</h1>" });
      assert.equal(await store.remove(a.id), true);
      symlinkSync(outside, join(artifactsRoot, a.id), "dir");
      await rejectsStorage(() => store.restore(a.id), "artifacts-storage-symlink");
      assert.equal(existsSync(join(trashRoot, a.id, "meta.json")), true);
      assertMode(outside, 0o755);
      assert.equal(lstatSync(join(artifactsRoot, a.id)).isSymbolicLink(), true);
      rmSync(join(artifactsRoot, a.id), { force: true });

      // 2) 目标活工件已存在：restore 返回 false，不覆盖活工件；trash 条目保留。
      mkdirSync(join(artifactsRoot, a.id));
      chmodSync(join(artifactsRoot, a.id), 0o700);
      writeFileSync(
        join(artifactsRoot, a.id, "meta.json"),
        readFileSync(join(trashRoot, a.id, "meta.json")),
      );
      chmodSync(join(artifactsRoot, a.id, "meta.json"), 0o600);
      assert.equal(await store.restore(a.id), false);
      assert.equal(existsSync(join(trashRoot, a.id, "meta.json")), true);
      assert.equal(await store.purge(a.id), true);
      assert.equal(existsSync(join(trashRoot, a.id)), false);

      // 3) source artifact dir 是 symlink：remove fail-closed。
      const b = await store.create({ title: "SourceLink", html: "<h1>b</h1>" });
      rmSync(join(artifactsRoot, b.id), { recursive: true, force: true });
      symlinkSync(outside, join(artifactsRoot, b.id), "dir");
      await rejectsStorage(() => store.remove(b.id), "artifacts-storage-symlink");
      assert.equal(existsSync(join(trashRoot, b.id)), false);
      assertMode(outside, 0o755);
      assert.equal(readFileSync(victim, "utf8"), "VICTIM\n");
      rmSync(join(artifactsRoot, b.id), { force: true });

      // 4) trash 根是 symlink：remove fail-closed，活工件仍在。
      const c = await store.create({ title: "TrashRootLink", html: "<h1>c</h1>" });
      const trashRootReal = join(root, "artifacts-trash-real");
      rmSync(trashRootReal, { recursive: true, force: true });
      rmSync(trashRoot, { recursive: true, force: true });
      symlinkSync(outside, trashRoot, "dir");
      await rejectsStorage(() => store.remove(c.id), "artifacts-storage-symlink");
      assert.equal(existsSync(join(artifactsRoot, c.id, "meta.json")), true);
      assertMode(outside, 0o755);
      assert.equal(readFileSync(victim, "utf8"), "VICTIM\n");
      rmSync(trashRoot, { force: true });

      // 5) trash 条目是 symlink：listTrash 跳过，restore/purge fail-closed，外部不动。
      const d = await store.create({ title: "EntryLink", html: "<h1>d</h1>" });
      assert.equal(await store.remove(d.id), true);
      rmSync(join(trashRoot, d.id), { recursive: true, force: true });
      const outsideEntry = join(outside, "fake-entry");
      seedArtifact(outside, "fake-entry", "<h1>OUTSIDE</h1>");
      chmodSync(outsideEntry, 0o755);
      symlinkSync(outsideEntry, join(trashRoot, d.id), "dir");
      assert.deepEqual(
        (await store.listTrash()).map((row) => row.trashKey),
        [],
      );
      await rejectsStorage(() => store.restore(d.id), "artifacts-storage-symlink");
      await rejectsStorage(() => store.purge(d.id), "artifacts-storage-symlink");
      assert.equal(lstatSync(join(trashRoot, d.id)).isSymbolicLink(), true);
      assertMode(outsideEntry, 0o755);
      assert.equal(readFileSync(join(outsideEntry, "v1.html"), "utf8"), "<h1>OUTSIDE</h1>");
      rmSync(join(trashRoot, d.id), { force: true });

      // 6) trash 条目 meta.json 是 symlink：purge/restore fail-closed，条目与外部保留。
      const e = await store.create({ title: "MetaLink", html: "<h1>e</h1>" });
      assert.equal(await store.remove(e.id), true);
      const outsideMeta = join(outside, "fake-meta.json");
      writeFileSync(outsideMeta, readFileSync(join(trashRoot, e.id, "meta.json")));
      chmodSync(outsideMeta, 0o644);
      rmSync(join(trashRoot, e.id, "meta.json"));
      symlinkSync(outsideMeta, join(trashRoot, e.id, "meta.json"), "file");
      await rejectsStorage(() => store.restore(e.id), "artifacts-storage-symlink");
      await rejectsStorage(() => store.purge(e.id), "artifacts-storage-symlink");
      assert.equal(existsSync(join(trashRoot, e.id, "meta.json")), true);
      assert.equal(lstatSync(join(trashRoot, e.id, "meta.json")).isSymbolicLink(), true);
      assertMode(outsideMeta, 0o644);

      // 7) 同名 trashKey 已存在（symlink）：remove 选择 .base36 后缀键，绝不跟随/覆盖 symlink。
      const f = await store.create({ title: "SuffixKey", html: "<h1>f</h1>" });
      rmSync(trashRoot, { recursive: true, force: true });
      await ensurePrivateAreaDir(root, "trash");
      symlinkSync(outside, join(trashRoot, f.id), "dir");
      assert.equal(await store.remove(f.id), true);
      assert.equal(lstatSync(join(trashRoot, f.id)).isSymbolicLink(), true);
      const keys = (await store.listTrash()).map((row) => row.trashKey);
      assert.equal(keys.length, 1);
      assert.ok(keys[0].startsWith(`${f.id}.`), `expected suffixed key, got ${keys[0]}`);
      assert.match(keys[0].slice(f.id.length + 1), /^[0-9a-z]+$/u);
      assert.notEqual(keys[0], f.id);
      assert.equal(existsSync(join(artifactsRoot, f.id)), false);
      assertMode(outside, 0o755);
      assert.equal(await store.purge(keys[0]), true);
      assert.equal(lstatSync(join(trashRoot, f.id)).isSymbolicLink(), true);
      assert.equal(readFileSync(victim, "utf8"), "VICTIM\n");
    }),
);

test(
  "真实 store：scan/list 对未知条目/符号链接跳过告警、保留原状；root symlink fail-closed",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root, store, library } = await makeStore("dsh-art-store-scan-");
      const artifactsRoot = join(root, "artifacts");
      const meta = await store.create({ title: "Known", html: "<h1>k</h1>" });
      // 未知普通文件/dotfile/无 meta 目录/未知 symlink。
      const dot = join(artifactsRoot, ".DS_Store");
      legacyFile(dot, "apple\n");
      const hiddenDir = join(artifactsRoot, ".hidden");
      mkdirSync(hiddenDir);
      chmodSync(hiddenDir, 0o755);
      const unknownDir = join(artifactsRoot, "junk-dir");
      mkdirSync(unknownDir);
      chmodSync(unknownDir, 0o755);
      legacyFile(join(unknownDir, "file.txt"), "JUNK\n");
      const outside = join(root, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const outsideArtifact = seedArtifact(outside, "outside-999999", "<h1>OUTSIDE</h1>");
      chmodSync(outside, 0o755);
      chmodSync(outsideArtifact, 0o755);
      symlinkSync(outside, join(artifactsRoot, "outside-999999"), "dir");

      const originalWarn = console.warn;
      /** @type {string[]} */
      const warnings = [];
      console.warn = (/** @type {unknown[]} */ ...args) => {
        warnings.push(args.map((arg) => String(arg)).join(" "));
      };
      try {
        const rows = await store.list();
        assert.deepEqual(
          rows.map((row) => row.id),
          [meta.id],
        );
        const page = await library.list({});
        assert.equal(page.ok, true);
        assert.equal(page.artifacts.length, 1);
      } finally {
        console.warn = originalWarn;
      }
      assert.ok(warnings.some((message) => /skipping unknown entry/u.test(message)));
      assert.ok(warnings.some((message) => /skipping symlinked entry/u.test(message)));
      assert.equal(existsSync(unknownDir), true);
      assertMode(join(unknownDir, "file.txt"), 0o644);
      assertMode(hiddenDir, 0o755);
      assertMode(dot, 0o644);
      assert.equal(lstatSync(join(artifactsRoot, "outside-999999")).isSymbolicLink(), true);
      assertMode(outside, 0o755);
      assert.equal(readFileSync(join(outsideArtifact, "v1.html"), "utf8"), "<h1>OUTSIDE</h1>");

      // root symlink：直接 store 与 library 都 fail-closed，不跟外部。
      const saved = join(root, "saved");
      mkdirSync(saved);
      chmodSync(saved, 0o755);
      rmSync(artifactsRoot, { recursive: true, force: true });
      symlinkSync(outside, artifactsRoot, "dir");
      await rejectsStorage(() => store.list(), "artifacts-storage-symlink");
      const failed = await library.list({});
      assert.equal(failed.ok, false);
      assert.equal(failed.code, "artifacts/failed");
      assert.equal(lstatSync(artifactsRoot).isSymbolicLink(), true);
      assertMode(outside, 0o755);
    }),
);

test(
  "错误映射：library/tool 对 EACCES、无 code 错误与 storage symlink 统一 artifacts/failed，不泄漏绝对路径或内部 code",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { store, library } = await makeStore("dsh-art-error-map-");
      const tool = createToolDefinition({
        store,
        baseUrl: () => "http://127.0.0.1:1234",
      });
      const secretPath = "/tmp/placeholder-secret/artifacts";
      const fsError = Object.assign(new Error(`EACCES: permission denied, open '${secretPath}'`), {
        code: "EACCES",
      });
      const broken = {
        ...store,
        list: async () => {
          throw fsError;
        },
      };
      const brokenLibrary = createArtifactLibrary({ store: broken });
      const brokenTool = createToolDefinition({
        store: broken,
        baseUrl: () => "http://127.0.0.1:1234",
      });
      const libraryPage = await brokenLibrary.list({});
      assert.equal(libraryPage.ok, false);
      assert.equal(libraryPage.code, "artifacts/failed");
      assert.match(libraryPage.message, /EACCES/u);
      assert.equal(libraryPage.message.includes(secretPath), false);
      assert.equal(libraryPage.message.includes("EACCES: permission denied, open"), false);
      const toolList = await brokenTool.execute({ action: "list" });
      assert.equal(toolList.ok, false);
      assert.equal(toolList.code, "artifacts/failed");
      assert.match(toolList.error, /EACCES/u);
      assert.equal(toolList.error.includes(secretPath), false);
      assert.equal(toolList.error.includes("EACCES: permission denied, open"), false);

      // 无 .code 的 Error（message 含路径）与原始字符串：最终兜底固定通用文案，不返回原 message。
      const noCodeError = new Error(`open failed at ${secretPath}`);
      const noCodeStub = {
        ...store,
        list: async () => {
          throw noCodeError;
        },
      };
      const noCodeLibrary = createArtifactLibrary({ store: noCodeStub });
      const noCodeTool = createToolDefinition({
        store: noCodeStub,
        baseUrl: () => "http://127.0.0.1:1234",
      });
      const noCodePage = await noCodeLibrary.list({});
      assert.equal(noCodePage.ok, false);
      assert.equal(noCodePage.code, "artifacts/failed");
      assert.equal(noCodePage.message, "artifact operation failed");
      assert.equal(noCodePage.message.includes(secretPath), false);
      const noCodeToolResult = await noCodeTool.execute({ action: "list" });
      assert.equal(noCodeToolResult.ok, false);
      assert.equal(noCodeToolResult.code, "artifacts/failed");
      assert.equal(noCodeToolResult.error, "artifact operation failed");
      assert.equal(noCodeToolResult.error.includes(secretPath), false);

      const rawStringFailure = `raw path ${secretPath}`;
      const stringStub = {
        ...store,
        list: async () => {
          throw rawStringFailure;
        },
      };
      const stringLibrary = createArtifactLibrary({ store: stringStub });
      const stringTool = createToolDefinition({
        store: stringStub,
        baseUrl: () => "http://127.0.0.1:1234",
      });
      const stringPage = await stringLibrary.list({});
      assert.equal(stringPage.ok, false);
      assert.equal(stringPage.code, "artifacts/failed");
      assert.equal(stringPage.message, "artifact operation failed");
      assert.equal(stringPage.message.includes(secretPath), false);
      const stringToolResult = await stringTool.execute({ action: "list" });
      assert.equal(stringToolResult.ok, false);
      assert.equal(stringToolResult.code, "artifacts/failed");
      assert.equal(stringToolResult.error, "artifact operation failed");
      assert.equal(stringToolResult.error.includes(secretPath), false);

      // ArtifactError 的契约 code/message 保持原样。
      const missing = await library.latest({ id: "ghost-000000" });
      assert.equal(missing.ok, false);
      assert.equal(missing.code, "artifacts/not-found");
      assert.match(missing.message, /unknown artifact/u);
      const toolMissing = await tool.execute({ action: "read", id: "ghost-000000" });
      assert.equal(toolMissing.ok, false);
      assert.equal(toolMissing.code, "artifacts/not-found");

      // 真实 storage symlink（artifacts 根 -> 外部目录）：library/tool 都不泄漏内部 code/绝对路径。
      const base = tempDir("dsh-art-error-symlink-");
      const outside = join(base, "outside-artifacts");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const root2 = join(base, "root");
      mkdirSync(root2);
      chmodSync(root2, 0o755);
      symlinkSync(outside, join(root2, "artifacts"), "dir");
      const store2 = createArtifactStore({ root: root2 });
      const library2 = createArtifactLibrary({ store: store2 });
      const tool2 = createToolDefinition({
        store: store2,
        baseUrl: () => "http://127.0.0.1:1234",
      });
      const symlinkPage = await library2.list({});
      assert.equal(symlinkPage.ok, false);
      assert.equal(symlinkPage.code, "artifacts/failed");
      assert.equal(symlinkPage.message.includes(root2), false);
      assert.equal(symlinkPage.message.includes(outside), false);
      assert.equal(symlinkPage.message.includes("artifacts-storage-"), false);
      const symlinkTool = await tool2.execute({ action: "list" });
      assert.equal(symlinkTool.ok, false);
      assert.equal(symlinkTool.code, "artifacts/failed");
      assert.equal(symlinkTool.error.includes(root2), false);
      assert.equal(symlinkTool.error.includes(outside), false);
      assert.equal(symlinkTool.error.includes("artifacts-storage-"), false);
      assert.equal(lstatSync(join(root2, "artifacts")).isSymbolicLink(), true);
      assertMode(outside, 0o755);
    }),
);

// ---------------------------------------------------------------------------
// 源码守卫：不随平台跳过
// ---------------------------------------------------------------------------
test("源码守卫：service 构造器初始化 privateStorageReady；store/io 无直接 fs 绕过；守卫接在 store 入口", () => {
  const root = join(import.meta.dirname, "..");
  const serviceSource = readFileSync(join(root, "lib", "service.js"), "utf8");
  const storeSource = readFileSync(join(root, "lib", "store.js"), "utf8");
  const ioSource = readFileSync(join(root, "lib", "artifact-storage-io.js"), "utf8");
  const guardSource = readFileSync(join(root, "lib", "private-storage.js"), "utf8");

  assert.match(
    serviceSource,
    /import \{ initializePrivateStorage \} from "\.\/private-storage\.js";/u,
  );
  const dataRootAt = serviceSource.indexOf("this.dataRoot = resolveDataRoot(this.config);");
  const initAt = serviceSource.indexOf(
    "this.privateStorageReady = initializePrivateStorage(this.dataRoot, this.logger);",
  );
  const storeAt = serviceSource.indexOf(
    "this.store = createArtifactStore({ root: this.dataRoot });",
  );
  assert.ok(
    dataRootAt > 0 && initAt > dataRootAt,
    "privateStorageReady 必须在 dataRoot 之后初始化",
  );
  assert.ok(storeAt > initAt, "构造器应设置 privateStorageReady 后再创建 store（不依赖初始化）");

  assert.doesNotMatch(storeSource, /from "node:fs(?:\/promises)?"/u);
  assert.match(storeSource, /createArtifactStorageIo/u);
  assert.match(storeSource, /assertSafeArtifactId/u);
  assert.match(ioSource, /from "\.\/private-storage\.js"/u);
  assert.match(ioSource, /publishPrivateAreaFileExclusive/u);
  assert.match(ioSource, /writePrivateAreaJsonAtomic/u);
  assert.match(ioSource, /readPrivateAreaFileBytes/u);
  assert.match(ioSource, /movePrivateAreaEntry/u);
  assert.match(ioSource, /removePrivateAreaEntry/u);
  assert.doesNotMatch(ioSource, /from "node:fs(?:\/promises)?"/u);
  assert.match(guardSource, /writeFileAtomic\(targetAbs, data, \{ mode: PRIVATE_FILE_MODE \}\)/u);
  assert.match(guardSource, /writeJsonAtomic\(targetAbs, value, \{ mode: PRIVATE_FILE_MODE \}\)/u);
  assert.match(guardSource, /O_CREAT \|/u);
  assert.match(guardSource, /O_EXCL/u);
  assert.match(guardSource, /O_NOFOLLOW/u);
  assert.match(guardSource, /initializePrivateStorage/u);
  // 守卫的 root 校验只覆盖插件子目录；公共 dataRoot 不 chmod（ensureRootDir 只 chmod rootAbs）。
  assert.match(guardSource, /assertPrivateRootSafe/u);
  assert.match(guardSource, /artifactsDir/u);
  assert.match(guardSource, /artifactsTrashDir/u);
  assert.equal(
    (
      guardSource.match(
        /if \(\(await inspectFileTarget\(targetAbs\)\) === null\) return null;/gu,
      ) ?? []
    ).length,
    2,
    "read/stat 必须在打开前跨平台 lstat 校验最终目标（Windows 没有 O_NOFOLLOW）",
  );
  assert.match(guardSource, /hasKnownArtifactLayout/u);
  assert.match(guardSource, /canonicalPath/u);
  const toolSource = readFileSync(join(root, "lib", "tool.js"), "utf8");
  const librarySource = readFileSync(join(root, "lib", "library.js"), "utf8");
  assert.match(toolSource, /describeArtifactFailure/u);
  assert.match(librarySource, /describeArtifactFailure/u);
  assert.match(ioSource, /export function describeArtifactFailure/u);
  assert.equal(guardSource.includes('".tmp"'), false, "临时命名知识只属于 fs-atomic");
  assert.equal(storeSource.includes('".tmp"'), false, "临时命名知识只属于 fs-atomic");
  assert.equal(ioSource.includes('".tmp"'), false, "临时命名知识只属于 fs-atomic");
});
