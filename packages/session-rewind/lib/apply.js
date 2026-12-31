// @ts-check
// **应用**层：按计划把文件写回 / 移入回收站，失败就回滚，并把收尾写进审计。
//
// 为什么从 files.js 抽出来：这是唯一会**改用户文件**的一层，也是唯一需要「反悔」逻辑的一层
// （写了一半失败要回滚到开始前的状态）。它依赖计划层（要执行什么）、救援点层（反悔药）、
// 捕获层的写入前校验（路径是否仍安全），但自己不决定计划、不建救援点。
//
// 顺序不可换：建救援点 → 逐个应用 → 失败回滚 → 收尾审计。任一步失败都保留现场供人工核对。

import path from "node:path";

import { CONFLICT_REASONS } from "./reasons.js";
import { FILE_ERROR_CODES, FileStoreError, isSeq as isSeqValue, messageOf } from "./store-io.js";

/** 应用结果（设计 §2.4 的 receipt）。 */
/** @typedef {import("./files.js").ApplyRestoreResult} ApplyRestoreResult */
/** @typedef {import("./files.js").RestorePlan} RestorePlan */
/** @typedef {import("./files.js").RestoreAction} RestoreAction */
/**
 * @typedef {object} ApplyRestoreRequest
 * @property {string} sessionId
 * @property {string} [cwd]
 * @property {RestorePlan} plan planRestore 的结果
 * @property {string} [auditId] 审计 id（缺省自动生成；回收站目录也用它）
 * @property {string} [rescueId] 复用已创建的救援点（缺省自动创建）
 * @property {() => any} [beforeApply] 救援点创建之后、写文件之前调用（service 在这里追加会话 marker）
 * @property {boolean | Record<string, any>} [audit] 是否由本模块追加 audit.jsonl 记录：
 *   `true` 写默认记录，对象则与默认字段合并，`false`/缺省不写（service 自己写审计，避免重复行）
 */
/** @typedef {import("./files.js").RescueManifest} RescueManifest */
/** @typedef {import("./store-io.js").FileEntry} FileEntry */

/**
 * @param {{
 *   fs: any,
 *   now: () => number,
 *   logger?: { warn?: (message: string) => void },
 *   io: ReturnType<typeof import("./store-io.js").createStoreIo>,
 *   planner: { currentStateOf: (cwd: string, relPath: string) => Promise<any>, planRestoreShell: () => RestorePlan },
 *   rescue: {
 *     newId: () => string,
 *     rescueFileOf: (rescueDir: string, relPath: string) => string,
 *     loadRescue: (sessionId: string, rescueId: string) => Promise<any>,
 *     createRescue: (request: any) => Promise<any>,
 *     removeEmptyParents: (cwd: string, relPath: string) => Promise<string[]>,
 *   },
 *   capture: { assertWriteTarget: (cwd: string, relPath: unknown) => Promise<any> },
 *   appendAudit: (record: any) => Promise<any>,
 * }} input
 */
export function createApply(input) {
  const { fs, now, logger, io, planner, rescue, capture, appendAudit } = input;
  const {
    hashOf,
    readBlob,
    sessionCwdOf,
    joinRelative,
    moveFile,
    removeTree,
    trashDirOf,
    writeFileAtomic,
    writeJsonAtomic,
  } = io;
  const { currentStateOf, planRestoreShell } = planner;
  const { newId, rescueFileOf, loadRescue, createRescue, removeEmptyParents } = rescue;
  const { assertWriteTarget } = capture;

  /** 非负安全整数（seq 的合法范围）。 @param {unknown} value @returns {value is number} */
  const isSeq = isSeqValue;

  /** @param {unknown} value @returns {value is Record<string, any>} */
  function isRecord(value) {
    return typeof value === "object" && value !== null;
  }

  /**
   * 执行文件恢复：救援点 -> （调用方追加 marker）-> 逐文件应用 -> 校验 -> 失败回滚。
   * @param {ApplyRestoreRequest} request
   * @returns {Promise<ApplyRestoreResult>}
   */
  async function applyRestore(request) {
    const sessionId = request?.sessionId ?? "";
    const plan = request?.plan ?? planRestoreShell();
    const auditId =
      typeof request?.auditId === "string" && request.auditId.length > 0
        ? request.auditId
        : newId();
    const cwd = request?.cwd ?? plan.cwd ?? (await sessionCwdOf(sessionId));
    /** @type {ApplyRestoreResult} */
    const result = {
      restored: [],
      trashed: [],
      skipped: [...(plan.skipped ?? [])],
      failed: [],
      rescueId: null,
      auditId,
      rolledBack: [],
      rollbackFailed: [],
      removedDirs: [],
    };
    if (Array.isArray(plan.conflicts) && plan.conflicts.length > 0) {
      throw new FileStoreError(
        FILE_ERROR_CODES.conflict,
        `refusing to restore files: ${plan.conflicts.length} conflict(s)`,
        { conflicts: plan.conflicts },
      );
    }
    const actions = Array.isArray(plan.actions) ? plan.actions : [];
    if (actions.length === 0) {
      return result;
    }
    if (cwd === null || cwd === undefined) {
      throw new FileStoreError(
        FILE_ERROR_CODES.unavailable,
        "session working directory is unknown",
      );
    }

    // 1) 救援点必须成功，否则一个字节都不动（设计 §2.4 步骤 2）。
    let rescue;
    const reuseRescue = typeof request?.rescueId === "string" && request.rescueId.length > 0;
    if (reuseRescue) {
      const loaded = await loadRescue(sessionId, String(request.rescueId));
      if (loaded === null) {
        throw new FileStoreError(
          FILE_ERROR_CODES.rescueNotFound,
          `rescue "${request.rescueId}" was not found`,
        );
      }
      rescue = loaded;
    } else {
      rescue = await createRescue({ sessionId, cwd, plan, auditId });
    }
    result.rescueId = rescue.rescueId;
    /** @type {Map<string, number>} */
    const rescueModes = new Map();
    for (const saved of Array.isArray(rescue.manifest.paths) ? rescue.manifest.paths : []) {
      if (typeof saved.path === "string" && typeof saved.mode === "number") {
        rescueModes.set(saved.path, saved.mode);
      }
    }

    // 2) 调用方在这里追加会话 marker；失败则由调用方决定是否丢弃救援点。
    /** @type {Record<string, any>} */
    let extras = {};
    if (typeof request?.beforeApply === "function") {
      try {
        const value = await request.beforeApply();
        if (isRecord(value)) extras = value;
      } catch (error) {
        // AUD-REW-13：marker 追加失败时丢弃救援点（设计 §2.4 步骤 3），否则面板里会留下
        // 一次从未发生过的回溯的「幽灵救援点」，还会占掉每会话的救援点配额。
        if (!reuseRescue) {
          try {
            await removeTree(rescue.dir);
            result.rescueId = null;
          } catch {
            // 丢弃失败保留原异常：安全侧已保证没有写文件
          }
        }
        throw error;
      }
    }

    /** @type {Array<{action: RestoreAction, trashPath?: string}>} */
    const applied = [];
    /** @type {Array<{path: string, bytes: number, sha256: string, mode: number | null}>} */
    const trashRecords = [];

    for (const action of actions) {
      // 写入前与捕获侧同一套路径校验：父目录 realpath 必须在会话 cwd 内、目标不得是符号链接。
      const target = await assertWriteTarget(cwd, action.path);
      if (!target.ok) {
        result.failed.push({ path: String(action.path), reason: target.reason });
        continue;
      }
      const relPath = target.relPath;
      try {
        const current = await currentStateOf(cwd, relPath);
        // 计划与执行之间复核当前状态。`currentExists` 让「计划时不存在、执行时仍不存在」的
        // 重建动作（AUD-REW-02）能通过，而不是一律判 missing。
        const expectedExists =
          typeof action.currentExists === "boolean"
            ? action.currentExists
            : action.currentHash !== null;
        if (
          current.exists !== expectedExists ||
          (current.exists && (current.hash === null || current.hash !== action.currentHash))
        ) {
          result.failed.push({ path: relPath, reason: "modified-during-apply" });
          continue;
        }
        if (action.action === "restore") {
          const buffer = await readBlob(action.beforeHash);
          if (buffer === null) {
            result.failed.push({ path: relPath, reason: "missing-blob" });
            continue;
          }
          const mode = action.mode ?? rescueModes.get(relPath) ?? undefined;
          // writeFileAtomic 会先 mkdir -p 父目录：agent 删除文件（甚至删掉空目录）后也能重建。
          await writeFileAtomic(target.absPath, buffer, mode);
          applied.push({ action });
          const written = await fs.readFile(target.absPath);
          if (hashOf(written) !== action.beforeHash) {
            result.failed.push({ path: relPath, reason: "verify-failed" });
            continue;
          }
          result.restored.push(relPath);
          continue;
        }
        // 新建文件 -> 移入回收站（不硬删）。
        if (!current.exists) {
          result.failed.push({ path: relPath, reason: CONFLICT_REASONS.missing });
          continue;
        }
        const destination = joinRelative(
          path.join(trashDirOf(sessionId, auditId), "files"),
          relPath,
        );
        await moveFile(target.absPath, destination, current.mode ?? undefined, true);
        applied.push({ action, trashPath: destination });
        const moved = await fs.readFile(destination);
        if (hashOf(moved) !== current.hash) {
          result.failed.push({ path: relPath, reason: "verify-failed" });
          continue;
        }
        trashRecords.push({
          path: relPath,
          bytes: moved.length,
          sha256: current.hash,
          mode: current.mode ?? null,
        });
        result.trashed.push(relPath);
      } catch (error) {
        result.failed.push({ path: relPath, reason: messageOf(error) });
      }
    }

    // AUD-REW-15：全部动作成功时，收回因为文件被移走而变空的父目录（只删空目录）。
    if (result.failed.length === 0) {
      for (const relPath of result.trashed) {
        for (const removedDir of await removeEmptyParents(cwd, relPath)) {
          if (!result.removedDirs.includes(removedDir)) result.removedDirs.push(removedDir);
        }
      }
    }

    // 3) 任一文件失败 -> 用救援点回滚已应用的文件（设计 §2.4 步骤 5）。
    if (result.failed.length > 0 && applied.length > 0) {
      const rollback = await rollbackApplied(applied, rescue, cwd);
      result.rolledBack = rollback.rolledBack;
      result.rollbackFailed = rollback.rollbackFailed;
      const rolledBackSet = new Set(rollback.rolledBack);
      result.restored = result.restored.filter((item) => !rolledBackSet.has(item));
      result.trashed = result.trashed.filter((item) => !rolledBackSet.has(item));
      const keptTrash = trashRecords.filter((record) => !rolledBackSet.has(record.path));
      trashRecords.length = 0;
      trashRecords.push(...keptTrash);
    }

    // 4) 回收站 manifest（记录被移走的当前内容）。
    if (trashRecords.length > 0) {
      await writeJsonAtomic(path.join(trashDirOf(sessionId, auditId), "manifest.json"), {
        version: 1,
        id: auditId,
        sessionId,
        targetSeq: isSeq(plan.targetSeq) ? plan.targetSeq : null,
        rescueId: rescue.rescueId,
        createdAt: now(),
        paths: trashRecords,
      });
    }

    // 5) 审计（设计 §2.4 步骤 6）。默认由调用方（service.js）写，避免 audit.jsonl 出现
    //    两条同一 auditId 的记录；显式 `audit: true` / 字段对象时才由本模块追加。
    //    审计失败不回滚已完成的文件操作。
    const auditRequest = request?.audit;
    try {
      if (auditRequest !== undefined && auditRequest !== false) {
        await appendAudit({
          // 与 rewind-flow 同一条动作（`action` 是审计面必填，缺了客户端无法分类）。
          action: "rewind",
          version: 1,
          id: auditId,
          time: now(),
          sessionId,
          targetSeq: isSeq(plan.targetSeq) ? plan.targetSeq : null,
          markerSeq: isSeq(extras.markerSeq) ? extras.markerSeq : null,
          mode: typeof extras.mode === "string" ? extras.mode : "both",
          removedCount: isSeq(extras.removedCount) ? extras.removedCount : null,
          tokens: typeof extras.tokens === "number" ? extras.tokens : null,
          rescueId: rescue.rescueId,
          files: {
            restored: result.restored,
            trashed: result.trashed,
            skipped: result.skipped,
            failed: result.failed,
          },
          ...(isRecord(auditRequest) ? auditRequest : {}),
        });
      }
    } catch (error) {
      try {
        logger?.warn?.(`session-rewind/files: cannot append audit record: ${messageOf(error)}`);
      } catch {
        // 日志失败不影响结果
      }
    }
    return result;
  }

  /**
   * 用救援点回滚已应用的动作（逆序）。
   * @param {Array<{action: RestoreAction, trashPath?: string}>} applied
   * @param {{rescueId: string, dir: string, manifest: RescueManifest}} rescue
   * @param {string} cwd
   * @returns {Promise<{rolledBack: string[], rollbackFailed: Array<{path: string, reason: string}>}>}
   */
  async function rollbackApplied(applied, rescue, cwd) {
    /** @type {Map<string, RescueManifest["paths"][number]>} */
    const savedByPath = new Map();
    for (const entry of Array.isArray(rescue.manifest.paths) ? rescue.manifest.paths : []) {
      if (typeof entry?.path === "string") savedByPath.set(entry.path, entry);
    }
    /** @type {string[]} */
    const rolledBack = [];
    /** @type {Array<{path: string, reason: string}>} */
    const rollbackFailed = [];
    for (const item of [...applied].reverse()) {
      const saved = savedByPath.get(item.action.path);
      try {
        if (saved === undefined) throw new Error("path is not in the rescue manifest");
        // 回滚同样是写入：复用写入侧 canonical 校验，避免回滚时被换成 symlink 的父目录带出工作区。
        const target = await assertWriteTarget(cwd, item.action.path);
        if (!target.ok) throw new Error(target.reason);
        if (saved.existed) {
          const buffer = await fs.readFile(rescueFileOf(rescue.dir, item.action.path));
          if (typeof saved.sha256 === "string" && hashOf(buffer) !== saved.sha256) {
            throw new Error("rescue content hash mismatch");
          }
          await writeFileAtomic(target.absPath, buffer, saved.mode ?? undefined);
        } else {
          await fs.rm(target.absPath, { force: true });
        }
        if (item.trashPath !== undefined) await fs.rm(item.trashPath, { force: true });
        rolledBack.push(item.action.path);
      } catch (error) {
        rollbackFailed.push({ path: item.action.path, reason: messageOf(error) });
      }
    }
    return { rolledBack, rollbackFailed };
  }

  return { applyRestore, rollbackApplied };
}
