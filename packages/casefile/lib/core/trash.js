// @ts-check
// **项目回收站**：把整个项目目录移进 `<dataRoot>/trash/`、列出可恢复条目、恢复与彻底删除。
//
// 为什么单独一个模块：这四个动作有共同的三条不变量（ADR 0002）——
//   ① 破坏性动作只做**搬迁**，是否允许由上层（actions 的确认框）校验；
//   ② 只认**认识的条目形状**（`<ISO 时间戳>-<projectId>`），来历不明的条目保留并计数，不删不猜；
//   ③ 每条路径都必须能解释「这是哪里来的」——所以路径与条目名都在本模块内生成与解析。
//
// 依赖由调用方注入（`deps`），因此本模块不碰 CaseStore 实例，可脱离它阅读与测试。
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  assertPrivateDirSync,
  assertPrivateReadableSync,
  CasefileStorageError,
  ensurePrivateDirSync,
  movePrivateEntrySync,
  readdirPrivateSync,
} from "../private-storage.js";

import { CaseStoreError } from "./errors.js";

import { ID_RE } from "./model.js";

/** 回收站条目名：`<ISO 时间戳（: . 换成 -）>-<projectId>`。只认这个形状，别的条目保留不删。 */
export const TRASH_ENTRY_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-([a-z0-9][a-z0-9-]{0,63})$/u;

/**
 * 递归统计目录的文件数与字节数（读不了的文件跳过，不猜）。
 * @param {string} dir
 * @returns {{ bytes: number, files: number }}
 */
export function dirStats(dir) {
  let bytes = 0;
  let files = 0;
  /** @type {import("node:fs").Dirent[]} */
  let children = [];
  try {
    const info = lstatSync(dir);
    if (info.isSymbolicLink()) {
      throw new CasefileStorageError(
        "casefile-storage-symlink",
        `refusing symlinked private storage directory: ${dir}`,
      );
    }
    if (!info.isDirectory()) {
      throw new CasefileStorageError(
        "casefile-storage-not-directory",
        `private storage directory is not a directory: ${dir}`,
      );
    }
    children = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error instanceof CasefileStorageError) throw error;
    return { bytes, files };
  }
  for (const entry of children) {
    const path = join(dir, entry.name);
    try {
      if (entry.isSymbolicLink()) {
        throw new CasefileStorageError(
          "casefile-storage-symlink",
          `refusing symlinked private storage entry: ${path}`,
        );
      }
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) {
        throw new CasefileStorageError(
          "casefile-storage-symlink",
          `refusing symlinked private storage entry: ${path}`,
        );
      }
      if (stat.isDirectory()) {
        const nested = dirStats(path);
        bytes += nested.bytes;
        files += nested.files;
      } else if (stat.isFile()) {
        bytes += stat.size;
        files += 1;
      } else {
        throw new CasefileStorageError(
          "casefile-storage-not-file",
          `private storage entry is not a regular file or directory: ${path}`,
        );
      }
    } catch (error) {
      if (error instanceof CasefileStorageError) throw error;
      /* 读不了的条目跳过：影响面统计宁可偏小，也不要整块失败 */
    }
  }
  return { bytes, files };
}

/**
 * 建一个回收站门面。
 * @param {{
 *   dataRoot: string,
 *   logger: any,
 *   projectDir: (projectId: string) => string,
 *   getProject: (projectId: string) => Record<string, any> | null,
 *   readJson: (file: string) => Promise<Record<string, any> | null> | Record<string, any> | null,
 * }} deps
 * @returns {{
 *   projectImpact: (projectId: string) => { bytes: number, files: number },
 *   expectedTrashPath: (projectId: string) => string,
 *   dropProject: (projectId: string) => { trashedTo: string, project: Record<string, any> },
 *   scanTrash: () => { entries: Record<string, any>[], unknown: string[] },
 *   restoreTrash: (name: string) => { project: Record<string, any>, restoredTo: string },
 *   purgeTrash: (names?: string[] | null) => { purged: number, bytes: number, names: string[], skipped: number },
 *   trashRoot: () => string,
 * }}
 */
export function createProjectTrash(deps) {
  /** 回收站根目录。 @returns {string} */
  function trashRoot() {
    return join(deps.dataRoot, "trash");
  }

  /**
   * 项目目录当前占用的文件数与字节数（drop 的影响面口径）。
   * @param {string} projectId
   * @returns {{ bytes: number, files: number }}
   */
  function projectImpact(projectId) {
    const projectDir = deps.projectDir(projectId);
    if (!assertPrivateDirSync(deps.dataRoot, projectDir)) return { bytes: 0, files: 0 };
    return dirStats(projectDir);
  }

  /**
   * drop 的**预览**回收站路径（按当前时间生成的目录名）。
   * 只用于 dry-run 展示：实际 drop 会重新取时间戳，所以预览路径不是最终落点（F5）。
   * @param {string} projectId
   * @returns {string}
   */
  function expectedTrashPath(projectId) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    return join(trashRoot(), `${stamp}-${projectId}`);
  }

  /**
   * 丢弃：把整个项目目录移进 `<dataRoot>/trash/`，可恢复。
   * 破坏性操作，必须显式 confirm（由 actions 层校验）；本方法只做搬迁。
   * @param {string} projectId
   * @returns {{ trashedTo: string, project: Record<string, any> }}
   */
  function dropProject(projectId) {
    const project = deps.getProject(projectId);
    if (!project) throw new CaseStoreError("project-not-found", `项目不存在：${projectId}`);
    ensurePrivateDirSync(deps.dataRoot, trashRoot());
    const target = expectedTrashPath(projectId);
    movePrivateEntrySync(deps.dataRoot, deps.projectDir(projectId), target);
    return { trashedTo: target, project };
  }

  /**
   * 列回收站里**认识**的条目；来历不明的条目单独计数（不删、不猜）。
   * @returns {{ entries: Record<string, any>[], unknown: string[] }}
   */
  function scanTrash() {
    /** @type {Record<string, any>[]} */
    const entries = [];
    /** @type {string[]} */
    const unknown = [];
    if (!assertPrivateDirSync(deps.dataRoot, trashRoot())) return { entries, unknown };
    let children;
    try {
      children = readdirPrivateSync(deps.dataRoot, trashRoot());
    } catch (error) {
      if (error instanceof CasefileStorageError) throw error;
      deps.logger.warn(`casefile: 回收站不可读：${String(error)}`);
      return { entries, unknown };
    }
    for (const entry of children) {
      if (!entry.isDirectory()) {
        unknown.push(entry.name);
        continue;
      }
      const match = TRASH_ENTRY_RE.exec(entry.name);
      if (!match) {
        unknown.push(entry.name);
        deps.logger.warn(`casefile: 回收站里有不认识的条目，已保留：${entry.name}`);
        continue;
      }
      const path = join(trashRoot(), entry.name);
      assertPrivateDirSync(deps.dataRoot, path);
      const stats = dirStats(path);
      // project.json 可能读不了（坏 JSON / 版本高于本插件）：条目仍然要列出来
      // （它还在 trash 里、还能手工处理），元数据按「未知」降级，而不是让整张表报错（N2）。
      /** @type {Record<string, any> | null} */
      let project = null;
      let metadataUnreadable = false;
      const manifestFile = join(path, "project.json");
      if (assertPrivateReadableSync(deps.dataRoot, manifestFile)) {
        try {
          project = deps.readJson(manifestFile);
        } catch (error) {
          metadataUnreadable = true;
          deps.logger.warn(
            `casefile: 回收站条目 ${entry.name} 的 project.json 读不了（${String(/** @type {any} */ (error)?.code ?? error)}），元数据按未知处理`,
          );
        }
      }
      entries.push({
        name: entry.name,
        projectId: match[8],
        path,
        trashedAt: `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${match[7]}Z`,
        bytes: stats.bytes,
        files: stats.files,
        title: typeof project?.title === "string" ? project.title : null,
        state: typeof project?.state === "string" ? project.state : null,
        metadataUnreadable,
      });
    }
    entries.sort((a, b) => String(b.trashedAt).localeCompare(String(a.trashedAt)));
    return { entries, unknown };
  }

  /**
   * 从回收站恢复一个条目。
   * @param {string} name 回收站条目名（不接受路径，防穿越）
   * @returns {{ project: Record<string, any>, restoredTo: string }}
   */
  function restoreTrash(name) {
    const entry = String(name ?? "");
    const match = TRASH_ENTRY_RE.exec(entry);
    if (!match) {
      throw new CaseStoreError("invalid-input", `不是认识的回收站条目名：${entry || "(空)"}`);
    }
    const path = join(trashRoot(), entry);
    if (!assertPrivateDirSync(deps.dataRoot, path)) {
      throw new CaseStoreError("not-found", `回收站里没有这个条目：${entry}`);
    }
    const projectId = match[8];
    const projectDir = deps.projectDir(projectId);
    if (assertPrivateReadableSync(deps.dataRoot, join(projectDir, "project.json"))) {
      throw new CaseStoreError(
        "project-exists",
        `项目 ${projectId} 现在已存在；先处理同名项目再恢复（不会覆盖现有数据）`,
      );
    }
    // 搬家前先校验条目里的 project.json（F3）：坏条目不能被「恢复」成 projects/ 下的孤儿。
    // 失败时什么都不搬，条目继续留在回收站（数据可救）。
    /** @type {Record<string, any> | null} */
    let manifest = null;
    const manifestFile = join(path, "project.json");
    if (assertPrivateReadableSync(deps.dataRoot, manifestFile)) {
      try {
        manifest = deps.readJson(manifestFile);
      } catch (error) {
        throw new CaseStoreError(
          "not-found",
          `回收站条目不可恢复（${String(/** @type {any} */ (error)?.code ?? error)}），条目仍保留在回收站：${entry}`,
        );
      }
    }
    if (!manifest) {
      throw new CaseStoreError(
        "not-found",
        `回收站条目缺少可读的 project.json，条目仍保留在回收站：${entry}`,
      );
    }
    const manifestId = String(manifest.id ?? "");
    if (manifestId !== projectId || !ID_RE.test(manifestId)) {
      throw new CaseStoreError(
        "invalid-input",
        `回收站条目的 project.json 与条目名不一致（${manifestId || "空"} ≠ ${projectId}），未移动：${entry}`,
      );
    }
    ensurePrivateDirSync(deps.dataRoot, join(deps.dataRoot, "projects"));
    movePrivateEntrySync(deps.dataRoot, path, projectDir);
    /** @type {Record<string, any> | null} */
    let project = null;
    try {
      project = deps.getProject(projectId);
    } catch {
      project = null;
    }
    if (!project) {
      // 搬家后仍读不到（例如并发把文件写坏）：回滚，别让项目在 projects/ 里变成幽灵。
      try {
        movePrivateEntrySync(deps.dataRoot, projectDir, path);
      } catch {
        deps.logger.warn(`casefile: 恢复回滚失败，项目留在 projects/${projectId}`);
      }
      throw new CaseStoreError("project-not-found", `恢复后读不到项目，已回滚到回收站：${entry}`);
    }
    return { project, restoredTo: projectDir };
  }

  /**
   * 清空回收站里认识的条目（显式硬删；来历不明的条目保留）。
   * @param {string[] | null | undefined} names 只清这些条目；省略/null = 全部认识的条目
   * @returns {{ purged: number, bytes: number, names: string[], skipped: number }}
   */
  function purgeTrash(names) {
    assertPrivateDirSync(deps.dataRoot, trashRoot());
    const { entries, unknown } = scanTrash();
    /** @type {Record<string, any>[]} */
    let selected = entries;
    if (names != null) {
      const wanted = new Set(names.map(String));
      selected = entries.filter((entry) => wanted.has(entry.name));
      const found = new Set(selected.map((entry) => entry.name));
      const missing = [...wanted].filter((name) => !found.has(name));
      if (missing.length > 0) {
        throw new CaseStoreError("not-found", `回收站里没有这些条目：${missing.join("、")}`);
      }
    }
    let bytes = 0;
    /** @type {string[]} */
    const purgedNames = [];
    const trash = trashRoot();
    for (const entry of selected) {
      if (dirname(entry.path) !== trash) {
        throw new CasefileStorageError(
          "casefile-storage-outside-root",
          `trash entry escapes trash root: ${entry.path}`,
        );
      }
      assertPrivateDirSync(deps.dataRoot, entry.path);
      bytes += Number(entry.bytes) || 0;
      rmSync(entry.path, { recursive: true, force: false });
      purgedNames.push(entry.name);
    }
    return {
      purged: purgedNames.length,
      bytes,
      names: purgedNames,
      skipped: unknown.length,
    };
  }

  return {
    projectImpact,
    expectedTrashPath,
    dropProject,
    scanTrash,
    restoreTrash,
    purgeTrash,
    trashRoot,
  };
}
