// @ts-check
// POSIX 权限回归（真实模块）：ProjectStore / project-files / memory-store /
// project-content / project-template-io 在临时目录里的守卫行为：load/save/隔离、
// symlink 拒绝、原子索引回滚、folderless vs 绑定用户目录模板、以及源码接线守卫。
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
  symlinkSync,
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
  ensureProjectCwdSync,
  ensureProjectWorkspaceDirSync,
  ProjectsStorageError,
} from "../lib/private-storage.js";
import { createProjectContent } from "../lib/project-content.js";
import { listMemoryFiles, readProjectFiles } from "../lib/project-files.js";
import { applyManagedTemplateSync, createProjectTemplateSync } from "../lib/project-template-io.js";
import { ProjectStore } from "../lib/store.js";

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

// ---------------------------------------------------------------------------
// 迁移：已知私有路径 0700/0600，内容与 mtime 不变，不递归 chmod workspace 用户文件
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

test(
  "memory-store：forget 碎片删除失败不改索引；索引原子写失败回滚碎片并返回安全失败",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-forget-atomic-");
      mkdirSync(root);
      const added = addFragment(root, "prj_forget_fail", "A", "alpha");
      assert.equal(added.ok, true);
      const indexFile = memoryIndexPath(root, "prj_forget_fail");
      const fragmentsDir = join(root, "prj_forget_fail", "memory", "fragments");
      const fragmentFile = join(fragmentsDir, "a.md");
      // 索引里保留一条普通记忆，确保 removeMemoryBlock 后仍非空（走原子写而不是直接删索引）。
      const indexBefore = `${readFileSync(indexFile, "utf8").trimEnd()}\n\n- plain note\n`;
      writeFileSync(indexFile, indexBefore);
      chmodSync(indexFile, 0o600);

      // 碎片删除失败（目录不可写，非 root）：索引必须保持原样，碎片仍在。
      if (typeof process.getuid !== "function" || process.getuid() !== 0) {
        chmodSync(fragmentsDir, 0o500);
        try {
          const failedDelete = forgetMemoryItem(root, "prj_forget_fail", "fragment", "a");
          assert.equal(failedDelete.ok, false);
          if (!failedDelete.ok) assert.equal(failedDelete.reason, "forget/failed");
          assert.equal(readFileSync(indexFile, "utf8"), indexBefore, "删除失败时索引不能变");
          assert.equal(existsSync(fragmentFile), true, "删除失败时碎片仍在");
        } finally {
          chmodSync(fragmentsDir, 0o700);
        }
      }

      // 索引是硬链接（写入守卫拒绝硬链接）：先删碎片再写索引失败 → 回滚碎片，索引/外部文件不变。
      const outsideIndex = join(base, "outside-index.md");
      writeFileSync(outsideIndex, indexBefore);
      chmodSync(outsideIndex, 0o600);
      rmSync(indexFile);
      linkSync(outsideIndex, indexFile);
      assert.equal(lstatSync(indexFile).nlink, 2);
      const failedWrite = forgetMemoryItem(root, "prj_forget_fail", "fragment", "a");
      assert.equal(failedWrite.ok, false);
      if (!failedWrite.ok) assert.equal(failedWrite.reason, "forget/unsafe-path");
      assert.equal(existsSync(fragmentFile), true, "索引失败后已删碎片必须回滚");
      assert.equal(readFileSync(fragmentFile, "utf8"), "alpha\n");
      assert.equal(readFileSync(outsideIndex, "utf8"), indexBefore, "索引/外部 inode 不变");
      assert.equal(lstatSync(indexFile).nlink, 2);
    }),
);

test(
  "memory-store/project-content：addFragment 索引写失败回滚新碎片；appendMemory 硬链接索引拒绝且外部不变",
  { skip: SKIP_POSIX },
  async () =>
    withUmask022(async () => {
      const { base, root } = makeLayout("dsh-proj-atomic-index-");
      mkdirSync(root);
      const added = addFragment(root, "prj_add_fail", "A", "one");
      assert.equal(added.ok, true);
      const indexFile = memoryIndexPath(root, "prj_add_fail");
      const fragmentsDir = join(root, "prj_add_fail", "memory", "fragments");
      const outsideIndex = join(base, "outside-add-index.md");
      const originalIndex = readFileSync(indexFile, "utf8");
      writeFileSync(outsideIndex, originalIndex);
      chmodSync(outsideIndex, 0o600);
      rmSync(indexFile);
      linkSync(outsideIndex, indexFile);
      const failedAdd = addFragment(root, "prj_add_fail", "B", "two");
      assert.equal(failedAdd.ok, false);
      if (!failedAdd.ok) assert.equal(failedAdd.reason, "fragment/unsafe-path");
      assert.deepEqual(readdirSync(fragmentsDir), ["a.md"], "索引写失败时新碎片必须回滚");
      assert.equal(readFileSync(outsideIndex, "utf8"), originalIndex);

      // project-content.appendMemory：索引是硬链接 → read 允许、atomic 写拒绝，外部 index 不变。
      const projectId = "prj_append_fail";
      const memoryDir = join(root, projectId, "memory");
      mkdirSync(memoryDir, { recursive: true });
      const outsideMemory = join(base, "outside-memory.md");
      writeFileSync(outsideMemory, "# index\n- old\n");
      chmodSync(outsideMemory, 0o600);
      const memoryIndex = memoryIndexPath(root, projectId);
      linkSync(outsideMemory, memoryIndex);
      /** @type {any[]} */
      const audit = [];
      const content = createProjectContent({
        requireStore: () => ({
          state: { audit },
          getProject: (/** @type {string} */ id) => (id === projectId ? { id } : undefined),
          appendAudit: (/** @type {any} */ entry) => audit.push(entry),
          save() {},
        }),
        dataRoot: root,
        listMemoryFragments: (/** @type {string} */ id) => listFragments(root, id),
      });
      assert.throws(
        () => content.appendMemory(projectId, "- new"),
        (error) => isStorageError(error, "projects-storage-hardlink"),
      );
      assert.equal(readFileSync(outsideMemory, "utf8"), "# index\n- old\n");
      assert.equal(lstatSync(memoryIndex).nlink, 2);
    }),
);

test("守卫：ProjectsService 构造前必须先初始化、所有已知私有入口接入守卫（源码守卫）", () => {
  /** @param {string} source */
  const stripComments = (source) =>
    source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/.*$/gmu, "");
  const serviceSource = readFileSync(new URL("../lib/service.js", import.meta.url), "utf8");
  const initAt = serviceSource.indexOf("initializePrivateStorage(this.dataRoot, this.logger)");
  const loadAt = serviceSource.indexOf("new ProjectStore({ root: this.dataRoot }).load()");
  assert.ok(initAt > 0 && loadAt > initAt, "initializePrivateStorage 必须在 store.load() 之前");
  assert.match(serviceSource, /this\.privateStorageReady = initializePrivateStorage/u);
  // P1-1：service reminder 的无目录 workspace 准备失败必须在 schedule.create 之前返回。
  const reminderAt = serviceSource.indexOf("  async createReminder(");
  assert.ok(reminderAt > 0);
  const reminderRegion = serviceSource.slice(reminderAt, reminderAt + 3500);
  const preparedAt = reminderRegion.indexOf("prepareProjectCwdSync(this.dataRoot, project, cwd)");
  const scheduleCreateAt = reminderRegion.indexOf("schedule.create(");
  assert.ok(
    preparedAt > 0 && scheduleCreateAt > preparedAt,
    "createReminder 必须先 prepareProjectCwdSync 再 schedule.create",
  );
  assert.match(
    reminderRegion,
    /if \(!prepared\.ok\) \{\s*return \{ ok: false, reason: prepared\.reason \};/u,
  );
  // emptyTrash 委托经过守卫的 helper（trash 根/条目 symlink 预检）。
  const emptyAt = serviceSource.indexOf("  emptyTrash(options) {");
  assert.ok(emptyAt > 0);
  const emptyRegion = serviceSource.slice(emptyAt, emptyAt + 1200);
  assert.match(emptyRegion, /inspectPrivateTrashEntriesSync\(this\.dataRoot, root\)/u);
  assert.match(emptyRegion, /clearPrivateTrashEntriesSync\(this\.dataRoot, root\)/u);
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
  // P1-1：thread 的 workspace 准备失败必须抛出（不能吞掉后继续 createSession）。
  const threadSource = readFileSync(new URL("../lib/thread.js", import.meta.url), "utf8");
  const workspaceAt = threadSource.indexOf("ensureProjectWorkspaceDirSync(dataRoot, projectId)");
  assert.ok(workspaceAt > 0);
  assert.doesNotMatch(
    threadSource.slice(Math.max(0, workspaceAt - 120), workspaceAt + 120),
    /\bcatch\b/u,
    "thread 的 ensureProjectWorkspaceDirSync 不能被 try/catch 吞掉",
  );
  // P1-1：routine-engine 的 create/update 必须在 prepareProjectCwdSync 失败时审计并返回。
  const routineSource = readFileSync(new URL("../lib/routine-engine.js", import.meta.url), "utf8");
  assert.match(routineSource, /function ensureRoutineWorkspace\(/u);
  assert.equal(
    (routineSource.match(/const workspaceFailure = ensureRoutineWorkspace\(/gu) ?? []).length,
    3,
    "routine create、update 的 create/edit 分支都要检查 workspace",
  );
  assert.match(routineSource, /if \(action === "update"\)[\s\S]{0,500}ensureRoutineWorkspace/u);
  // P2-2：碎片回滚失败不能返回暗示可重试的普通失败。
  assert.match(memorySource, /forget\/rollback-failed/u);
  // P1：迁移不做内容嗅探——只认 projects.json/显式 projectIds + 旧 prj_* 形状。
  const storageSource = stripComments(
    readFileSync(new URL("../lib/private-storage.js", import.meta.url), "utf8"),
  );
  assert.doesNotMatch(
    storageSource,
    /looksLikeProjectContentDir/u,
    "迁移不得对未知顶层目录做内容布局嗅探",
  );
  assert.match(storageSource, /isKnownProjectDirectoryName\(name, projectIds\)/u);
  // P1-2 / P2-3：restore 预检（含嵌套 content 布局）在搬移与 store 恢复之前，失败回滚。
  const trashSource = readFileSync(new URL("../lib/project-trash.js", import.meta.url), "utf8");
  const restoreAt = trashSource.indexOf("  function restoreTrash(");
  assert.ok(restoreAt > 0);
  const restoreRegion = trashSource.slice(restoreAt, restoreAt + 9000);
  const preflightAt = restoreRegion.indexOf("assertRestoreTargetsSafe(");
  const moveAt = restoreRegion.indexOf('restoreDir("content"');
  const storeAt = restoreRegion.indexOf("store.restoreProject(");
  assert.ok(
    preflightAt > 0 && moveAt > preflightAt && storeAt > moveAt,
    "restoreTrash 顺序必须是 预检 → 搬移 → store.restoreProject",
  );
  assert.match(restoreRegion, /rollbackMoved\(\)/u);
  assert.match(restoreRegion, /isSafeTrashEntryId\(id\)/u);
  assert.match(trashSource, /assertProjectContentDirSafeSync\(dataRoot, source\)/u);
  assert.match(trashSource, /cleanupRestoredTrashDir/u);
  assert.match(trashSource, /project\/restore-cleanup-failed/u);
});
