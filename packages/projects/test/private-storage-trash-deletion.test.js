// @ts-check
// POSIX 权限回归（回收站/删除/workspace 流程）：project-trash list/delete/restore/purge 的
// symlink fail-closed、嵌套 content 预检与回滚；project-deletion；thread/routine 的
// workspace 准备失败中止创建。全部临时目录，不触碰真实 ~/.dsh。
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { projectWorkspaceDir } from "../lib/paths.js";
import {
  initializePrivateStorage,
  ProjectsStorageError,
  privateTreeSizeSync,
} from "../lib/private-storage.js";
import { createProjectDeletion } from "../lib/project-deletion.js";
import { createProjectTrash } from "../lib/project-trash.js";
import { createRoutineEngine } from "../lib/routine-engine.js";
import { ProjectStore } from "../lib/store.js";
import { createIsolatedThread } from "../lib/thread.js";
import { isHashedTrashEntryName, isSafeTrashEntryId, trashDirFor } from "../lib/trash.js";

const SKIP_POSIX = process.platform === "win32" ? "POSIX permission bits only" : false;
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

/**
 * 0.12.8 之前的可逆条目名（23 汉字 → 232 字符）；只用于旧条目兼容性回归。
 * @param {string} id
 * @param {string} stamp
 * @returns {string}
 */
function legacyEncodedTrashEntry(id, stamp) {
  if (/^[A-Za-z0-9_-]+$/u.test(id)) return `${id}-${stamp}`;
  let encoded = "";
  for (const byte of Buffer.from(id, "utf8")) {
    const ch = String.fromCharCode(byte);
    encoded += /^[A-Za-z0-9_-]$/u.test(ch)
      ? ch
      : `~${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return `${encoded}-${stamp}`;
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

// ---------------------------------------------------------------------------
// P1-2：restoreTrash 嵌套已知 symlink 预检（在 store 恢复前）与重试
// ---------------------------------------------------------------------------
test(
  "restoreTrash：content 嵌套已知 symlink/类型错误在 store 恢复前 fail-closed，修复后同一 entry 可重试成功",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-restore-nested-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const outside = join(base, "outside");
      mkdirSync(outside);
      const outsideFile = join(outside, "victim.md");
      writeFileSync(outsideFile, "OUT\n");
      chmodSync(outsideFile, 0o644);
      const entryId = "prj_abc-2026-12-31T00-00-00-000Z";
      const entry = makeTrashEntry(root, entryId);
      const store = makeStubStore();
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });

      const assertUntouched = () => {
        assert.equal(store.projects.prj_abc, undefined, "store 不能先恢复元数据");
        assert.equal(existsSync(join(root, "prj_abc")), false);
        assert.equal(existsSync(join(root, "workspaces", "prj_abc")), false);
        assert.equal(existsSync(entry), true, "失败后回收站条目保留");
        assert.equal(existsSync(join(entry, "content", "instructions.md")), true);
        assert.equal(existsSync(join(entry, "workspace", "run.sh")), true);
        assert.equal(readFileSync(outsideFile, "utf8"), "OUT\n");
      };

      // 1) fragments/r.md 是符号链接。
      const fragment = join(entry, "content", "memory", "fragments", "r.md");
      rmSync(fragment);
      symlinkSync(outsideFile, fragment, "file");
      assert.throws(
        () => trash.restoreTrash(entryId),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assertUntouched();
      rmSync(fragment);
      writeFileSync(fragment, "restored fragment\n");

      // 2) instructions.md 是符号链接。
      const instructions = join(entry, "content", "instructions.md");
      rmSync(instructions);
      symlinkSync(outsideFile, instructions, "file");
      assert.throws(
        () => trash.restoreTrash(entryId),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assertUntouched();
      rmSync(instructions);
      writeFileSync(instructions, "# restored rules\n");

      // 3) memory/MEMORY.md 是符号链接。
      const memoryIndex = join(entry, "content", "memory", "MEMORY.md");
      rmSync(memoryIndex);
      symlinkSync(outsideFile, memoryIndex, "file");
      assert.throws(
        () => trash.restoreTrash(entryId),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assertUntouched();
      rmSync(memoryIndex);
      writeFileSync(memoryIndex, "- restored\n");

      // 4) memory/ 目录本身是符号链接。
      rmSync(join(entry, "content", "memory"), { recursive: true });
      symlinkSync(outside, join(entry, "content", "memory"), "dir");
      assert.throws(
        () => trash.restoreTrash(entryId),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assertUntouched();

      // 5) 修复为真实 memory/ 与已知文件后，同一 entry 可重试成功。
      rmSync(join(entry, "content", "memory"), { force: true });
      mkdirSync(join(entry, "content", "memory", "fragments"), { recursive: true });
      writeFileSync(join(entry, "content", "memory", "MEMORY.md"), "- restored\n");
      writeFileSync(join(entry, "content", "memory", "fragments", "r.md"), "restored fragment\n");
      const restored = trash.restoreTrash(entryId);
      assert.equal(restored.ok, true);
      assert.equal(store.projects.prj_abc.name, "Trash Demo");
      assert.equal(
        readFileSync(join(root, "prj_abc", "instructions.md"), "utf8"),
        "# restored rules\n",
      );
      assert.equal(
        readFileSync(join(root, "prj_abc", "memory", "fragments", "r.md"), "utf8"),
        "restored fragment\n",
      );
      assert.equal(existsSync(join(root, "workspaces", "prj_abc", "run.sh")), true);
      assert.equal(existsSync(entry), false);
      assertMode(join(root, "prj_abc", "instructions.md"), 0o600);
      assertMode(join(root, "prj_abc", "memory", "fragments", "r.md"), 0o600);
    }),
);

// ---------------------------------------------------------------------------
// P1-2：store.restoreProject 失败时回滚已搬目录，保持可重试
// ---------------------------------------------------------------------------
test(
  "restoreTrash：store.restoreProject 拒绝时把已搬 content/workspace 回滚进回收站，重试可成功",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root } = makeLayout("dsh-proj-restore-rollback-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const entryId = "prj_abc-2026-12-31T00-00-00-000Z";
      const entry = makeTrashEntry(root, entryId);
      const store = makeStubStore();
      const originalRestore = store.restoreProject.bind(store);
      let failOnce = true;
      store.restoreProject = (/** @type {any} */ input) => {
        if (failOnce) {
          failOnce = false;
          throw new Error("store-boom");
        }
        return originalRestore(input);
      };
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });
      assert.throws(() => trash.restoreTrash(entryId), /store-boom/u);
      assert.equal(store.projects.prj_abc, undefined);
      assert.equal(existsSync(join(root, "prj_abc")), false);
      assert.equal(existsSync(join(root, "workspaces", "prj_abc")), false);
      assert.equal(
        existsSync(join(entry, "content", "instructions.md")),
        true,
        "content 回滚进回收站",
      );
      assert.equal(existsSync(join(entry, "workspace", "run.sh")), true, "workspace 回滚进回收站");
      assert.equal(existsSync(entry), true);

      const retried = trash.restoreTrash(entryId);
      assert.equal(retried.ok, true);
      assert.equal(store.projects.prj_abc.name, "Trash Demo");
      assert.equal(
        readFileSync(join(root, "prj_abc", "instructions.md"), "utf8"),
        "# restored rules\n",
      );
      assert.equal(existsSync(join(root, "workspaces", "prj_abc", "run.sh")), true);
      assert.equal(existsSync(entry), false);
    }),
);

// ---------------------------------------------------------------------------
// P2-3：restoreTrash / deleteTrashEntry 拒绝 . / .. / 空 / 根自身 / 越界
// ---------------------------------------------------------------------------
test(
  "restoreTrash/deleteTrashEntry 拒绝 ./../空/路径分隔符，trash 根及其 manifest 不会被当条目处理",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root } = makeLayout("dsh-proj-trash-dot-");
      mkdirSync(join(root, "trash"), { recursive: true });
      writeFileSync(
        join(root, "trash", "manifest.json"),
        '{"deletedAt":"2026-12-31T00:00:00.000Z","project":{"id":"prj_root","name":"Root Manifest"}}\n',
      );
      const store = makeStubStore();
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });
      for (const bad of [".", "..", "", "a/b", "..\\x", "foo..bar"]) {
        assert.throws(() => trash.restoreTrash(bad), /invalid trash entry/u, `restore ${bad}`);
        assert.throws(
          () => trash.deleteTrashEntry({ entryId: bad, confirm: true }),
          /invalid trash entry/u,
          `delete ${bad}`,
        );
      }
      assert.equal(store.projects.prj_root, undefined);
      assert.equal(existsSync(join(root, "trash")), true, "trash 根必须保留");
      assert.equal(existsSync(join(root, "trash", "manifest.json")), true);
    }),
);

// ---------------------------------------------------------------------------
// P1-1：workspace 守卫失败必须中止 thread / routine（不调用宿主 create）
// ---------------------------------------------------------------------------
test(
  "P1-1：无目录项目 workspace 是 symlink 时 createIsolatedThread 抛错且 createSession 不被调用",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root: dataRoot } = makeLayout("dsh-proj-thread-ws-link-");
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const store = new ProjectStore({ root: dataRoot }).load();
      const project = store.createProject("nodir");
      const workspace = projectWorkspaceDir(dataRoot, project.id);
      mkdirSync(join(dataRoot, "workspaces"), { recursive: true });
      symlinkSync(outside, workspace, "dir");
      let createCalls = 0;
      await assert.rejects(
        () =>
          createIsolatedThread({
            store,
            dataRoot,
            projectId: project.id,
            deps: {
              runGit: async () => ({ code: 1, stdout: "", stderr: "" }),
              createSession: async () => {
                createCalls += 1;
                return { sessionId: "should-not-happen" };
              },
            },
          }),
        (error) => isStorageError(error, "projects-storage-symlink"),
      );
      assert.equal(createCalls, 0, "workspace 不可用时绝不能调用 createSession");
      assert.equal(store.listThreads(project.id).length, 0);
      assert.equal(lstatSync(workspace).isSymbolicLink(), true);
      assertMode(outside, 0o755);
    }),
);

test(
  "P1-1：无目录项目 workspace 是 symlink 时 routine create/update 返回 workspace-unavailable、写审计且不调用 schedule.create",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root: dataRoot } = makeLayout("dsh-proj-routine-ws-link-");
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const store = new ProjectStore({ root: dataRoot }).load();
      const project = store.createProject("nodir");
      const workspace = projectWorkspaceDir(dataRoot, project.id);
      mkdirSync(join(dataRoot, "workspaces"), { recursive: true });
      symlinkSync(outside, workspace, "dir");
      let scheduleCreateCalls = 0;
      const schedule = {
        async create() {
          scheduleCreateCalls += 1;
          return { id: "sched-1", status: "active" };
        },
      };
      const engine = createRoutineEngine({
        getStore: () => store,
        dataRoot,
        hostTimeZone: () => "UTC",
        scheduleHost: () => schedule,
        workspaceRegistry: () => undefined,
        ensureCoordinator: async () => {},
        promptThread: async () => {},
      });
      const created = await engine.createRoutine(project.id, {
        name: "daily",
        instructions: "do it",
        frequency: "daily",
        time: "09:00",
      });
      assert.equal(created.ok, false);
      assert.equal(created.reason, "workspace-unavailable");
      assert.equal(scheduleCreateCalls, 0, "workspace 不可用时不能调用 schedule.create");
      assert.equal(
        store.state.audit.some(
          (/** @type {any} */ entry) =>
            entry.action === "routine/create-failed" &&
            entry.reason === "workspace-unavailable" &&
            entry.projectId === project.id,
        ),
        true,
      );

      // 先建一条手动 routine（不触发工作区准备），再把 workspace 换成 symlink 后改自动档。
      rmSync(workspace, { force: true });
      const manual = await engine.createRoutine(project.id, {
        name: "manual",
        instructions: "do it",
        frequency: "manual",
      });
      assert.equal(manual.ok, true);
      const routineId = String(manual.routine.id);
      mkdirSync(join(dataRoot, "workspaces"), { recursive: true });
      symlinkSync(outside, workspace, "dir");
      const updated = await engine.updateRoutine(project.id, routineId, {
        name: "manual",
        instructions: "do it",
        frequency: "daily",
        time: "09:00",
      });
      assert.equal(updated.ok, false);
      assert.equal(updated.reason, "workspace-unavailable");
      assert.equal(scheduleCreateCalls, 0, "update 的自动档也不能调用 schedule.create");
      assert.equal(
        store.state.audit.some(
          (/** @type {any} */ entry) =>
            entry.action === "routine/update-failed" &&
            entry.reason === "workspace-unavailable" &&
            entry.projectId === project.id,
        ),
        true,
      );
      const routine = store
        .listRoutines(project.id)
        .find((/** @type {any} */ r) => r.id === routineId);
      assert.equal(routine?.frequency, "manual", "失败时本地 routine 保持不变");
      assert.equal(lstatSync(workspace).isSymbolicLink(), true);
      assertMode(outside, 0o755);
    }),
);

test(
  "P2-3：routine action=update（编辑已有宿主 schedule）也校验 workspace，失败不调用 schedule.edit、写审计",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root: dataRoot } = makeLayout("dsh-proj-routine-update-ws-link-");
      const outside = join(base, "outside");
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      const store = new ProjectStore({ root: dataRoot }).load();
      const project = store.createProject("nodir");
      let createCalls = 0;
      let editCalls = 0;
      const schedule = {
        async create() {
          createCalls += 1;
          return { id: "sched-1", status: "active" };
        },
        async edit() {
          editCalls += 1;
          return { id: "sched-1", status: "active" };
        },
        async view() {
          return { id: "sched-1", status: "active" };
        },
      };
      const engine = createRoutineEngine({
        getStore: () => store,
        dataRoot,
        hostTimeZone: () => "UTC",
        scheduleHost: () => schedule,
        workspaceRegistry: () => undefined,
        ensureCoordinator: async () => {},
        promptThread: async () => {},
      });
      const created = await engine.createRoutine(project.id, {
        name: "daily",
        instructions: "do it",
        frequency: "daily",
        time: "09:00",
      });
      assert.equal(created.ok, true);
      assert.equal(createCalls, 1);
      const routineId = String(created.routine.id);
      const workspace = projectWorkspaceDir(dataRoot, project.id);
      rmSync(workspace, { recursive: true, force: true });
      symlinkSync(outside, workspace, "dir");

      const updated = await engine.updateRoutine(project.id, routineId, {
        name: "daily-edited",
        instructions: "changed",
        frequency: "daily",
        time: "10:00",
      });
      assert.equal(updated.ok, false);
      assert.equal(updated.reason, "workspace-unavailable");
      assert.equal(editCalls, 0, "workspace 不可用时不能调用 schedule.edit（action=update）");
      assert.equal(
        store.state.audit.some(
          (/** @type {any} */ entry) =>
            entry.action === "routine/update-failed" &&
            entry.reason === "workspace-unavailable" &&
            entry.projectId === project.id,
        ),
        true,
      );
      const routine = store
        .listRoutines(project.id)
        .find((/** @type {any} */ item) => item.id === routineId);
      assert.equal(routine?.name, "daily", "失败时本地 routine 保持不变");
      assert.equal(routine?.instructions, "do it");
      assert.equal(lstatSync(workspace).isSymbolicLink(), true);
      assertMode(outside, 0o755);
    }),
);

test(
  "P2-1：回收站 purge 过滤支持空格/Emoji 项目 id 的可逆目录名，只清理目标条目",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root } = makeLayout("dsh-proj-purge-encoded-");
      mkdirSync(join(root, "trash"), { recursive: true });
      chmodSync(join(root, "trash"), 0o700);
      const store = makeStubStore();
      store.projects["my project"] = {
        id: "my project",
        name: "Space",
        policy: { danger: { purgeAfterRetention: true } },
      };
      store.projects["😀"] = {
        id: "😀",
        name: "Emoji",
        policy: { danger: { purgeAfterRetention: true } },
      };
      const oldNow = Date.parse("2020-01-01T00:00:00Z");
      const spaceEntry = trashDirFor({
        dataRoot: root,
        projectId: "my project",
        now: oldNow,
      });
      const emojiEntry = trashDirFor({ dataRoot: root, projectId: "😀", now: oldNow });
      for (const entry of [spaceEntry, emojiEntry]) {
        mkdirSync(entry, { recursive: true });
        writeFileSync(join(entry, "manifest.json"), '{"format":1}\n');
      }
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });
      const purgedSpace = trash.purgeTrash({
        dryRun: false,
        confirm: "purge",
        retentionDays: 1,
        projectId: "my project",
      });
      assert.equal(purgedSpace.ok, true);
      assert.equal(purgedSpace.purged.length, 1);
      assert.equal(existsSync(spaceEntry), false);
      assert.equal(existsSync(emojiEntry), true, "不能误删另一个项目 id 的条目");
      const purgedEmoji = trash.purgeTrash({
        dryRun: false,
        confirm: "purge",
        retentionDays: 1,
        projectId: "😀",
      });
      assert.equal(purgedEmoji.ok, true);
      assert.equal(purgedEmoji.purged.length, 1);
      assert.equal(existsSync(emojiEntry), false);
    }),
);

test(
  "P2-4：restoreTrash 元数据已恢复后清理条目失败时保留条目并返回 cleanupWarning/审计，不假称已删",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root } = makeLayout("dsh-proj-restore-cleanup-fail-");
      mkdirSync(root);
      chmodSync(root, 0o755);
      const entryId = "prj_abc-2026-12-31T00-00-00-000Z";
      const entry = join(root, "trash", entryId);
      mkdirSync(entry, { recursive: true });
      writeFileSync(
        join(entry, "manifest.json"),
        JSON.stringify({
          format: 1,
          deletedAt: "2026-12-31T00:00:00.000Z",
          project: { id: "prj_abc", name: "Cleanup Fail", state: "active" },
          threads: [],
        }),
      );
      const store = makeStubStore();
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });
      // 条目目录设为只读：没有 content/workspace 要搬出，store 恢复后最后清 manifest/条目时
      // 稳定触发 EACCES（非 root；root 无权限语义则跳过失败断言）。
      chmodSync(entry, 0o500);
      try {
        const restored = trash.restoreTrash(entryId);
        assert.equal(restored.ok, true);
        assert.equal(store.projects.prj_abc.name, "Cleanup Fail");
        if (typeof process.getuid !== "function" || process.getuid() !== 0) {
          assert.equal(existsSync(entry), true, "清理失败时条目保留（不能假称已删除）");
          assert.ok(String(restored.cleanupWarning ?? "").length > 0);
          assert.equal(
            store.audit.some(
              (/** @type {any} */ row) => row.action === "project/restore-cleanup-failed",
            ),
            true,
          );
        }
      } finally {
        chmodSync(entry, 0o700);
      }
    }),
);

test(
  "真实模块：0.12.7 旧式长编码回收站条目（23/25 汉字，>200）可 list/restore/delete",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root } = makeLayout("dsh-proj-legacy-long-trash-");
      const store = new ProjectStore({ root }).load();
      const oldId23 = "旧".repeat(23);
      const oldId25 = "删".repeat(25);
      const stamp = "2026-12-31T00-00-00-000Z";
      const restoreName = legacyEncodedTrashEntry(oldId23, stamp);
      const deleteName = legacyEncodedTrashEntry(oldId25, stamp);
      assert.equal(restoreName.length, 232);
      assert.equal(deleteName.length, 250);
      assert.equal(isSafeTrashEntryId(restoreName), true);
      assert.equal(isSafeTrashEntryId(deleteName), true);
      const restoreEntry = join(root, "trash", restoreName);
      mkdirSync(join(restoreEntry, "content"), { recursive: true });
      writeFileSync(join(restoreEntry, "content", "instructions.md"), "# legacy\n");
      writeFileSync(
        join(restoreEntry, "manifest.json"),
        JSON.stringify({
          format: 1,
          deletedAt: "2026-12-31T00:00:00.000Z",
          project: { id: oldId23, name: "Legacy 23", state: "active" },
          threads: [],
        }),
      );
      const deleteEntry = join(root, "trash", deleteName);
      mkdirSync(deleteEntry, { recursive: true });
      writeFileSync(join(deleteEntry, "manifest.json"), '{"format":1}\n');
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });
      const listed = trash.listTrash();
      assert.equal(
        listed.entries.some((/** @type {any} */ entry) => entry.entryId === deleteName),
        true,
      );
      const restored = trash.restoreTrash(restoreName);
      assert.equal(restored.ok, true);
      assert.equal(restored.projectId, oldId23);
      assert.equal(store.getProject(oldId23)?.name, "Legacy 23");
      assert.equal(readFileSync(join(root, oldId23, "instructions.md"), "utf8"), "# legacy\n");
      assert.equal(existsSync(restoreEntry), false);
      const dry = trash.deleteTrashEntry({ entryId: deleteName });
      assert.equal(dry.ok, false);
      assert.equal(dry.reason, "confirm-required");
      assert.equal(existsSync(deleteEntry), true);
      const removed = trash.deleteTrashEntry({ entryId: deleteName, confirm: true });
      assert.equal(removed.ok, true);
      assert.equal(existsSync(deleteEntry), false);
    }),
);

test(
  "真实模块：80 个汉字项目 id（原始 240 UTF-8 字节、编码后条目名 >200）的 delete→listTrash→restore→再次删除+deleteTrashEntry 全流程（hash 条目）",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root } = makeLayout("dsh-proj-long-id-trash-");
      const store = new ProjectStore({ root }).load();
      // Linux/POSIX 的 NAME_MAX 按 UTF-8 字节计：120 个汉字 = 360 字节，连
      // `<dataRoot>/<projectId>/memory` 都建不出来；80 个汉字 = 240 字节 ≤255，
      // 但可逆编码后的条目名 80*9+25=745 字符会触发 trashDirFor 的 hash 条目名。
      const longId = "长".repeat(80);
      assert.equal(Buffer.byteLength(longId, "utf8"), 240);
      assert.ok(Buffer.byteLength(longId, "utf8") <= 255);
      const projectName = "Long ID 项目 😀";
      store.restoreProject({
        project: {
          id: longId,
          name: projectName,
          state: "active",
          policy: { danger: { purgeAfterRetention: false } },
        },
        threads: [{ sessionId: "session-long", state: "idle" }],
      });
      store.save();
      const contentDir = join(root, longId);
      mkdirSync(join(contentDir, "memory"), { recursive: true });
      writeFileSync(join(contentDir, "instructions.md"), "# long id\n");
      writeFileSync(join(contentDir, "memory", "MEMORY.md"), "- long\n");
      const workspaceDir = projectWorkspaceDir(root, longId);
      mkdirSync(workspaceDir, { recursive: true });
      writeFileSync(join(workspaceDir, "note.txt"), "workspace data\n");
      assert.equal(initializePrivateStorage(root), true);
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });

      const fixedNow = Date.UTC(2027, 0, 1, 0, 0, 0, 0);
      const realNow = Date.now;
      /** @type {string} */
      let entryId = "";
      try {
        Date.now = () => fixedNow;
        const deletion = createProjectDeletion(deletionDeps(root, store));
        const preview = await deletion.previewDeleteProject(longId);
        assert.equal(preview.impact.hasContentDir, true);
        assert.equal(preview.hasWorkspaceDir, true);
        const deleted = await deletion.deleteProject(longId);
        assert.equal(deleted.deleted, true);
        entryId = String(deleted.trashDir.split("/").at(-1));
      } finally {
        Date.now = realNow;
      }
      assert.match(entryId, /^h~[0-9a-f]{64}-2027-01-01T00-00-00-000Z$/u);
      assert.equal(isHashedTrashEntryName(entryId), true);
      assert.equal(isSafeTrashEntryId(entryId), true);
      assert.ok(entryId.length <= 200);
      assert.equal(
        entryId,
        String(trashDirFor({ dataRoot: root, projectId: longId, now: fixedNow }).split("/").at(-1)),
        "hash 条目名必须由同一个 80 汉字 ID 生成",
      );
      const manifest = JSON.parse(
        readFileSync(join(root, "trash", entryId, "manifest.json"), "utf8"),
      );
      assert.equal(manifest.project.id, longId);
      assert.equal(manifest.moved, true);
      assert.equal(store.getProject(longId), undefined);
      assert.equal(existsSync(join(root, "trash", entryId, "content", "instructions.md")), true);
      assert.equal(existsSync(join(root, "trash", entryId, "workspace", "note.txt")), true);

      const listed = trash.listTrash();
      assert.equal(listed.entries.length, 1);
      assert.equal(listed.entries[0].entryId, entryId);
      assert.equal(listed.entries[0].projectId, longId);
      assert.equal(listed.entries[0].name, projectName);
      assert.equal(listed.entries[0].threadCount, 1);
      assert.equal(listed.entries[0].restorable, true);
      assert.ok(listed.entries[0].sizeBytes > 0);

      const restored = trash.restoreTrash(entryId);
      assert.equal(restored.ok, true);
      assert.equal(restored.projectId, longId);
      assert.equal(restored.name, projectName);
      assert.equal(store.getProject(longId)?.name, projectName);
      assert.equal(store.listThreads(longId)[0]?.sessionId, "session-long");
      assert.equal(readFileSync(join(contentDir, "instructions.md"), "utf8"), "# long id\n");
      assert.equal(readFileSync(join(contentDir, "memory", "MEMORY.md"), "utf8"), "- long\n");
      assert.equal(readFileSync(join(workspaceDir, "note.txt"), "utf8"), "workspace data\n");
      assert.equal(existsSync(join(root, "trash", entryId)), false);

      // 再次删除：同一长 id 生成同一 hash 段但新时间戳的条目；deleteTrashEntry 走确认流程。
      /** @type {string} */
      let secondEntryId = "";
      const realNow2 = Date.now;
      try {
        Date.now = () => fixedNow + 1500;
        const deletedAgain = await createProjectDeletion(deletionDeps(root, store)).deleteProject(
          longId,
        );
        secondEntryId = String(deletedAgain.trashDir.split("/").at(-1));
      } finally {
        Date.now = realNow2;
      }
      assert.notEqual(secondEntryId, entryId);
      assert.equal(isHashedTrashEntryName(secondEntryId), true);
      const secondDry = trash.deleteTrashEntry({ entryId: secondEntryId });
      assert.equal(secondDry.ok, false);
      assert.equal(secondDry.reason, "confirm-required");
      assert.equal(existsSync(join(root, "trash", secondEntryId)), true);
      const removed = trash.deleteTrashEntry({ entryId: secondEntryId, confirm: true });
      assert.equal(removed.ok, true);
      assert.equal(existsSync(join(root, "trash", secondEntryId)), false);
      assert.equal(existsSync(contentDir), false);
      assert.equal(existsSync(workspaceDir), false);
    }),
);

test(
  "真实模块：purgeTrash 按 manifest 归属两个不同长 ID hash 条目，dry-run/开关/confirm 只清目标",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { root } = makeLayout("dsh-proj-purge-long-hash-");
      const store = new ProjectStore({ root }).load();
      const idA = "甲".repeat(80);
      const idB = "乙".repeat(80);
      assert.ok(Buffer.byteLength(idA, "utf8") <= 255);
      assert.ok(Buffer.byteLength(idB, "utf8") <= 255);
      for (const [id, name, switchOn] of [
        [idA, "Long A", true],
        [idB, "Long B", false],
      ]) {
        store.restoreProject({
          project: {
            id,
            name,
            state: "active",
            policy: { danger: { purgeAfterRetention: switchOn } },
          },
          threads: [],
        });
      }
      store.save();
      const oldNow = Date.parse("2020-01-01T00:00:00Z");
      const entries = [idA, idB].map((/** @type {string} */ id, index) => {
        const entry = trashDirFor({ dataRoot: root, projectId: id, now: oldNow + index });
        mkdirSync(entry, { recursive: true });
        writeFileSync(
          join(entry, "manifest.json"),
          JSON.stringify({
            format: 1,
            deletedAt: new Date(oldNow).toISOString(),
            project: { id, name: index === 0 ? "Long A" : "Long B", state: "active" },
            threads: [],
          }),
        );
        return entry;
      });
      const entryA = String(entries[0]);
      const entryB = String(entries[1]);
      const nameA = String(entryA.split("/").at(-1));
      const nameB = String(entryB.split("/").at(-1));
      assert.equal(isHashedTrashEntryName(nameA), true);
      assert.equal(isHashedTrashEntryName(nameB), true);
      assert.notEqual(nameA, nameB, "两个不同长 ID 的 hash 条目名不能碰撞");
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });
      const dry = trash.purgeTrash({ dryRun: true, retentionDays: 1, projectId: idA });
      assert.equal(dry.ok, true);
      assert.deepEqual(
        dry.eligible.map((/** @type {any} */ entry) => entry.name),
        [nameA],
      );
      assert.equal(dry.purged.length, 0);
      assert.equal(existsSync(entryA), true);
      assert.equal(existsSync(entryB), true);
      const noConfirm = trash.purgeTrash({ dryRun: false, retentionDays: 1, projectId: idA });
      assert.equal(noConfirm.ok, false);
      assert.equal(noConfirm.reason, "confirm-required");
      assert.equal(existsSync(entryA), true);
      const offB = trash.purgeTrash({
        dryRun: false,
        confirm: "purge",
        retentionDays: 1,
        projectId: idB,
      });
      assert.equal(offB.ok, false);
      assert.equal(offB.reason, "switch-off");
      assert.equal(existsSync(entryB), true);
      const purgedA = trash.purgeTrash({
        dryRun: false,
        confirm: "purge",
        retentionDays: 1,
        projectId: idA,
      });
      assert.equal(purgedA.ok, true);
      assert.deepEqual(purgedA.purged, [nameA]);
      assert.equal(existsSync(entryA), false);
      assert.equal(existsSync(entryB), true, "不能误删另一个长 ID 项目的条目");
      assert.ok(purgedA.manifestPath && existsSync(purgedA.manifestPath));
      const projectB = store.state.projects[idB];
      projectB.policy.danger.purgeAfterRetention = true;
      const purgedB = trash.purgeTrash({
        dryRun: false,
        confirm: "purge",
        retentionDays: 1,
        projectId: idB,
      });
      assert.equal(purgedB.ok, true);
      assert.deepEqual(purgedB.purged, [nameB]);
      assert.equal(existsSync(entryB), false);
      assert.equal(
        store.state.audit.some(
          (/** @type {any} */ row) => row.action === "trash/purged" && row.count === 1,
        ),
        true,
      );
    }),
);

test(
  "真实模块：hash 条目 manifest 为 symlink/坏 JSON 时 purge 过滤不跟随，全局清理也不删不可归属条目",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-purge-hash-manifest-");
      const outside = join(base, "outside");
      mkdirSync(outside);
      const idA = "甲".repeat(80);
      const idB = "乙".repeat(80);
      assert.ok(Buffer.byteLength(idA, "utf8") <= 255);
      assert.ok(Buffer.byteLength(idB, "utf8") <= 255);
      const outsideText = JSON.stringify({
        format: 1,
        project: { id: idA, name: "Outside" },
        threads: [],
      });
      const outsideManifest = join(outside, "manifest.json");
      writeFileSync(outsideManifest, outsideText);
      chmodSync(outsideManifest, 0o644);
      const store = new ProjectStore({ root }).load();
      for (const id of [idA, idB]) {
        store.restoreProject({
          project: {
            id,
            name: id === idA ? "A" : "B",
            state: "active",
            policy: { danger: { purgeAfterRetention: true } },
          },
          threads: [],
        });
      }
      store.save();
      const oldNow = Date.parse("2020-01-01T00:00:00Z");
      const goodEntry = trashDirFor({ dataRoot: root, projectId: idA, now: oldNow });
      const linkedEntry = trashDirFor({ dataRoot: root, projectId: idA, now: oldNow + 1000 });
      const badEntry = trashDirFor({ dataRoot: root, projectId: idB, now: oldNow });
      for (const entry of [goodEntry, linkedEntry, badEntry]) mkdirSync(entry, { recursive: true });
      const manifestText = (/** @type {string} */ id) =>
        JSON.stringify({
          format: 1,
          deletedAt: new Date(oldNow).toISOString(),
          project: { id, name: "X", state: "active" },
          threads: [],
        });
      writeFileSync(join(goodEntry, "manifest.json"), manifestText(idA));
      symlinkSync(outsideManifest, join(linkedEntry, "manifest.json"), "file");
      writeFileSync(join(badEntry, "manifest.json"), '{"format":1,"project":');
      const goodName = String(goodEntry.split("/").at(-1));
      const linkedName = String(linkedEntry.split("/").at(-1));
      const badName = String(badEntry.split("/").at(-1));
      const trash = createProjectTrash({
        getStore: () => store,
        dataRoot: root,
        sizeOf: (/** @type {string} */ dir) => privateTreeSizeSync(root, dir),
      });
      const dryA = trash.purgeTrash({ dryRun: true, retentionDays: 1, projectId: idA });
      assert.deepEqual(
        dryA.eligible.map((/** @type {any} */ entry) => entry.name),
        [goodName],
        "symlink manifest 不跟随，也不能被算进目标过滤",
      );
      const dryB = trash.purgeTrash({ dryRun: true, retentionDays: 1, projectId: idB });
      assert.deepEqual(dryB.eligible, [], "坏 JSON manifest 不匹配任何目标");
      const dryGlobal = trash.purgeTrash({ dryRun: true, retentionDays: 1 });
      assert.deepEqual(
        dryGlobal.eligible.map((/** @type {any} */ entry) => entry.name),
        [goodName],
        "全局清理只纳入能确认归属的条目",
      );
      const purged = trash.purgeTrash({
        dryRun: false,
        confirm: "purge",
        retentionDays: 1,
        projectId: idA,
      });
      assert.equal(purged.ok, true);
      assert.deepEqual(purged.purged, [goodName]);
      assert.equal(existsSync(goodEntry), false);
      assert.equal(existsSync(linkedEntry), true);
      assert.equal(existsSync(badEntry), true);
      assert.equal(lstatSync(join(linkedEntry, "manifest.json")).isSymbolicLink(), true);
      assert.equal(readFileSync(outsideManifest, "utf8"), outsideText);
      const global = trash.purgeTrash({ dryRun: false, confirm: "purge", retentionDays: 1 });
      assert.equal(global.ok, true);
      assert.deepEqual(global.purged, []);
      assert.equal(existsSync(linkedEntry), true, "不可归属的 symlink manifest 条目保留");
      assert.equal(existsSync(badEntry), true, "不可归属的坏 JSON 条目保留");
      assert.equal(existsSync(join(root, "trash", linkedName)), true);
      assert.equal(existsSync(join(root, "trash", badName)), true);
    }),
);
