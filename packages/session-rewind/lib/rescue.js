// @ts-check
// **救援点**层：回溯前先给受影响文件留一份「反悔药」，以及从救援点恢复回去。
//
// 为什么从 files.js 抽出来：救援点的生命周期（创建 → 列出 → 恢复 → 丢弃）自成一组，
// 只依赖存储层布局与「计划」层（要按计划复制哪些文件）。它与捕获/回收站/GC 无关。
//
// 安全约定：写入前**先**建救援点（rescue-of-rescue），任一复制失败就清掉半成品目录并报错。

import path from "node:path";

import {
  errorCode,
  FILE_ERROR_CODES,
  FileStoreError,
  isSeq,
  messageOf,
  safeSegment,
  writePrivateFileAtomic,
} from "./store-io.js";
import { isInside, safeRelativePath } from "./workspace-path.js";

/** 救援点 manifest / 计划 / 记录的形状。 */
/** @typedef {import("./files.js").RescueManifest} RescueManifest */
/** @typedef {import("./files.js").RestorePlan} RestorePlan */

/**
 * @param {{
 *   fs: any,
 *   home: string,
 *   now: () => number,
 *   randomHex: (bytes?: number) => string,
 *   options: Record<string, any>,
 *   io: ReturnType<typeof import("./store-io.js").createStoreIo>,
 *   planRestoreShell: () => RestorePlan,
 *   assertWriteTarget: (cwd: string, relPath: unknown) => Promise<any>,
 * }} input
 */
export function createRescue(input) {
  const { fs, home, now, randomHex, options, io, planRestoreShell, assertWriteTarget } = input;
  const {
    ensureReady,
    hashOf,
    joinRelative,
    listSubdirs,
    readJson,
    removeTree,
    rescueDirOf,
    sessionCwdOf,
    writeFileAtomic,
    writeJsonAtomic,
  } = io;

  /** @param {unknown} value @param {number} [fallback] @returns {number} */
  function seqOf(value, fallback = 0) {
    return isSeq(value) ? value : fallback;
  }

  /** @param {unknown} value @returns {value is Record<string, any>} */
  function isRecord(value) {
    return typeof value === "object" && value !== null;
  }

  /**
   * @returns {string}
   */
  function newId() {
    return `${String(now()).padStart(13, "0")}-${randomHex(4)}`;
  }

  /**
   * 救援点里的文件路径。
   * @param {string} rescueDir
   * @param {string} relPath
   * @returns {string}
   */
  function rescueFileOf(rescueDir, relPath) {
    return joinRelative(path.join(rescueDir, "files"), relPath);
  }

  /**
   * @param {string} sessionId
   * @param {string} rescueId
   * @returns {Promise<{rescueId: string, dir: string, manifest: RescueManifest} | null>}
   */
  async function loadRescue(sessionId, rescueId) {
    const dir = rescueDirOf(sessionId, rescueId);
    const manifest = await readJson(path.join(dir, "manifest.json"));
    if (!isRecord(manifest)) return null;
    return { rescueId, dir, manifest: /** @type {RescueManifest} */ (manifest) };
  }

  /**
   * 创建救援点：把计划影响到的、当前存在的文件各复制一份（设计 §2.4 步骤 2）。
   *
   * 任一复制失败 -> 抛 `files-rescue-failed`，并清掉这次写出来的半成品目录。
   * @param {{sessionId: string, cwd?: string, plan: RestorePlan, auditId?: string | null}} request
   * @returns {Promise<{rescueId: string, manifest: RescueManifest, dir: string}>}
   */
  async function createRescue(request) {
    const sessionId = typeof request?.sessionId === "string" ? request.sessionId : "";
    const plan = request?.plan;
    const cwd = request?.cwd ?? plan?.cwd ?? (await sessionCwdOf(sessionId));
    if (sessionId.length === 0 || cwd === null || cwd === undefined) {
      throw new FileStoreError(
        FILE_ERROR_CODES.rescueFailed,
        "cannot create a rescue without session cwd",
      );
    }
    const rescueId = newId();
    const dir = rescueDirOf(sessionId, rescueId);
    const actions = Array.isArray(plan?.actions) ? plan.actions : [];
    /** @type {RescueManifest["paths"]} */
    const manifestPaths = [];
    try {
      await ensureReady();
      for (const action of actions) {
        const safe = safeRelativePath(cwd, action.path);
        if (!safe.ok) throw new Error(`refusing to rescue ${action.path}: ${safe.reason}`);
        const absPath = safe.absPath;
        let info;
        try {
          info = await fs.lstat(absPath);
        } catch (error) {
          if (errorCode(error) !== "ENOENT") throw error;
          info = null;
        }
        if (info === null) {
          manifestPaths.push({
            path: safe.relPath,
            existed: false,
            sha256: null,
            mode: null,
            bytes: 0,
          });
          continue;
        }
        if (!info.isFile()) throw new Error(`cannot rescue ${safe.relPath}: not a regular file`);
        // AUD-REW-12：计划之后文件可能被外部写大；救援点要能原样回滚，超过上限就整体失败
        // （失败在安全侧，一个字节都不写），而不是把超大内容整块读进内存。
        if (info.size > options.maxFileBytes) {
          throw new Error(
            `cannot rescue ${safe.relPath}: larger than the ${options.maxFileBytes}-byte rescue limit`,
          );
        }
        const buffer = await fs.readFile(absPath);
        const mode = info.mode & 0o777;
        await writePrivateFileAtomic(fs, home, rescueFileOf(dir, safe.relPath), buffer, mode);
        manifestPaths.push({
          path: safe.relPath,
          existed: true,
          sha256: hashOf(buffer),
          mode,
          bytes: buffer.length,
        });
      }
      /** @type {RescueManifest} */
      const manifest = {
        version: 1,
        id: rescueId,
        sessionId,
        targetSeq: isSeq(plan?.targetSeq) ? plan.targetSeq : null,
        auditId: typeof request?.auditId === "string" ? request.auditId : null,
        createdAt: now(),
        completed: true,
        paths: manifestPaths,
      };
      await writeJsonAtomic(path.join(dir, "manifest.json"), manifest);
      return { rescueId, manifest, dir };
    } catch (error) {
      try {
        await removeTree(dir);
      } catch {
        // 半成品清理失败保留现场即可
      }
      throw new FileStoreError(
        FILE_ERROR_CODES.rescueFailed,
        `cannot create rescue point: ${messageOf(error)}`,
      );
    }
  }

  /**
   * 丢弃一个救援点（例如 marker 追加失败后回滚用；设计 §2.4 步骤 3）。
   * @param {{sessionId: string, rescueId: string}} request
   * @returns {Promise<boolean>}
   */
  async function discardRescue(request) {
    const loaded = await loadRescue(request?.sessionId ?? "", request?.rescueId ?? "");
    if (loaded === null) return false;
    await removeTree(loaded.dir);
    return true;
  }

  /**
   * 列出会话的救援点（最新在前）。`request` 既可以是 `{sessionId}`，也可以是裸 sessionId。
   * @param {{sessionId: string} | string} request
   * @returns {Promise<Array<{id: string, time: number, targetSeq: number | null, auditId: string | null, completed: boolean, paths: Array<{path: string, existed: boolean, bytes: number}>}>>}
   */
  async function listRescues(request) {
    const sessionId = typeof request === "string" ? request : (request?.sessionId ?? "");
    const sessionDir = path.join(home, "rescues", safeSegment(sessionId));
    const ids = await listSubdirs(sessionDir);
    /** @type {Array<{id: string, time: number, targetSeq: number | null, auditId: string | null, completed: boolean, paths: Array<{path: string, existed: boolean, bytes: number}>}>} */
    const rescues = [];
    for (const id of ids) {
      const manifest = await readJson(path.join(sessionDir, id, "manifest.json"));
      if (!isRecord(manifest)) continue;
      const paths = Array.isArray(manifest.paths) ? manifest.paths : [];
      rescues.push({
        id,
        time: seqOf(manifest.createdAt),
        targetSeq: isSeq(manifest.targetSeq) ? manifest.targetSeq : null,
        auditId: typeof manifest.auditId === "string" ? manifest.auditId : null,
        completed: manifest.completed === true,
        paths: paths
          .filter((entry) => isRecord(entry) && typeof entry.path === "string")
          .map((entry) => ({
            path: entry.path,
            existed: entry.existed === true,
            bytes: seqOf(entry.bytes),
          })),
      });
    }
    rescues.sort((left, right) => (left.id < right.id ? 1 : left.id > right.id ? -1 : 0));
    return rescues;
  }

  /**
   * 从救援点写回文件。
   *
   * 安全：先对当前受影响文件再存一份「rescue-of-rescue」，再写回；被恢复文件当前不存在就创建，
   * 多余文件不动（设计 §3 restoreRescue）。
   * @param {{sessionId: string, cwd?: string, rescueId: string}} request
   * @returns {Promise<{rescueId: string, safetyRescueId: string, restored: string[], failed: Array<{path: string, reason: string}>}>}
   */
  async function restoreRescue(request) {
    const sessionId = request?.sessionId ?? "";
    const rescueId = request?.rescueId ?? "";
    const loaded = await loadRescue(sessionId, rescueId);
    if (loaded === null) {
      throw new FileStoreError(
        FILE_ERROR_CODES.rescueNotFound,
        `rescue "${rescueId}" was not found`,
      );
    }
    const cwd = request?.cwd ?? (await sessionCwdOf(sessionId));
    if (cwd === null || cwd === undefined) {
      throw new FileStoreError(
        FILE_ERROR_CODES.unavailable,
        "session working directory is unknown",
      );
    }
    const savedPaths = Array.isArray(loaded.manifest.paths) ? loaded.manifest.paths : [];
    const safetyPlan = {
      ...planRestoreShell(),
      cwd,
      actions: savedPaths.map((entry) => ({
        path: entry.path,
        action: /** @type {"restore"} */ ("restore"),
        beforeHash: null,
        afterHash: null,
        currentHash: null,
        bytes: seqOf(entry.bytes),
        mode: entry.mode ?? null,
        anchorSeq: 0,
      })),
    };
    const safety = await createRescue({ sessionId, cwd, plan: safetyPlan });
    /** @type {string[]} */
    const restored = [];
    /** @type {Array<{path: string, reason: string}>} */
    const failed = [];
    for (const saved of savedPaths) {
      if (saved.existed !== true) continue;
      try {
        // 与捕获侧同一套 canonical 校验：救援点是任意时刻恢复的，写入窗口可能很长。
        const target = await assertWriteTarget(cwd, saved.path);
        if (!target.ok) throw new Error(target.reason);
        const savedPath = rescueFileOf(loaded.dir, target.relPath);
        // AUD-REW-12：恢复侧同样先 stat 预检，拒绝把超大/非文件内容整块读进内存。
        const savedInfo = await fs.lstat(savedPath);
        if (!savedInfo.isFile()) throw new Error("rescue content is not a regular file");
        if (savedInfo.size > options.maxFileBytes) {
          throw new Error(`rescue content is larger than the ${options.maxFileBytes}-byte limit`);
        }
        const buffer = await fs.readFile(savedPath);
        if (typeof saved.sha256 === "string" && hashOf(buffer) !== saved.sha256) {
          throw new Error("rescue content hash mismatch");
        }
        await writeFileAtomic(target.absPath, buffer, saved.mode ?? undefined);
        restored.push(target.relPath);
      } catch (error) {
        failed.push({ path: String(saved.path), reason: messageOf(error) });
      }
    }
    return { rescueId, safetyRescueId: safety.rescueId, restored, failed };
  }

  /**
   * 自底向上收回「因为文件被移走而变空」的父目录（AUD-REW-15）。
   *
   * 只 `rmdir` 空目录，遇到非空/没有权限/到 cwd 就停；不会碰 cwd 本身，也不会递归删内容。
   * @param {string} cwd
   * @param {string} relPath 刚被移走的文件（相对 cwd 的 POSIX 路径）
   * @returns {Promise<string[]>} 收回的目录（相对 cwd，自底向上）
   */
  async function removeEmptyParents(cwd, relPath) {
    const root = path.resolve(cwd);
    /** @type {string[]} */
    const removed = [];
    let dir = path.dirname(joinRelative(root, relPath));
    for (let depth = 0; depth < 64; depth++) {
      if (dir === root || !isInside(root, dir)) break;
      try {
        await fs.rmdir(dir);
      } catch {
        break;
      }
      removed.push(path.relative(root, dir).split(path.sep).join("/"));
      dir = path.dirname(dir);
    }
    return removed;
  }

  return {
    newId,
    rescueFileOf,
    loadRescue,
    createRescue,
    discardRescue,
    listRescues,
    restoreRescue,
    removeEmptyParents,
  };
}
