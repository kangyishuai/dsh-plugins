// @ts-check
// 文件还原引擎（host 侧、可注入、无宿主依赖）。
//
// 契约见 notes/session-rewind/file-restore-design.md §1/§2/§2.5：
//   - 数据根注入：`createFileStore({ home })`，测试用 mkdtemp；模块顶层不写死 ~/.dsh。
//   - 布局：meta.json / blobs/<2位>/<sha256> / sessions/<id>/{meta.json,entries.jsonl}
//           / trash/<session>/<auditId>/{files,manifest.json}
//           / rescues/<session>/<rescueId>/{files,manifest.json} / audit.jsonl
//   - 写入全部原子化（同目录临时文件 + rename）；不执行任何 shell 命令；只 import node:fs/promises。
//   - 硬约束：单文件 8 MiB、跳过符号链接、排除 .git/node_modules、路径必须留在会话 cwd 内、
//     保留权限位、绝不无副本删除数据（恢复/GC 都走救援点或回收站）。
//
// 这个文件是唯一同时掌握「存储布局」和「恢复语义」的地方：service.js 只编排（会话 marker、
// RPC 错误码），file-tracking.js 只负责工具钩子。

import { createHash, randomBytes } from "node:crypto";
import * as defaultFs from "node:fs/promises";
import path from "node:path";
import { createApply } from "./apply.js";
import { createCapture } from "./capture.js";
import { pluginDataDir, resolveDataRoot } from "./paths.js";
import { createRescue as createRescueLayer } from "./rescue.js";
import { createRestorePlan } from "./restore-plan.js";
import {
  createStoreIo,
  errorCode,
  FILE_ERROR_CODES,
  FileStoreError,
  hexOf,
  messageOf,
  safeSegment,
} from "./store-io.js";
import { safeRelativePath } from "./workspace-path.js";

// 原因词表是包的公开面（RPC 返回值 / 回执 / 界面文案），保持从 files.js 可导入。
export { CONFLICT_REASONS, SKIP_REASONS } from "./reasons.js";
// 失败类型与失败码是**包的公开面**（README 的错误码表 + client 分支），保持从 files.js 可导入。
export { FILE_ERROR_CODES, FileStoreError } from "./store-io.js";
// 纯路径校验是包的公开面（service 层也用它做前置判断）。
export { safeRelativePath } from "./workspace-path.js";

/** 一条文件改动记录的形状由存储层拥有（entries.jsonl 一行）。 */
/** @typedef {import("./store-io.js").FileEntry} FileEntry */

/** 单文件大小上限：超过即整条 entry 记为 skipped（设计 §2.2）。 */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;

/** 每会话保留的 anchor 数（设计 §2.5）。 */
export const MAX_ANCHORS = 20;

/** 每会话保留的救援点数（设计 §2.5）。 */
export const MAX_RESCUES = 5;

/** 每会话保留的回收站操作数（设计 §2.5）。 */
export const MAX_TRASH_OPS = 20;

/** 回收站条目的最长保留时间：30 天。 */
export const TRASH_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** blobs + trash + rescues 的软上限：1 GiB（设计 §2.5）。 */
export const SOFT_CAP_BYTES = 1024 * 1024 * 1024;

/** entry 的 schema 版本。 */
export const ENTRY_VERSION = 1;

/**
 * 保留/容量参数。
 * @typedef {object} FileStoreOptions
 * @property {number} maxFileBytes 单文件大小上限
 * @property {number} maxAnchors 每会话保留的 anchor 数
 * @property {number} maxRescues 每会话保留的救援点数
 * @property {number} maxTrashOps 每会话保留的回收站操作数
 * @property {number} trashMaxAgeMs 回收站最长保留时间
 * @property {number} softCapBytes blobs + trash + rescues 软上限
 * @property {number} pruneEvery 每 N 次 recordChange 触发一次 prune；0 关闭
 */

/** 默认保留/容量参数；`options` 可整体或逐项覆盖。 */
/** @type {Readonly<FileStoreOptions>} */
export const DEFAULT_OPTIONS = Object.freeze({
  maxFileBytes: MAX_FILE_BYTES,
  maxAnchors: MAX_ANCHORS,
  maxRescues: MAX_RESCUES,
  maxTrashOps: MAX_TRASH_OPS,
  trashMaxAgeMs: TRASH_MAX_AGE_MS,
  softCapBytes: SOFT_CAP_BYTES,
  pruneEvery: 50,
});

/**
 * 恢复计划里的单个文件动作。
 *
 * 判定按「目标状态」而不是「当前必须等于 afterHash」：`beforeHash` 就是回溯后的目标态
 * （null 表示「目标态是不存在」）。因上次回溯而处于中间态的路径仍可继续还原（AUD-REW-03），
 * 目标存在但当前不存在时允许重建（AUD-REW-02）。
 * @typedef {object} RestoreAction
 * @property {string} path 相对 cwd 的 POSIX 路径
 * @property {"restore" | "trash"} action 写回 before 内容 / 移入回收站
 * @property {string|null} beforeHash 恢复目标内容哈希（创建时 null）
 * @property {string|null} afterHash 计划制定时记录的「最新 after」哈希
 * @property {string|null} currentHash 计划制定时读到的当前哈希（apply 前复核用；不存在时 null）
 * @property {boolean} [currentExists] 计划制定时目标是否存在（apply 前复核用）
 * @property {number} bytes 预估字节数
 * @property {number|null} mode 恢复时使用的权限位
 * @property {number} anchorSeq 该动作最早 entry 的 anchor
 * @property {string} [note] 可读的诊断注记（例如 `missing-because-deleted`），不参与执行
 */

/**
 * `planRestore` 的结果。`available === false` 表示文件模式不可用（无 entry / cwd 无效 / 有冲突）。
 * @typedef {object} RestorePlan
 * @property {boolean} available 是否可以做文件模式
 * @property {boolean} tracked 本会话是否有任何 entry（含 skipped）
 * @property {string} sessionId 会话 id
 * @property {number} targetSeq 目标 seq
 * @property {string|null} cwd 会话工作目录
 * @property {Array<{path: string, bytes: number, deleted?: boolean, note?: string}>} restore 将还原的文件
 *   `deleted: true` 表示该文件当前不存在、将按记录重建（AUD-REW-02）
 * @property {Array<{path: string, bytes: number}>} trash 将移入回收站的文件
 * @property {Array<{path: string, reason: string}>} skipped 未跟踪/不可处理的文件
 * @property {Array<{path: string, reason: string}>} conflicts 冲突文件（有冲突时整体拒绝）
 * @property {Array<{code: string, message: string}>} warnings 预览告警
 * @property {number} totalBytes 影响面字节数
 * @property {RestoreAction[]} actions 执行用动作清单（applyRestore 消费）
 */

/**
 * `applyRestore` 的结果（设计 §2.4 的 receipt）。
 * @typedef {object} ApplyRestoreResult
 * @property {string[]} restored 已写回 before 内容的路径
 * @property {string[]} trashed 已移入回收站的路径
 * @property {Array<{path: string, reason: string}>} skipped 未处理（超限/符号链接等）
 * @property {Array<{path: string, reason: string}>} failed 应用失败的文件
 * @property {string|null} rescueId 救援点 id（没有执行文件写入时 null）
 * @property {string} auditId 审计 id
 * @property {string[]} rolledBack 回滚成功的路径
 * @property {Array<{path: string, reason: string}>} rollbackFailed 回滚失败的路径
 * @property {string[]} removedDirs 回溯后收回的空目录（AUD-REW-15；相对 cwd）
 */

/**
 * 救援点 manifest。
 * @typedef {object} RescueManifest
 * @property {number} version
 * @property {string} id
 * @property {string} sessionId
 * @property {number|null} targetSeq
 * @property {string|null} auditId
 * @property {number} createdAt
 * @property {boolean} completed
 * @property {Array<{path: string, existed: boolean, sha256: string | null, mode: number | null, bytes: number}>} paths
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isSeq(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * @param {unknown} value
 * @param {number} [fallback]
 * @returns {number}
 */
function seqOf(value, fallback = 0) {
  return isSeq(value) ? value : fallback;
}

/**
 * 默认哈希：sha256 裸 hex（blob 路径用）。
 * @param {Buffer} buffer
 * @returns {string}
 */
function defaultDigest(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

/**
 * @param {number} [bytes]
 * @returns {string}
 */
function defaultRandomHex(bytes = 6) {
  return randomBytes(bytes).toString("hex");
}

/**
 * @typedef {object} CreateFileStoreOptions
 * @property {string} [home] DSH 数据根（插件目录为其下 `session-rewind/`）；`dataRoot` 的别名
 * @property {string} [dataRoot] DSH 数据根；插件目录为其下 `session-rewind/`
 * @property {string} [pluginDir] 直接指定插件数据目录（覆盖 `<dataRoot>/session-rewind`）
 * @property {typeof defaultFs} [fs] 注入的 fs/promises 实现（测试用）
 * @property {() => number} [now] 注入的时钟
 * @property {(buffer: Buffer) => string} [hash] 注入的哈希函数，返回裸 hex
 * @property {(bytes?: number) => string} [randomHex] 注入的随机串
 * @property {{warn?: (message: string) => void}} [logger] 日志（自动维护失败时告警）
 * @property {Partial<FileStoreOptions> & {rescueKeep?: number}} [options] 保留/容量参数
 */

/**
 * 创建文件引擎实例。
 *
 * 所有方法都通过闭包而不是 `this`，因此可以安全解构；数据根在创建时固定。
 * @param {CreateFileStoreOptions} [input]
 */
export function createFileStore(input = {}) {
  const fs = input.fs ?? defaultFs;
  // 数据根解析走跨包规范副本（docs/architecture/cross-cutting.md）；`home` 是早期的注入别名。
  const injected = input.dataRoot ?? input.home;
  const dataRoot = resolveDataRoot(injected === undefined ? undefined : { dataRoot: injected });
  const home = path.resolve(input.pluginDir ?? pluginDataDir(dataRoot));
  /** @type {FileStoreOptions} */
  const options = { ...DEFAULT_OPTIONS, ...(input.options ?? {}) };
  // `rescueKeep` 是早期配置名，等价于 maxRescues（保持兼容）。
  if (typeof input.options?.rescueKeep === "number" && input.options?.maxRescues === undefined) {
    options.maxRescues = input.options.rescueKeep;
  }
  const logger = input.logger;
  const now = typeof input.now === "function" ? input.now : () => Date.now();
  const digest = typeof input.hash === "function" ? input.hash : defaultDigest;
  const randomHex = typeof input.randomHex === "function" ? input.randomHex : defaultRandomHex;

  // 存储层：布局 + 原子写 + entries/blob（唯一所有者，见 ./store-io.js）。
  const io = createStoreIo({ fs, home, now, digest });
  const {
    paths,
    trashDirOf,
    blobPathOf,
    joinRelative,
    writeJsonAtomic,
    readJson,
    listSubdirs,
    dirStats,
    sizeOf,
    removeTree,
    moveFile,
    ensureReady,
    sessionCwdOf,
    readBlob,
    readEntries,
    writeEntries,
    entriesForSession,
  } = io;

  // 计划层：把 entries + 现场状态算成清单（纯计算，写盘在 apply 层，见 ./restore-plan.js）。
  const planner = createRestorePlan({ fs, home, options, io });
  const { planRestore, planRestoreShell, summarize } = planner;

  /** 捕获是否因软上限被暂停（prune 后仍然超限时为 true）。 */
  const state = { captureBlocked: false, lastPruneAt: 0, writesSincePrune: 0 };

  // 捕获层：工具写入 → entry（跳过原因 / 大小上限 / 二进制判定都在这里，见 ./capture.js）。
  // 自动清理的节奏由本层决定（pruneEvery），捕获层只在写到第 N 条时通知。
  const capture = createCapture({
    fs,
    home,
    options,
    now,
    logger,
    state,
    io,
    entryVersion: ENTRY_VERSION,
    prune: (/** @type {Record<string, any>} */ patch) => prune(patch),
  });
  const { resolveWorkspacePath, assertWriteTarget, captureBefore, recordChange } = capture;

  // 救援点层：回溯前给受影响文件留「反悔药」，以及从救援点恢复（见 ./rescue.js）。
  const rescueLayer = createRescueLayer({
    fs,
    home,
    now,
    randomHex,
    options,
    io,
    planRestoreShell,
    assertWriteTarget,
  });
  const { newId, createRescue, discardRescue, listRescues, restoreRescue } = rescueLayer;

  // 应用层：按计划写回 / 移入回收站，失败回滚（见 ./apply.js）。appendAudit 已提升可见。
  const applyLayer = createApply({
    fs,
    now,
    logger,
    io,
    planner,
    rescue: rescueLayer,
    capture,
    appendAudit: (record) => appendAudit(record),
  });
  const { applyRestore } = applyLayer;

  /** @type {Promise<void> | null} */

  // ---------------------------------------------------------------- 路径解析

  // ---------------------------------------------------------------- before 捕获

  // ---------------------------------------------------------------- 写入 entry

  // ---------------------------------------------------------------- 救援点

  // ---------------------------------------------------------------- 执行

  // ---------------------------------------------------------------- 回收站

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
      if (!isRecord(manifest)) continue;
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

  // ---------------------------------------------------------------- 审计

  /**
   * 追加审计记录（`audit.jsonl`，append-only）。
   * @param {Record<string, any>} record
   * @returns {Promise<void>}
   */
  async function appendAudit(record) {
    await ensureReady();
    await fs.appendFile(path.join(home, "audit.jsonl"), `${JSON.stringify(record)}\n`);
  }

  /**
   * 读取审计记录（按会话过滤，最新在前）。
   * @param {{sessionId?: string, limit?: number}} [request]
   * @returns {Promise<Array<Record<string, any>>>}
   */
  async function readAudit(request = {}) {
    const limit =
      Number.isSafeInteger(request.limit) && (request.limit ?? 0) > 0 ? request.limit : 100;
    let text;
    try {
      text = await fs.readFile(path.join(home, "audit.jsonl"), "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
    /** @type {Array<Record<string, any>>} */
    const records = [];
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!isRecord(parsed)) continue;
      if (typeof request.sessionId === "string" && parsed.sessionId !== request.sessionId) continue;
      records.push(parsed);
    }
    return records.reverse().slice(0, limit);
  }

  // ---------------------------------------------------------------- 用量

  /**
   * 数据根用量（health/doctor 用）。
   * @returns {Promise<{bytes: number, entries: number, sessions: number, blobs: number, blobBytes: number, trash: {bytes: number, files: number}, rescues: {bytes: number, files: number}, overSoftCap: boolean, captureBlocked: boolean}>}
   */
  async function usage() {
    const sessionIds = await listSubdirs(path.join(home, "sessions"));
    let entries = 0;
    for (const sessionId of sessionIds) {
      try {
        entries += (await readEntries(sessionId)).length;
      } catch {
        // 单个会话读失败不影响总量统计
      }
    }
    const blobs = await dirStats(path.join(home, "blobs"));
    const trash = await dirStats(path.join(home, "trash"));
    const rescues = await dirStats(path.join(home, "rescues"));
    const total = await dirStats(home);
    return {
      bytes: total.bytes,
      entries,
      sessions: sessionIds.length,
      blobs: blobs.files,
      blobBytes: blobs.bytes,
      trash,
      rescues,
      overSoftCap: total.bytes > options.softCapBytes,
      captureBlocked: state.captureBlocked,
    };
  }

  // ---------------------------------------------------------------- 保留/GC

  /**
   * 按 anchor 整组裁掉旧 entry（设计 §2.5：保留最近 N 个 anchorSeq）。
   * @param {string} sessionId
   * @param {number} keep
   * @returns {Promise<{removedAnchors: number, removedEntries: number}>}
   */
  async function trimSessionEntries(sessionId, keep) {
    if (keep <= 0) return { removedAnchors: 0, removedEntries: 0 };
    const entries = await readEntries(sessionId);
    const anchors = [...new Set(entries.map((entry) => entry.anchorSeq))].sort(
      (left, right) => left - right,
    );
    if (anchors.length <= keep) return { removedAnchors: 0, removedEntries: 0 };
    const keepFrom = anchors[anchors.length - keep];
    const kept = entries.filter((entry) => entry.anchorSeq >= keepFrom);
    await writeEntries(sessionId, kept);
    return {
      removedAnchors: anchors.filter((anchor) => anchor < keepFrom).length,
      removedEntries: entries.length - kept.length,
    };
  }

  /**
   * @param {string} sessionId
   * @returns {Promise<Array<{id: string, dir: string, createdAt: number}>>} 旧 -> 新
   */
  async function rescueEntriesOf(sessionId) {
    const sessionDir = path.join(home, "rescues", safeSegment(sessionId));
    const ids = await listSubdirs(sessionDir);
    /** @type {Array<{id: string, dir: string, createdAt: number}>} */
    const rescues = [];
    for (const id of ids) {
      const dir = path.join(sessionDir, id);
      const manifest = await readJson(path.join(dir, "manifest.json"));
      rescues.push({ id, dir, createdAt: isRecord(manifest) ? seqOf(manifest.createdAt) : 0 });
    }
    rescues.sort((left, right) => left.id.localeCompare(right.id));
    return rescues;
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
   * @param {string} sessionId
   * @param {number} keep
   * @returns {Promise<number>} 删除的救援点数
   */
  async function trimRescuesOf(sessionId, keep) {
    const rescues = await rescueEntriesOf(sessionId);
    let removed = 0;
    while (rescues.length > Math.max(keep, 0)) {
      const victim = rescues.shift();
      if (victim === undefined) break;
      await removeTree(victim.dir);
      removed += 1;
    }
    return removed;
  }

  /**
   * @param {string} sessionId
   * @param {number} keep
   * @param {number} nowMs
   * @returns {Promise<number>} 删除的回收站操作数
   */
  async function trimTrashOf(sessionId, keep, nowMs = now()) {
    const ops = await trashEntriesOf(sessionId);
    let removed = 0;
    const expired = ops.filter(
      (op) => op.createdAt > 0 && nowMs - op.createdAt > options.trashMaxAgeMs,
    );
    for (const op of expired) {
      await removeTree(op.dir);
      removed += 1;
    }
    const survivors = ops.filter((op) => !expired.includes(op));
    while (survivors.length > Math.max(keep, 0)) {
      const victim = survivors.shift();
      if (victim === undefined) break;
      await removeTree(victim.dir);
      removed += 1;
    }
    return removed;
  }

  /**
   * 未被任何 entry / rescue manifest / trash manifest 引用的 blob 清掉。
   *
   * **fail-closed**（复审 N10）：任一会话的 entries 读不出来时，无法确定它的 blob 是否仍被
   * 引用，本次 GC 直接跳过（不删任何 blob），并在结果里报 `skipped`。以前把读失败当空数组，
   * 会把该会话的 blob 当「无引用」删掉，丢可回溯的文件内容。
   * @returns {Promise<{removedBlobs: number, bytesFreed: number, skipped?: string, unreadableSessions?: Array<{sessionId: string, reason: string}>}>}
   */
  async function collectGarbage() {
    /** @type {Set<string>} */
    const referenced = new Set();
    /** @type {Array<{sessionId: string, reason: string}>} */
    const unreadableSessions = [];
    for (const sessionId of await listSubdirs(path.join(home, "sessions"))) {
      /** @type {FileEntry[]} */
      let entries = [];
      try {
        entries = await readEntries(sessionId);
      } catch (error) {
        unreadableSessions.push({ sessionId, reason: messageOf(error) });
        continue;
      }
      for (const entry of entries) {
        if (typeof entry.beforeHash === "string") referenced.add(hexOf(entry.beforeHash));
        if (typeof entry.afterHash === "string") referenced.add(hexOf(entry.afterHash));
      }
    }
    if (unreadableSessions.length > 0) {
      // 还没删任何东西：直接返回跳过，保留全部 blob（安全网优先）。
      return {
        removedBlobs: 0,
        bytesFreed: 0,
        skipped: "entries-unreadable",
        unreadableSessions,
      };
    }
    /** @type {Array<{root: string, kind: string}>} */
    const manifestRoots = [
      { root: path.join(home, "rescues"), kind: "rescue" },
      { root: path.join(home, "trash"), kind: "trash" },
    ];
    for (const { root } of manifestRoots) {
      for (const sessionId of await listSubdirs(root)) {
        for (const id of await listSubdirs(path.join(root, sessionId))) {
          const manifest = await readJson(path.join(root, sessionId, id, "manifest.json"));
          const paths = isRecord(manifest) && Array.isArray(manifest.paths) ? manifest.paths : [];
          for (const entry of paths) {
            if (isRecord(entry) && typeof entry.sha256 === "string" && entry.sha256.length > 0) {
              referenced.add(hexOf(entry.sha256));
            }
          }
        }
      }
    }
    let removedBlobs = 0;
    let bytesFreed = 0;
    for (const prefix of await listSubdirs(path.join(home, "blobs"))) {
      const dir = path.join(home, "blobs", prefix);
      let items;
      try {
        items = await fs.readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        throw error;
      }
      for (const item of items) {
        if (!item.isFile()) continue;
        if (referenced.has(item.name)) continue;
        const full = path.join(dir, item.name);
        try {
          const info = await fs.stat(full);
          await fs.rm(full, { force: true });
          removedBlobs += 1;
          bytesFreed += info.size;
        } catch {
          // 并发删除忽略
        }
      }
    }
    return { removedBlobs, bytesFreed };
  }

  /**
   * 软上限执行顺序：旧 trash -> 旧 rescue -> 无引用 blob -> 最旧 anchor 组（设计 §2.5）。
   *
   * 只删除「有副本/可重算」的数据；仍超限时留给 `prune` 把捕获暂停。
   * @param {number} cap
   * @returns {Promise<number>} 释放的字节数
   */
  async function enforceSoftCap(cap) {
    let freed = 0;
    for (let round = 0; round < 200; round++) {
      const current = await dirStats(home);
      if (current.bytes <= cap) break;
      const oldestTrash = await oldestTrashDir();
      if (oldestTrash !== null) {
        freed += await removeAndMeasure(oldestTrash);
        continue;
      }
      const oldestRescue = await oldestRescueDir();
      if (oldestRescue !== null) {
        freed += await removeAndMeasure(oldestRescue);
        continue;
      }
      const gc = await collectGarbage();
      freed += gc.bytesFreed;
      if (gc.removedBlobs > 0) continue;
      // entries 读不出来时不能继续动 anchor 数据（会再次读 entries 并抛错）：保留现状。
      if (gc.skipped === "entries-unreadable") break;
      const removed = await oldestAnchorGroup();
      if (!removed) break;
    }
    return freed;
  }

  /**
   * @param {string} target
   * @returns {Promise<number>} 删除前的字节数
   */
  async function removeAndMeasure(target) {
    const size = await sizeOf(target);
    await removeTree(target);
    return size;
  }

  /**
   * 全局最旧的一次回收站操作目录。
   * @returns {Promise<string | null>}
   */
  async function oldestTrashDir() {
    /** @type {Array<{id: string, dir: string}>} */
    const ops = [];
    for (const sessionId of await listSubdirs(path.join(home, "trash"))) {
      ops.push(...(await trashEntriesOf(sessionId)));
    }
    if (ops.length === 0) return null;
    ops.sort((left, right) => left.id.localeCompare(right.id));
    return ops[0].dir;
  }

  /**
   * 全局最旧的一个救援点目录。
   * @returns {Promise<string | null>}
   */
  async function oldestRescueDir() {
    /** @type {Array<{id: string, dir: string}>} */
    const rescues = [];
    for (const sessionId of await listSubdirs(path.join(home, "rescues"))) {
      rescues.push(...(await rescueEntriesOf(sessionId)));
    }
    if (rescues.length === 0) return null;
    rescues.sort((left, right) => left.id.localeCompare(right.id));
    return rescues[0].dir;
  }

  /**
   * 找全局最旧的一个 anchor 组并整组删除（最后手段）。
   * @returns {Promise<boolean>} 是否删掉了东西
   */
  async function oldestAnchorGroup() {
    /** @type {{sessionId: string, anchorSeq: number} | null} */
    let best = null;
    for (const sessionId of await listSubdirs(path.join(home, "sessions"))) {
      const entries = await readEntries(sessionId);
      if (entries.length === 0) continue;
      const anchorSeq = Math.min(...entries.map((entry) => entry.anchorSeq));
      if (best === null || anchorSeq < best.anchorSeq) best = { sessionId, anchorSeq };
    }
    if (best === null) return false;
    const entries = await readEntries(best.sessionId);
    const kept = entries.filter((entry) => entry.anchorSeq !== best.anchorSeq);
    await writeEntries(best.sessionId, kept);
    await collectGarbage();
    return true;
  }

  /**
   * 保留策略 + GC + 软上限。返回可打印的报告；仍超限时把 `state.captureBlocked` 置 true
   * （新捕获返回 `storage-full`，但绝不删有引用的数据）。
   * @param {{sessionId?: string}} [query] 只处理某个会话；缺省处理全部
   * @returns {Promise<Record<string, any>>}
   */
  async function prune(query = {}) {
    const request = isRecord(query) ? query : {};
    const only =
      typeof request.sessionId === "string" && request.sessionId.length > 0
        ? request.sessionId
        : undefined;
    const report = {
      sessions: 0,
      removedAnchors: 0,
      removedEntries: 0,
      removedRescues: 0,
      removedTrashOps: 0,
      removedBlobs: 0,
      bytesFreed: 0,
      overSoftCap: false,
      captureBlocked: false,
      bytes: 0,
    };
    await ensureReady();
    const sessionIds = only === undefined ? await listSubdirs(path.join(home, "sessions")) : [only];
    report.sessions = sessionIds.length;
    for (const sessionId of sessionIds) {
      const trimmed = await trimSessionEntries(sessionId, options.maxAnchors);
      report.removedAnchors += trimmed.removedAnchors;
      report.removedEntries += trimmed.removedEntries;
      report.removedRescues += await trimRescuesOf(sessionId, options.maxRescues);
      report.removedTrashOps += await trimTrashOf(sessionId, options.maxTrashOps);
    }
    const gc = await collectGarbage();
    report.removedBlobs += gc.removedBlobs;
    report.bytesFreed += gc.bytesFreed;
    const beforeCap = await dirStats(home);
    if (beforeCap.bytes > options.softCapBytes) {
      report.bytesFreed += await enforceSoftCap(options.softCapBytes);
      const afterCap = await collectGarbage();
      report.removedBlobs += afterCap.removedBlobs;
      report.bytesFreed += afterCap.bytesFreed;
    }
    const finalUsage = await dirStats(home);
    report.bytes = finalUsage.bytes;
    report.overSoftCap = finalUsage.bytes > options.softCapBytes;
    report.captureBlocked = report.overSoftCap;
    state.captureBlocked = report.overSoftCap;
    state.lastPruneAt = now();
    return report;
  }

  // ---------------------------------------------------------------- 对外 API

  const store = {
    /** DSH 数据根（注入的 `home`/`dataRoot`）。 */
    dataRoot,
    /** 插件数据目录（`<dataRoot>/session-rewind`，或注入的 `pluginDir`）。 */
    home,
    /** 生效的保留/容量参数。 */
    options,
    /** 可观察的运行时状态；`captureBlocked` 为 true 时新捕获会返回 storage-full。 */
    state,
    /** 固定路径。 */
    /** 固定路径（存储层拥有；见 ./store-io.js）。 */
    paths,
    init: ensureReady,
    safeRelativePath,
    resolveWorkspacePath,
    captureBefore,
    recordChange,
    entriesForSession,
    summarize,
    planRestore,
    createRescue,
    discardRescue,
    applyRestore,
    listRescues,
    restoreRescue,
    listTrash,
    restoreTrash,
    clearTrash,
    appendAudit,
    readAudit,
    usage,
    prune,
    collectGarbage,
    blobPathOf,
    readBlob,
    /** 当前是否因软上限暂停捕获。 */
    isStorageFull: () => state.captureBlocked,
    /** 会话 meta 里的 cwd（service 解析 cwd 兜底用）。 */
    sessionCwd: sessionCwdOf,
    /** 内部 id 生成器（service 需要 auditId 时复用同一格式）。 */
    newAuditId: newId,
  };

  return store;
}
