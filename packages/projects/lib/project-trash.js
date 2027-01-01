// @ts-check
// **项目回收站**：看（listTrash）/ 清单条（deleteTrashEntry）/ 还原（restoreTrash）/ 按保留期清理（purgeTrash）。
//
// 为什么从 service.js 抽出来：这是 ADR 0002（破坏性操作）的落地形态——默认 dry-run、
// 真删要显式 confirm、必须能看能还原。四个动作共享同一套「trash 目录 + manifest」知识，
// 与项目/线程/审批的业务逻辑无关。依赖只有「取 store + 数据根 + 目录体积统计」。
// 所有路径都走 private-storage.js 守卫：trash 根/条目/manifest/content/workspace 的符号链接
// 一律 fail-closed（不读、不删、不搬移链接目标）；删除只作用于私有根内真实非 symlink 条目。

import { dirname, join, resolve } from "node:path";

import { projectWorkspaceDir } from "./paths.js";
import {
  assertProjectContentDirSafeSync,
  ensurePrivateDirSync,
  ensureProjectWorkspaceDirSync,
  lstatPrivateEntrySync,
  movePrivateEntrySync,
  ProjectsStorageError,
  readdirPrivateSync,
  readPrivateFileSync,
  removePrivateEntrySync,
  tightenProjectContentDirSync,
  writePrivateFileAtomicSync,
} from "./private-storage.js";
import { buildPurgeManifest, DEFAULT_RETENTION_DAYS, selectExpired } from "./purge.js";
import { isSafeRecordKey } from "./store.js";
import {
  isHashedTrashEntryName,
  isSafeTrashEntryId,
  TRASH_DIR,
  trashProjectIdOf,
} from "./trash.js";

/**
 * 认不出的条目保留在列表里并标不可恢复，绝不静默忽略（约定 1）。
 * @param {string} entryId
 * @returns {any}
 */
function unrestorableTrashEntry(entryId) {
  return {
    entryId,
    projectId: "",
    name: entryId,
    deletedAt: 0,
    threadCount: 0,
    sizeBytes: 0,
    restorable: false,
  };
}

/**
 * 读取回收站条目 manifest.json 里记录的真实项目 id（hash 条目无法从目录名反解）。
 * 守卫只读：条目/manifest 必须是真实文件（不跟随符号链接）；坏 JSON/非法 id 返回空串。
 * 读取异常一律按无法识别处理，不能让清理枚举因此中断或误归属。
 * @param {string} dataRoot
 * @param {string} dir
 * @returns {string}
 */
function manifestProjectIdOf(dataRoot, dir) {
  const manifestPath = join(dir, "manifest.json");
  try {
    const info = lstatPrivateEntrySync(dataRoot, manifestPath);
    if (info === null || info.isSymbolicLink() || !info.isFile()) return "";
    const text = readPrivateFileSync(dataRoot, manifestPath);
    if (text === null) return "";
    const manifest = JSON.parse(text);
    const id = manifest?.project?.id;
    return typeof id === "string" && isSafeRecordKey(id) ? id : "";
  } catch {
    return "";
  }
}

/**
 * 回收站条目的项目 id：常规/旧式可逆编码名直接解码；hash 条目（或名字解析为空）走
 * manifest.json（受守卫只读）。无法确认归属时返回空串，调用方不得按项目匹配或清理。
 * @param {string} dataRoot
 * @param {string} name
 * @param {string} dir
 * @returns {string}
 */
function trashEntryProjectIdOf(dataRoot, name, dir) {
  const fromName = trashProjectIdOf(name);
  if (fromName !== "" && !isHashedTrashEntryName(name)) return fromName;
  return manifestProjectIdOf(dataRoot, dir);
}

/**
 * 解析一个回收站条目目录：缺失报 not found；符号链接/非目录 fail-closed。
 * @param {string} dataRoot
 * @param {string} entryId
 * @returns {string}
 */
function trashEntryDirOf(dataRoot, entryId) {
  const trashRoot = join(dataRoot, TRASH_DIR);
  const dir = join(trashRoot, entryId);
  // 条目必须是 trash/ 下的直接真实子目录：拒绝空/`.`/`..`/路径分隔符/根自身/越界。
  const trashAbs = resolve(trashRoot);
  const dirAbs = resolve(dir);
  if (dirAbs === trashAbs || dirname(dirAbs) !== trashAbs) {
    throw new Error("projects: invalid trash entry");
  }
  const info = lstatPrivateEntrySync(dataRoot, dir);
  if (info === null) throw new Error(`projects: trash entry not found ${entryId}`);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new ProjectsStorageError(
      info.isSymbolicLink() ? "projects-storage-symlink" : "projects-storage-not-directory",
      `refusing unsafe trash entry: ${entryId}`,
    );
  }
  return dir;
}

/**
 * 恢复前预检：content/workspace 的源与目标若为符号链接/非目录立即 fail-closed，
 * 不把链接搬入，也不等到元数据已恢复后才发现。
 * @param {string} dataRoot
 * @param {string} dir
 * @param {string} entryId
 * @param {string} projectId
 * @returns {void}
 */
function assertRestoreTargetsSafe(dataRoot, dir, entryId, projectId) {
  const restoreTargets = [
    ["content", join(dataRoot, projectId)],
    ["workspace", projectWorkspaceDir(dataRoot, projectId)],
  ];
  for (const [name, target] of restoreTargets) {
    const source = join(dir, name);
    const sourceInfo = lstatPrivateEntrySync(dataRoot, source);
    if (sourceInfo === null) continue;
    if (sourceInfo.isSymbolicLink() || !sourceInfo.isDirectory()) {
      throw new ProjectsStorageError(
        sourceInfo.isSymbolicLink() ? "projects-storage-symlink" : "projects-storage-not-directory",
        `refusing unsafe trash ${name} entry: ${entryId}`,
      );
    }
    // 回收站 content 的完整已知布局（instructions/AGENTS/memory/fragments）只读预检：
    // 嵌套 symlink/非预期类型必须在 store.restoreProject() 与任何搬移之前 fail-closed。
    if (name === "content") assertProjectContentDirSafeSync(dataRoot, source);
    const targetInfo = lstatPrivateEntrySync(dataRoot, target);
    if (targetInfo !== null && (targetInfo.isSymbolicLink() || !targetInfo.isDirectory())) {
      throw new ProjectsStorageError(
        targetInfo.isSymbolicLink() ? "projects-storage-symlink" : "projects-storage-not-directory",
        `refusing unsafe restore target: ${target}`,
      );
    }
  }
}

/**
 * 只保留可以恢复到仓储的线程（同 sessionId 已属于别的项目时不覆盖）。
 * @param {any} manifest
 * @param {any} store
 * @param {string} projectId
 * @returns {any[]}
 */
function restorableThreads(manifest, store, projectId) {
  return (Array.isArray(manifest.threads) ? manifest.threads : []).filter(
    (/** @type {any} */ thread) => {
      const sessionId = String(thread?.sessionId ?? "");
      if (sessionId === "") return false;
      const current = store.state?.threads?.[sessionId];
      return !current || String(current.projectId ?? "") === projectId;
    },
  );
}

/**
 * 把本次已搬出回收站的目录搬回原位（失败时尽量回滚，至少不丢数据）。
 * @param {string} dataRoot
 * @param {Array<{ source: string, target: string }>} moved
 * @returns {void}
 */
function rollbackMovedDirs(dataRoot, moved) {
  for (const move of moved.reverse()) {
    try {
      if (lstatPrivateEntrySync(dataRoot, move.target) !== null) {
        movePrivateEntrySync(dataRoot, move.target, move.source);
      }
    } catch {
      /* 单项回滚失败时保留原位（至少不丢数据）；条目可继续重试/手动处理 */
    }
  }
}

/**
 * 搬回一个回收站目录（content/workspace）并收紧权限；失败时回滚本次已搬目录并写审计。
 * @param {{ dataRoot: string, store: any, dir: string, name: string, target: string, label: string, projectId: string, moved: Array<{ source: string, target: string }> }} input
 * @returns {void}
 */
function restoreTrashDirectory(input) {
  const { dataRoot, store, dir, name, target, label, projectId, moved } = input;
  const source = join(dir, name);
  if (lstatPrivateEntrySync(dataRoot, source) === null) return;
  try {
    movePrivateEntrySync(dataRoot, source, target);
    moved.push({ source, target });
    // 恢复 content 后复查 metadata 权限；workspace 只收紧容器（用户内容不动）。
    if (name === "content") tightenProjectContentDirSync(dataRoot, target);
    else ensureProjectWorkspaceDirSync(dataRoot, projectId);
  } catch (error) {
    rollbackMovedDirs(dataRoot, moved);
    store.appendAudit({
      action: "project/restore-content-failed",
      projectId,
      reason: `${label}: ${String(/** @type {any} */ (error)?.message ?? error)}`.slice(0, 160),
    });
    store.save();
    throw new Error(
      `projects: ${label} restore failed (${String(/** @type {any} */ (error)?.message ?? error)})`,
    );
  }
}

/**
 * 恢复完成后的回收站条目清理：失败时保留条目并返回 warning，不假称条目已删除。
 * @param {string} dataRoot
 * @param {any} store
 * @param {string} dir
 * @param {string} projectId
 * @param {string} entryId
 * @returns {string} 空串表示已清理；否则为清理失败原因
 */
function cleanupRestoredTrashDir(dataRoot, store, dir, projectId, entryId) {
  try {
    removePrivateEntrySync(dataRoot, dir);
    return "";
  } catch (error) {
    const warning = String(/** @type {any} */ (error)?.message ?? error).slice(0, 160);
    store.appendAudit({
      action: "project/restore-cleanup-failed",
      projectId,
      entryId,
      reason: warning,
    });
    return warning;
  }
}

/**
 * @param {{
 *   getStore: () => any,
 *   dataRoot: string,
 *   sizeOf: (target: string) => number,
 * }} input
 */
export function createProjectTrash(input) {
  const { getStore, dataRoot, sizeOf } = input;

  /**
   * 回收站里有哪些项目（规格 §7.5 行 4a 的可恢复性：**能删就要能看、能还原**）。
   * 直接扫数据根下的 `trash/`，每个真实条目目录读 manifest.json。
   * trash 根是符号链接时直接 fail-closed（不读外部）；manifest 为符号链接/非普通文件时
   * 保留不可恢复条目但不读目标；条目本身是符号链接时同样只保留不可恢复线索。
   */
  function listTrash() {
    const root = join(dataRoot, TRASH_DIR);
    /** @type {any[]} */
    const entries = [];
    for (const dirent of readdirPrivateSync(dataRoot, root)) {
      const name = String(dirent.name);
      const dir = join(root, name);
      const info = lstatPrivateEntrySync(dataRoot, dir);
      if (info === null) continue;
      if (info.isSymbolicLink()) {
        entries.push(unrestorableTrashEntry(name));
        continue;
      }
      if (!info.isDirectory()) continue;
      const manifestPath = join(dir, "manifest.json");
      const manifestInfo = lstatPrivateEntrySync(dataRoot, manifestPath);
      if (manifestInfo === null) continue;
      if (manifestInfo.isSymbolicLink() || !manifestInfo.isFile()) {
        entries.push(unrestorableTrashEntry(name));
        continue;
      }
      try {
        const text = readPrivateFileSync(dataRoot, manifestPath);
        if (text === null) continue;
        const manifest = JSON.parse(text);
        const deletedAt = Date.parse(String(manifest?.deletedAt ?? "")) || 0;
        const project = manifest?.project ?? {};
        entries.push({
          entryId: name,
          projectId: String(project.id ?? ""),
          name: String(project.name ?? "(未命名)"),
          deletedAt,
          threadCount: Array.isArray(manifest?.threads) ? manifest.threads.length : 0,
          sizeBytes: sizeOf(dir),
          restorable: String(project.id ?? "") !== "",
        });
      } catch {
        // 认不出的条目保留在列表里并标不可恢复，绝不静默忽略（约定 1）
        entries.push(unrestorableTrashEntry(name));
      }
    }
    entries.sort((a, b) => b.deletedAt - a.deletedAt);
    return { entries };
  }

  /**
   * 彻底删除**一个**回收站条目（不可恢复）。ADR 0002：必须显式 confirm，并写审计。
   * 与 purgeTrash 的区别：那个只清「超过保留期」的，这个是用户主动清"刚删错又不想留"的。
   * 只删私有根内真实非 symlink 的条目目录（内部符号链接只 unlink 链接本身，不跟随目标）。
   * @param {{ entryId?: string, confirm?: boolean }} [options]
   */
  function deleteTrashEntry(options) {
    const input = options ?? {};
    const entryId = String(input.entryId ?? "");
    if (!isSafeTrashEntryId(entryId)) {
      throw new Error("projects: invalid trash entry");
    }
    const dir = trashEntryDirOf(dataRoot, entryId);
    if (input.confirm !== true) {
      // 不确认时只报影响面，不动手（与 purgeTrash 的 dry-run 同款语义）
      return { ok: false, reason: "confirm-required", entryId, bytes: sizeOf(dir) };
    }
    const bytes = sizeOf(dir);
    removePrivateEntrySync(dataRoot, dir);
    const store = getStore();
    store.appendAudit({ action: "trash/entry-deleted", entryId, bytes });
    store.save();
    return { ok: true, entryId, bytes };
  }

  /**
   * 从回收站恢复一个项目（把 manifest 里的元数据放回仓储，内容目录搬回去）。
   * 恢复前先验证源/目标（符号链接 fail-closed）；搬移走守卫，恢复 content 后复查其
   * metadata 权限（instructions.md / AGENTS.md / memory/** 收紧，未知子项不触碰）。
   * @param {string} entryId 回收站子目录名（不接受路径分隔符）
   */
  function restoreTrash(entryId) {
    const store = getStore();
    const id = String(entryId ?? "");
    if (!isSafeTrashEntryId(id)) {
      throw new Error("projects: invalid trash entry");
    }
    const dir = trashEntryDirOf(dataRoot, id);
    const manifestPath = join(dir, "manifest.json");
    const manifestInfo = lstatPrivateEntrySync(dataRoot, manifestPath);
    if (manifestInfo === null) throw new Error(`projects: trash entry not found ${id}`);
    if (manifestInfo.isSymbolicLink() || !manifestInfo.isFile()) {
      throw new ProjectsStorageError(
        manifestInfo.isSymbolicLink() ? "projects-storage-symlink" : "projects-storage-not-file",
        `refusing unsafe trash manifest: ${id}`,
      );
    }
    const manifestText = readPrivateFileSync(dataRoot, manifestPath);
    if (manifestText === null) throw new Error(`projects: trash entry not found ${id}`);
    const manifest = JSON.parse(manifestText);
    const project = manifest?.project;
    if (!project?.id) throw new Error("projects: trash manifest has no project");
    // AUD-PROJ-11：manifest 是**回收站里的文件**，可能被本地改坏/改过。它里面的 project.id
    // 会被拼进 `<dataRoot>/<id>` 与 `<dataRoot>/workspaces/<id>` 做 rename 目标：
    // 以前只校验回收站**目录名**，manifest 里改成 `../../x` 就能把内容搬出数据根。
    // 与 store.load 同口径（isSafeRecordKey）再拒一次，纵深防御。
    if (!isSafeRecordKey(String(project.id))) {
      store.appendAudit({
        action: "project/restore-refused",
        entryId: id,
        reason: "unsafe-project-id",
      });
      store.save();
      throw new Error("projects: trash manifest has an unsafe project id");
    }
    // 恢复前预检：content/workspace 的源与目标若为符号链接/非目录立即 fail-closed；
    // content 的完整已知布局（含 memory/fragments 嵌套）也在 store.restoreProject 之前只读校验。
    assertRestoreTargetsSafe(dataRoot, dir, id, String(project.id));

    // 同一 sessionId 可能已被挂到别的项目：恢复时不能静默覆盖那条线程（复审 P2）。
    const restoredThreads = restorableThreads(manifest, store, String(project.id));
    const skippedThreads =
      (Array.isArray(manifest.threads) ? manifest.threads : []).length - restoredThreads.length;
    // 先搬内容目录与 workspace（在任何 store 元数据变更之前）；记录已搬目录，失败时回滚进回收站。
    /** @type {Array<{ source: string, target: string }>} */
    const moved = [];
    const rollbackMoved = () => rollbackMovedDirs(dataRoot, moved);
    /** @param {string} name @param {string} target @param {string} label */
    const restoreDir = (name, target, label) =>
      restoreTrashDirectory({
        dataRoot,
        store,
        dir,
        name,
        target,
        label,
        projectId: String(project.id),
        moved,
      });
    restoreDir("content", join(dataRoot, String(project.id)), "content");
    // 无目录项目的线程 cwd 在 dataRoot/workspaces/<id>：删除时搬进回收站，恢复必须搬回去
    restoreDir("workspace", projectWorkspaceDir(dataRoot, project.id), "workspace");
    // 元数据在搬移之后恢复；若 store 拒绝（例如同 id 已存在），把已搬目录回滚回收站，保持可重试。
    /** @type {any} */
    let restored;
    try {
      restored = store.restoreProject({
        project,
        threads: restoredThreads,
        usage: manifest?.usage ?? null,
      });
    } catch (error) {
      rollbackMoved();
      throw error;
    }
    const cleanupWarning = cleanupRestoredTrashDir(dataRoot, store, dir, project.id, id);
    store.appendAudit({
      action: "project/restored",
      projectId: project.id,
      entryId: id,
      threadCount: restored.threadCount,
      ...(skippedThreads > 0 ? { skippedThreads } : {}),
      ...(cleanupWarning ? { cleanupWarning } : {}),
    });
    store.save();
    return {
      ok: true,
      projectId: project.id,
      name: restored.project.name,
      threadCount: restored.threadCount,
      ...(cleanupWarning ? { cleanupWarning } : {}),
    };
  }

  /**
   * 回收站保留期清理（规格 §7.5 行 4c）。
   * 三道硬前提：开关 `purgeAfterRetention` 打开、调用方显式确认、只处理**超保留期**的条目。
   * 默认 dry-run：只报告「会删什么」，不真删。
   * @param {{ dryRun?: boolean, confirm?: string, retentionDays?: number, projectId?: string }} [options]
   * @returns {{ ok: boolean, reason?: string, eligible: any[], kept: number, purged: string[], manifestPath: string|null }}
   */
  function purgeTrash(options) {
    const store = getStore();
    const input = options ?? {};
    const dryRun = input.dryRun !== false; // 省略时按 dry-run 处理，删东西必须是显式选择

    /** @type {any[]} */
    const entries = [];
    const onlyProjectId = input.projectId ? String(input.projectId) : "";
    const dir = join(dataRoot, TRASH_DIR);
    // trash 根是符号链接时 readdirPrivateSync 直接 fail-closed（不枚举外部目录）。
    for (const entry of readdirPrivateSync(dataRoot, dir)) {
      if (entry.isDirectory() !== true) continue;
      const name = String(entry.name);
      const full = join(dir, name);
      const info = lstatPrivateEntrySync(dataRoot, full);
      if (info === null || info.isSymbolicLink() || !info.isDirectory()) continue;
      // 常规名从目录名解码；hash 条目/名字解析为空时安全读 manifest 的 project.id。
      const projectId = trashEntryProjectIdOf(dataRoot, name, full);
      if (projectId === "" || (onlyProjectId !== "" && projectId !== onlyProjectId)) continue;
      entries.push({ name, projectId, path: full, bytes: sizeOf(full) });
    }
    // 开关语义：按项目过滤时看该项目的开关；全局清理时"任一项目打开"即可（旧口径）
    const projects = onlyProjectId
      ? [store.getProject(onlyProjectId)].filter(Boolean)
      : store.listProjects();

    const retentionDays = Number.isFinite(input.retentionDays)
      ? Number(input.retentionDays)
      : DEFAULT_RETENTION_DAYS;
    const { eligible, kept } = selectExpired(entries, { retentionDays });

    if (dryRun) {
      return { ok: true, eligible, kept, purged: [], manifestPath: null };
    }

    // 真删：开关 + 显式确认
    const switchOn = projects.some(
      (/** @type {any} */ project) => project?.policy?.danger?.purgeAfterRetention === true,
    );
    if (!switchOn) {
      store.appendAudit({ action: "trash/purge-refused", reason: "switch-off" });
      store.save();
      return { ok: false, reason: "switch-off", eligible, kept, purged: [], manifestPath: null };
    }
    if (String(input.confirm ?? "").trim() !== "purge") {
      store.appendAudit({ action: "trash/purge-refused", reason: "confirm-required" });
      store.save();
      return {
        ok: false,
        reason: "confirm-required",
        eligible,
        kept,
        purged: [],
        manifestPath: null,
      };
    }

    // ② 执行前生成可恢复清单（受守卫的原子写，0600）
    const purgedAt = new Date().toISOString();
    const manifest = buildPurgeManifest({ purgedAt, retentionDays, entries: eligible });
    const manifestPath = join(dataRoot, "trash", `purge-${purgedAt.replace(/[:.]/gu, "-")}.md`);
    try {
      ensurePrivateDirSync(dataRoot, join(dataRoot, TRASH_DIR));
      writePrivateFileAtomicSync(dataRoot, manifestPath, manifest);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      store.appendAudit({ action: "trash/purge-refused", reason: `manifest-failed: ${message}` });
      store.save();
      return {
        ok: false,
        reason: "manifest-failed",
        eligible,
        kept,
        purged: [],
        manifestPath: null,
      };
    }

    const purged = [];
    for (const entry of eligible) {
      try {
        // 守卫删除再次复核：只用目录项、拒绝 symlink 条目，内部链接不跟随。
        removePrivateEntrySync(dataRoot, entry.path);
        purged.push(entry.name);
      } catch {
        /* 单个失败不影响其它；下面审计里会体现数量差异 */
      }
    }
    store.appendAudit({
      action: "trash/purged",
      count: purged.length,
      eligible: eligible.length,
      kept,
      retentionDays,
      manifestPath,
    });
    store.save();
    return { ok: true, eligible, kept, purged, manifestPath };
  }

  return { listTrash, deleteTrashEntry, restoreTrash, purgeTrash };
}
