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
// 分层（2026-11-29 拆完，本文件只做装配）：
//   store-io.js   布局 / 原子写 / blob / entries（存储层，唯一所有者）
//   workspace-path.js  纯路径校验（不访问文件系统）
//   reasons.js    跳过/冲突原因词表（对外）
//   restore-plan.js    计划：读 entries + 读现场 → 清单（纯计算）
//   capture.js    捕获：工具写入 → entry（护栏最密的一层）
//   rescue.js     救援点：写前留反悔药
//   apply.js      应用：按计划写回 / 移入回收站 / 失败回滚（唯一改用户文件的一层）
//   trash.js      回收站：可逆删除的落地形态
//   audit.js      审计（append-only）
//   gc.js         容量治理（唯一主动删自己历史数据的地方）
// 本文件负责把它们接起来，并保持 `createFileStore` 的对外形状（service.js 与测试只认它）。

import { createHash, randomBytes } from "node:crypto";
import * as defaultFs from "node:fs/promises";
import path from "node:path";
import { createApply } from "./apply.js";
import { createAuditLog } from "./audit.js";
import { createCapture } from "./capture.js";
import { createGc } from "./gc.js";
import { pluginDataDir, resolveDataRoot } from "./paths.js";
import { createRescue as createRescueLayer } from "./rescue.js";
import { createRestorePlan } from "./restore-plan.js";
import { createStoreIo } from "./store-io.js";
import { createTrash } from "./trash.js";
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
  const { paths, blobPathOf, ensureReady, sessionCwdOf, readBlob, entriesForSession } = io;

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

  // 审计面（append-only）与回收站（可逆删除的落地形态）。
  const auditLog = createAuditLog({ fs, home, io });
  const { appendAudit, readAudit } = auditLog;

  const trashLayer = createTrash({
    fs,
    home,
    options,
    io,
    assertWriteTarget,
    createRescue,
    planRestoreShell,
  });
  const { listTrash, restoreTrash, clearTrash, trashEntriesOf } = trashLayer;

  // 容量治理：GC / prune（唯一会主动删自己历史数据的地方，顺序与取舍见 ./gc.js）。
  const gc = createGc({
    fs,
    home,
    now,
    options,
    state,
    io,
    trashEntriesOf,
  });
  const { usage, collectGarbage, prune } = gc;

  // ---------------------------------------------------------------- 路径解析

  // ---------------------------------------------------------------- before 捕获

  // ---------------------------------------------------------------- 写入 entry

  // ---------------------------------------------------------------- 救援点

  // ---------------------------------------------------------------- 执行

  // ---------------------------------------------------------------- 回收站

  // ---------------------------------------------------------------- 审计

  // ---------------------------------------------------------------- 用量

  // ---------------------------------------------------------------- 保留/GC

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
