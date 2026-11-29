// @ts-check
// **回收站**：回溯时被移走的文件暂存在这里，可以逐个恢复，也可以彻底清理。
//
// 为什么从 files.js 抽出来：回收站是「可逆删除」的落地形态，语义上只依赖存储布局、
// 救援点（恢复前先给当前内容再留一份反悔药）与写入前路径校验；与捕获/计划/GC 无关。

import path from "node:path";

import {
  errorCode,
  FILE_ERROR_CODES,
  FileStoreError,
  isSeq,
  messageOf,
  safeSegment,
} from "./store-io.js";

/**
 * @param {{
 *   fs: any,
 *   home: string,
 *   options: Record<string, any>,
 *   io: ReturnType<typeof import("./store-io.js").createStoreIo>,
 *   assertWriteTarget: (cwd: string, relPath: unknown) => Promise<any>,
 *   createRescue: (request: any) => Promise<any>,
 *   planRestoreShell: () => any,
 * }} input
 */
export function createTrash(input) {
  const { fs, home, options, io, assertWriteTarget, createRescue, planRestoreShell } = input;
  const {
    dirStats,
    joinRelative,
    listSubdirs,
    moveFile,
    readJson,
    removeTree,
    sessionCwdOf,
    trashDirOf,
    writeJsonAtomic,
  } = io;

  /** @param {unknown} value @returns {value is Record<string, any>} */
  function isRecord(value) {
    return typeof value === "object" && value !== null;
  }

  /** @param {unknown} value @param {number} [fallback] @returns {number} */
  function seqOf(value, fallback = 0) {
    return isSeq(value) ? value : fallback;
  }

  /**
   * @param {string} sessionId
   * @returns {Promise<Array<{id: string, dir: string, createdAt: number}>>} 旧 -> 新
   */
  async function trashEntriesOf(sessionId) {
    const sessionDir = path.join(home, "trash", safeSegment(sessionId));
    const ids = await listSubdirs(sessionDir);
    /** @type {Array<{id: string, dir: string, createdAt: number}>} */
    const ops = [];
    for (const id of ids) {
      const dir = path.join(sessionDir, id);
      const manifest = await readJson(path.join(dir, "manifest.json"));
      ops.push({ id, dir, createdAt: isRecord(manifest) ? seqOf(manifest.createdAt) : 0 });
    }
    ops.sort((left, right) => left.id.localeCompare(right.id));
    return ops;
  }

  /**
   * 列出会话的回收站操作（最新在前）。`request` 既可以是 `{sessionId}`，也可以是裸 sessionId。
   * @param {{sessionId: string} | string} request
   * @returns {Promise<Array<{id: string, time: number, targetSeq: number | null, rescueId: string | null, totalBytes: number, paths: Array<{path: string, bytes: number}>}>>}
   */
  async function listTrash(request) {
    const sessionId = typeof request === "string" ? request : (request?.sessionId ?? "");
    const sessionDir = path.join(home, "trash", safeSegment(sessionId));
    const ids = await listSubdirs(sessionDir);
    /** @type {Array<{id: string, time: number, targetSeq: number | null, rescueId: string | null, totalBytes: number, paths: Array<{path: string, bytes: number}>}>} */
    const ops = [];
    for (const id of ids) {
      const manifest = await readJson(path.join(sessionDir, id, "manifest.json"));
      if (!isRecord(manifest)) {
        // ADR 0002 的不变量：**未知/坏掉的条目要保留并告警**，不能静默跳过——
        // 静默跳过的后果是「面板里少了一条、用户以为已经清干净了」，而目录还占着磁盘。
        // 三家回收站的口径：session-delete 结构化返回 `unknown[]`、artifacts 走 logger，
        // 这里跟随 artifacts（本层没有 logger，用 console.warn 与它保持一致）。
        console.warn(
          `[session-rewind] skipping unknown trash entry (missing/broken manifest.json): ${path.join(sessionDir, id)}`,
        );
        continue;
      }
      const paths = Array.isArray(manifest.paths) ? manifest.paths : [];
      const listed = paths
        .filter((entry) => isRecord(entry) && typeof entry.path === "string")
        .map((entry) => ({ path: entry.path, bytes: seqOf(entry.bytes) }));
      ops.push({
        id,
        time: seqOf(manifest.createdAt),
        targetSeq: isSeq(manifest.targetSeq) ? manifest.targetSeq : null,
        rescueId: typeof manifest.rescueId === "string" ? manifest.rescueId : null,
        totalBytes: listed.reduce((sum, item) => sum + item.bytes, 0),
        paths: listed,
      });
    }
    ops.sort((left, right) => (left.id < right.id ? 1 : left.id > right.id ? -1 : 0));
    return ops;
  }

  /**
   * 从回收站恢复一次操作的产物（目标已存在则拒绝覆盖）。
   *
   * ADR 0002 / AUD-REW-08：恢复前先对「当前受影响的文件」再建一份安全网（rescue-of-rescue），
   * 建不出来就一个文件都不动（fail-closed）。**注意它只保存「当时存在」的文件内容**：恢复期间
   * 由本插件新建的文件（原 manifest `existed:false`）不在安全网里，再恢复这份安全网也不会删除它们
   * （真正反向删除需要另做 reverse-trash；本注释不再声称「恢复回收站本身可逆」）。
   * @param {{sessionId: string, cwd?: string, auditId: string}} request
   * @returns {Promise<{restored: string[], failed: Array<{path: string, reason: string}>, safetyRescueId: string | null}>}
   */
  async function restoreTrash(request) {
    const sessionId = request?.sessionId ?? "";
    const auditId = request?.auditId ?? "";
    const cwd = request?.cwd ?? (await sessionCwdOf(sessionId));
    if (cwd === null || cwd === undefined) {
      throw new FileStoreError(
        FILE_ERROR_CODES.unavailable,
        "session working directory is unknown",
      );
    }
    const dir = trashDirOf(sessionId, auditId);
    const manifest = await readJson(path.join(dir, "manifest.json"));
    if (!isRecord(manifest)) {
      throw new FileStoreError(
        FILE_ERROR_CODES.trashNotFound,
        `trash operation "${auditId}" was not found`,
      );
    }
    const paths = Array.isArray(manifest.paths) ? manifest.paths : [];
    if (paths.length === 0) {
      await removeTree(dir);
      return { restored: [], failed: [], safetyRescueId: null };
    }
    // rescue-of-rescue：与 restoreRescue 同一套 fail-closed 安全网（先存当前内容，再写回）；
    // 它不覆盖「当前不存在、恢复时才出现」的文件（撤销这类创建需要 reverse-trash，见 N1）。
    const safetyPlan = {
      ...planRestoreShell(),
      cwd,
      actions: paths.map((entry) => ({
        path: isRecord(entry) && typeof entry.path === "string" ? entry.path : "",
        action: /** @type {"restore"} */ ("restore"),
        beforeHash: null,
        afterHash: null,
        currentHash: null,
        bytes: isRecord(entry) ? seqOf(entry.bytes) : 0,
        mode: isRecord(entry) && typeof entry.mode === "number" ? entry.mode : null,
        anchorSeq: 0,
      })),
    };
    const safety = await createRescue({ sessionId, cwd, plan: safetyPlan });
    /** @type {string[]} */
    const restored = [];
    /** @type {Array<{path: string, reason: string}>} */
    const failed = [];
    /** @type {Array<{path: string, bytes: number, sha256: string, mode: number | null}>} */
    const remaining = [];
    for (const entry of paths) {
      const relPath = isRecord(entry) && typeof entry.path === "string" ? entry.path : "";
      const target = await assertWriteTarget(cwd, relPath);
      if (!target.ok) {
        failed.push({ path: relPath, reason: target.reason });
        remaining.push({
          path: relPath,
          bytes: seqOf(entry.bytes),
          sha256: typeof entry.sha256 === "string" ? entry.sha256 : "",
          mode: typeof entry.mode === "number" ? entry.mode : null,
        });
        continue;
      }
      const source = joinRelative(path.join(dir, "files"), target.relPath);
      try {
        let exists = true;
        try {
          await fs.lstat(target.absPath);
        } catch (error) {
          if (errorCode(error) !== "ENOENT") throw error;
          exists = false;
        }
        if (exists) throw new Error("destination already exists");
        // 恢复前回收站内容也要做一次大小预检，避免把超大文件读进内存/写出半成品。
        const sourceInfo = await fs.lstat(source);
        if (!sourceInfo.isFile()) throw new Error("trash content is not a regular file");
        if (sourceInfo.size > options.maxFileBytes) {
          throw new Error(`trash content is larger than the ${options.maxFileBytes}-byte limit`);
        }
        await moveFile(source, target.absPath, entry.mode ?? undefined);
        restored.push(target.relPath);
      } catch (error) {
        failed.push({ path: relPath, reason: messageOf(error) });
        remaining.push({
          path: relPath,
          bytes: seqOf(entry.bytes),
          sha256: typeof entry.sha256 === "string" ? entry.sha256 : "",
          mode: typeof entry.mode === "number" ? entry.mode : null,
        });
      }
    }
    if (remaining.length === 0) await removeTree(dir);
    else await writeJsonAtomic(path.join(dir, "manifest.json"), { ...manifest, paths: remaining });
    return { restored, failed, safetyRescueId: safety.rescueId };
  }

  /**
   * 清空一次回收站操作（永久删除，ADR 0002：先给影响面，再由调用方确认）。
   *
   * `dryRun: true` 只返回影响面（文件数/字节/路径），不删任何东西；正式清空后目录即消失。
   * @param {{sessionId: string, auditId: string, dryRun?: boolean}} request
   * @returns {Promise<{dryRun: boolean, auditId: string, files: number, bytes: number, paths: string[]}>}
   */
  async function clearTrash(request) {
    const sessionId = request?.sessionId ?? "";
    const auditId = request?.auditId ?? "";
    if (sessionId === "" || auditId === "") {
      throw new FileStoreError(FILE_ERROR_CODES.failed, "a session id and a trash id are required");
    }
    const dir = trashDirOf(sessionId, auditId);
    const manifest = await readJson(path.join(dir, "manifest.json"));
    if (!isRecord(manifest)) {
      throw new FileStoreError(
        FILE_ERROR_CODES.trashNotFound,
        `trash operation "${auditId}" was not found`,
      );
    }
    const paths = Array.isArray(manifest.paths) ? manifest.paths : [];
    /** @type {string[]} */
    const listed = [];
    let files = 0;
    let bytes = 0;
    for (const entry of paths) {
      if (!isRecord(entry) || typeof entry.path !== "string") continue;
      listed.push(entry.path);
      files += 1;
      bytes += seqOf(entry.bytes);
    }
    if (request?.dryRun === true) return { dryRun: true, auditId, files, bytes, paths: listed };
    // 实际占用按目录统计（含 manifest / 文件系统块之外的元数据），影响面里两个数都给。
    const stats = await dirStats(dir);
    await removeTree(dir);
    return { dryRun: false, auditId, files, bytes: stats.bytes, paths: listed };
  }

  return { listTrash, restoreTrash, clearTrash, trashEntriesOf };
}
