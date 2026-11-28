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
import { pluginDataDir, resolveDataRoot } from "./paths.js";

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

/** entry / 计划里出现过的跳过原因。 */
export const SKIP_REASONS = Object.freeze({
  tooLarge: "too-large",
  binary: "binary",
  symlink: "symlink",
  excluded: "excluded",
  outsideCwd: "outside-cwd",
  notFile: "not-a-file",
  unreadable: "unreadable",
  invalidPath: "invalid-path",
  invalidCwd: "invalid-cwd",
  storageFull: "storage-full",
});

/** 冲突原因（设计 §2.3）。 */
export const CONFLICT_REASONS = Object.freeze({
  modifiedExternally: "modified-externally",
  missing: "missing",
  unexpectedFile: "unexpected-file",
});

/** 失败码（design §3 错误码表；service.js 直接搬上 RemoteError）。 */
export const FILE_ERROR_CODES = Object.freeze({
  conflict: "session-rewind/files-conflict",
  unavailable: "session-rewind/files-unavailable",
  rescueFailed: "session-rewind/files-rescue-failed",
  failed: "session-rewind/files-failed",
  rescueNotFound: "session-rewind/rescue-not-found",
  // 回收站操作 id 不存在（并发恢复/清理后过期）。单独一个 code，客户端才能显示
  // 「记录不存在」而不是误导性的「部分文件处理失败」（复审 N4）。
  trashNotFound: "session-rewind/trash-not-found",
  storage: "session-rewind/storage-unavailable",
});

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
 * 文件引擎的结构化失败。`code` 已经是线上的完整 code（`session-rewind/...`）。
 */
export class FileStoreError extends Error {
  /**
   * @param {string} code 完整失败码
   * @param {string} message 兜底诊断文本
   * @param {Record<string, any>} [details] 结构化细节（冲突清单等）
   */
  constructor(code, message, details) {
    super(message);
    this.name = "FileStoreError";
    /** @type {string} */
    this.code = code;
    /** @type {Record<string, any>} */
    this.details = details ?? {};
  }
}

/**
 * 一条文件改动记录（entries.jsonl 一行）。
 * @typedef {object} FileEntry
 * @property {number} v schema 版本
 * @property {string} sessionId 会话 id
 * @property {number} anchorSeq 最近一条真人 user/message 的 seq（没有则 0）
 * @property {string} path 相对会话 cwd 的 POSIX 路径
 * @property {boolean} existedBefore 改动前文件是否存在
 * @property {string|null} beforeHash 改动前内容的 `sha256:<hex>`；不存在时 null
 * @property {string|null} afterHash 改动后内容的 `sha256:<hex>`；被删除时 null
 * @property {number|null} mode 改动前的权限位（不存在时 null）
 * @property {number} bytes 改动后字节数（删除时为改动前字节数）
 * @property {number} beforeBytes 改动前字节数（内部字段，便于预览统计）
 * @property {string} tool 产生改动的工具名
 * @property {string|null} callId 工具调用 id
 * @property {number} time Unix epoch 毫秒
 * @property {string} [skipped] 若该条只是「跳过的告警记录」，这里是原因
 */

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
 * @param {unknown} error
 * @returns {string}
 */
function errorCode(error) {
  return isRecord(error) && typeof error.code === "string" ? error.code : "";
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  if (error instanceof Error) return error.message;
  if (isRecord(error) && typeof error.message === "string") return error.message;
  return String(error);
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
 * 把会话 id / 审计 id 变成安全的单层目录名（防 `..` 与分隔符逃逸）。
 * @param {string} value
 * @returns {string}
 */
function safeSegment(value) {
  const cleaned = String(value).replace(/[^A-Za-z0-9._-]/g, "_");
  if (cleaned.length === 0 || cleaned === "." || cleaned === "..") return "_";
  return cleaned;
}

/**
 * 把 `sha256:<hex>` 还原成裸 hex（空白/大小写不敏感地取最后一段）。
 * @param {string} hash
 * @returns {string}
 */
function hexOf(hash) {
  const value = String(hash);
  const index = value.indexOf(":");
  return (index === -1 ? value : value.slice(index + 1)).toLowerCase();
}

/**
 * 纯路径校验：把 `input` 解释成相对 `cwd` 的 POSIX 路径，并拒绝逃逸/排除目录。
 *
 * 不做文件系统访问（符号链接与 canonical 检查在 `resolveWorkspacePath` 里）。
 * @param {string} cwd 会话工作目录（绝对路径）
 * @param {unknown} input 工具传入的路径（相对或绝对）
 * @returns {{ok: true, relPath: string, absPath: string} | {ok: false, reason: string}}
 */
export function safeRelativePath(cwd, input) {
  if (typeof cwd !== "string" || cwd.length === 0) {
    return { ok: false, reason: SKIP_REASONS.invalidCwd };
  }
  if (typeof input !== "string" || input.length === 0 || input.includes("\0")) {
    return { ok: false, reason: SKIP_REASONS.invalidPath };
  }
  const root = path.resolve(cwd);
  const target = path.isAbsolute(input) ? path.resolve(input) : path.resolve(root, input);
  const relative = path.relative(root, target);
  if (relative.length === 0) return { ok: false, reason: SKIP_REASONS.invalidPath };
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return { ok: false, reason: SKIP_REASONS.outsideCwd };
  }
  const relPath = relative.split(path.sep).join("/");
  for (const segment of relPath.split("/")) {
    if (segment === ".git" || segment === "node_modules") {
      return { ok: false, reason: SKIP_REASONS.excluded };
    }
  }
  return { ok: true, relPath, absPath: target };
}

/**
 * 尽力把路径显示成相对 cwd（用于无法规范化的 skipped entry：预览里不展示绝对主机路径）。
 * 纯词法；失败时原样返回输入。
 * @param {string} cwd
 * @param {unknown} input
 * @returns {string}
 */
function displayPathOf(cwd, input) {
  if (typeof input !== "string" || input.length === 0) return "";
  try {
    if (typeof cwd !== "string" || cwd.length === 0) return input;
    const root = path.resolve(cwd);
    const abs = path.isAbsolute(input) ? path.resolve(input) : path.resolve(root, input);
    const relative = path.relative(root, abs);
    if (relative.length === 0) return input;
    return relative.split(path.sep).join("/");
  } catch (_error) {
    return input;
  }
}

/**
 * 判断 `target` 是否在 `root` 内（含相等）。
 * @param {string} root
 * @param {string} target
 * @returns {boolean}
 */
function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative.length === 0 || (!relative.startsWith("..") && !path.isAbsolute(relative));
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

  /** 捕获是否因软上限被暂停（prune 后仍然超限时为 true）。 */
  const state = { captureBlocked: false, lastPruneAt: 0, writesSincePrune: 0 };

  /** @type {Promise<void> | null} */
  let readyPromise = null;
  let tmpCounter = 0;

  // ---------------------------------------------------------------- 路径

  /**
   * @param {string} sessionId
   * @returns {string}
   */
  function sessionDirOf(sessionId) {
    return path.join(home, "sessions", safeSegment(sessionId));
  }

  /**
   * @param {string} sessionId
   * @returns {string}
   */
  function entriesFileOf(sessionId) {
    return path.join(sessionDirOf(sessionId), "entries.jsonl");
  }

  /**
   * @param {string} sessionId
   * @returns {string}
   */
  function sessionMetaFileOf(sessionId) {
    return path.join(sessionDirOf(sessionId), "meta.json");
  }

  /**
   * @param {string} sessionId
   * @param {string} auditId
   * @returns {string}
   */
  function trashDirOf(sessionId, auditId) {
    return path.join(home, "trash", safeSegment(sessionId), safeSegment(auditId));
  }

  /**
   * @param {string} sessionId
   * @param {string} rescueId
   * @returns {string}
   */
  function rescueDirOf(sessionId, rescueId) {
    return path.join(home, "rescues", safeSegment(sessionId), safeSegment(rescueId));
  }

  /**
   * @param {string} hash
   * @returns {string}
   */
  function blobPathOf(hash) {
    const hex = hexOf(hash);
    if (hex.length < 2) {
      throw new FileStoreError(FILE_ERROR_CODES.storage, `invalid blob hash "${String(hash)}"`);
    }
    return path.join(home, "blobs", hex.slice(0, 2), hex);
  }

  /**
   * POSIX 相对路径 -> 绝对路径。
   * @param {string} root
   * @param {string} relPath
   * @returns {string}
   */
  function joinRelative(root, relPath) {
    return path.join(root, ...relPath.split("/"));
  }

  // ---------------------------------------------------------------- 低层 IO

  /**
   * 原子写：同目录临时文件 + rename。`mode` 会先 chmod 临时文件再改名字。
   * @param {string} filePath
   * @param {string | Uint8Array} data
   * @param {number} [mode]
   * @returns {Promise<void>}
   */
  async function writeFileAtomic(filePath, data, mode) {
    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    tmpCounter += 1;
    const tmp = path.join(dir, `.tmp-${process.pid}-${tmpCounter}-${randomHex(4)}`);
    try {
      await fs.writeFile(tmp, data);
      if (typeof mode === "number") await fs.chmod(tmp, mode);
      await fs.rename(tmp, filePath);
    } catch (error) {
      try {
        await fs.rm(tmp, { force: true });
      } catch {
        // 清理失败不影响原始错误
      }
      throw error;
    }
  }

  /**
   * @param {string} filePath
   * @param {unknown} value
   * @returns {Promise<void>}
   */
  async function writeJsonAtomic(filePath, value) {
    await writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
  }

  /**
   * @param {string} filePath
   * @returns {Promise<any | null>}
   */
  async function readJson(filePath) {
    let text;
    try {
      text = await fs.readFile(filePath, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  /**
   * @param {string} dir
   * @returns {Promise<string[]>} 排序后的直接子目录名
   */
  async function listSubdirs(dir) {
    let items;
    try {
      items = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
    return items
      .filter((item) => item.isDirectory())
      .map((item) => item.name)
      .sort();
  }

  /**
   * 递归统计目录的字节数与文件数（跳过符号链接与非普通文件）。
   * @param {string} dir
   * @returns {Promise<{bytes: number, files: number}>}
   */
  async function dirStats(dir) {
    /** @type {string[]} */
    const stack = [dir];
    let bytes = 0;
    let files = 0;
    while (stack.length > 0) {
      const current = /** @type {string} */ (stack.pop());
      let items;
      try {
        items = await fs.readdir(current, { withFileTypes: true });
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        throw error;
      }
      for (const item of items) {
        const full = path.join(current, item.name);
        if (item.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!item.isFile()) continue;
        try {
          const info = await fs.stat(full);
          bytes += info.size;
          files += 1;
        } catch {
          // 并发删除等情况忽略
        }
      }
    }
    return { bytes, files };
  }

  /**
   * @param {string} target
   * @returns {Promise<number>}
   */
  async function sizeOf(target) {
    let info;
    try {
      info = await fs.lstat(target);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return 0;
      throw error;
    }
    if (info.isFile()) return info.size;
    if (!info.isDirectory()) return 0;
    return (await dirStats(target)).bytes;
  }

  /**
   * 递归删除（仅用于回收站/救援点里我们自己的副本；调用方保证数据有副本）。
   * @param {string} target
   * @returns {Promise<void>}
   */
  async function removeTree(target) {
    await fs.rm(target, { recursive: true, force: true, maxRetries: 2 });
  }

  /**
   * 移动文件；跨设备时退化为「读 + 原子写 + 删源」。
   * @param {string} source
   * @param {string} destination
   * @param {number} [mode]
   * @returns {Promise<void>}
   */
  async function moveFile(source, destination, mode) {
    await fs.mkdir(path.dirname(destination), { recursive: true });
    try {
      await fs.rename(source, destination);
      return;
    } catch (error) {
      if (errorCode(error) !== "EXDEV") throw error;
    }
    const buffer = await fs.readFile(source);
    await writeFileAtomic(destination, buffer, mode);
    await fs.rm(source, { force: true });
  }

  // ---------------------------------------------------------------- 哈希/文本

  /**
   * @param {Uint8Array} buffer
   * @returns {string} `sha256:<hex>`
   */
  function hashOf(buffer) {
    return `sha256:${digest(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer))}`;
  }

  /**
   * 严格解码 UTF-8；含 NUL 或非法编码返回 null（设计 §2.2：二进制不追踪）。
   * @param {Buffer} buffer
   * @returns {string | null}
   */
  function decodeText(buffer) {
    if (buffer.includes(0)) return null;
    const text = buffer.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(buffer)) return null;
    return text;
  }

  /**
   * @param {string} text
   * @returns {Buffer}
   */
  function bufferOf(text) {
    return Buffer.from(text, "utf8");
  }

  // ---------------------------------------------------------------- 初始化

  async function ensureReady() {
    if (readyPromise === null) {
      readyPromise = (async () => {
        await fs.mkdir(home, { recursive: true });
        if ((await readJson(path.join(home, "meta.json"))) === null) {
          await writeJsonAtomic(path.join(home, "meta.json"), { version: 1, createdAt: now() });
        }
        for (const dir of ["blobs", "sessions", "trash", "rescues"]) {
          await fs.mkdir(path.join(home, dir), { recursive: true });
        }
      })();
      readyPromise = readyPromise.catch((error) => {
        readyPromise = null;
        throw error;
      });
    }
    return readyPromise;
  }

  /**
   * 记录/更新会话 meta（cwd 首次写入后不改，避免会话目录被移动时误覆盖）。
   * @param {string} sessionId
   * @param {string | undefined} cwd
   * @returns {Promise<void>}
   */
  async function ensureSessionMeta(sessionId, cwd) {
    const file = sessionMetaFileOf(sessionId);
    const existing = await readJson(file);
    if (isRecord(existing)) {
      if (cwd !== undefined && typeof existing.cwd !== "string") {
        await writeJsonAtomic(file, { ...existing, cwd });
      }
      return;
    }
    await writeJsonAtomic(file, {
      version: 1,
      sessionId,
      ...(cwd === undefined ? {} : { cwd }),
      createdAt: now(),
    });
  }

  /**
   * @param {string} sessionId
   * @returns {Promise<string | null>}
   */
  async function sessionCwdOf(sessionId) {
    const meta = await readJson(sessionMetaFileOf(sessionId));
    return isRecord(meta) && typeof meta.cwd === "string" && meta.cwd.length > 0 ? meta.cwd : null;
  }

  // ---------------------------------------------------------------- blob

  /**
   * @param {Buffer} buffer
   * @returns {Promise<{hash: string, bytes: number}>}
   */
  async function putBlob(buffer) {
    await ensureReady();
    const hash = hashOf(buffer);
    const file = blobPathOf(hash);
    let exists = true;
    try {
      await fs.stat(file);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
      exists = false;
    }
    if (!exists) await writeFileAtomic(file, buffer);
    return { hash, bytes: buffer.length };
  }

  /**
   * @param {string | null} hash
   * @returns {Promise<Buffer | null>}
   */
  async function readBlob(hash) {
    if (typeof hash !== "string" || hash.length === 0) return null;
    try {
      return await fs.readFile(blobPathOf(hash));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
  }

  // ---------------------------------------------------------------- entry 日志

  /** @type {Map<string, {size: number, entries: FileEntry[]}>} */
  const entryCache = new Map();

  /**
   * @param {unknown} value
   * @returns {value is FileEntry}
   */
  function isFileEntry(value) {
    return (
      isRecord(value) &&
      isSeq(value.anchorSeq) &&
      typeof value.path === "string" &&
      value.path.length > 0
    );
  }

  /**
   * 读取并解析会话 entries（带按文件大小的增量缓存）。
   * 坏行跳过但保留原文件内容（下次重写时才丢弃）。
   * @param {string} sessionId
   * @returns {Promise<FileEntry[]>}
   */
  async function readEntries(sessionId) {
    const file = entriesFileOf(sessionId);
    let size;
    try {
      const info = await fs.stat(file);
      size = info.size;
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        entryCache.delete(sessionId);
        return [];
      }
      throw error;
    }
    const cached = entryCache.get(sessionId);
    if (cached !== undefined && cached.size === size) return cached.entries;
    const text = await fs.readFile(file, "utf8");
    /** @type {FileEntry[]} */
    const entries = [];
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (isFileEntry(parsed)) entries.push(parsed);
    }
    entryCache.set(sessionId, { size, entries });
    return entries;
  }

  /**
   * 原子重写会话 entries。
   * @param {string} sessionId
   * @param {FileEntry[]} entries
   * @returns {Promise<void>}
   */
  async function writeEntries(sessionId, entries) {
    const file = entriesFileOf(sessionId);
    const body = entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
    await writeFileAtomic(file, body);
    const info = await fs.stat(file);
    entryCache.set(sessionId, { size: info.size, entries: [...entries] });
  }

  /**
   * 追加一条 entry（O_APPEND，单行 JSON）。
   * @param {string} sessionId
   * @param {FileEntry} entry
   * @returns {Promise<void>}
   */
  async function appendEntry(sessionId, entry) {
    await ensureReady();
    await fs.mkdir(sessionDirOf(sessionId), { recursive: true });
    const file = entriesFileOf(sessionId);
    await fs.appendFile(file, `${JSON.stringify(entry)}\n`);
    const info = await fs.stat(file);
    const cached = entryCache.get(sessionId);
    if (cached !== undefined)
      entryCache.set(sessionId, { size: info.size, entries: [...cached.entries, entry] });
  }

  /**
   * `entriesForSession`：解析后的 entry 数组（含 skipped 告警记录），供 service 层复用。
   * @param {string} sessionId
   * @returns {Promise<FileEntry[]>}
   */
  async function entriesForSession(sessionId) {
    if (typeof sessionId !== "string" || sessionId.length === 0) return [];
    return [...(await readEntries(sessionId))];
  }

  /**
   * 归一化「对象或位置参数」两种调用形式。
   * @param {any} query
   * @param {unknown} [targetSeq]
   * @returns {{sessionId: string, targetSeq: number, cwd: string | undefined}}
   */
  function normalizeQuery(query, targetSeq) {
    if (typeof query === "string") {
      return { sessionId: query, targetSeq: seqOf(targetSeq), cwd: undefined };
    }
    const record = isRecord(query) ? query : {};
    return {
      sessionId: typeof record.sessionId === "string" ? record.sessionId : "",
      targetSeq: seqOf(record.targetSeq ?? targetSeq),
      cwd: typeof record.cwd === "string" && record.cwd.length > 0 ? record.cwd : undefined,
    };
  }

  // ---------------------------------------------------------------- 路径解析

  /**
   * @typedef {object} ResolvedWorkspacePath
   * @property {true} ok
   * @property {string} relPath
   * @property {string} absPath
   * @property {boolean} existed
   * @property {number | null} mode
   * @property {number} bytes
   * @property {boolean} symlink
   */

  /**
   * @typedef {object} PathSkip
   * @property {false} ok
   * @property {string} reason
   * @property {number} [bytes]
   */

  /**
   * 找到从 `target` 往上第一个存在的路径并 realpath（用于 canonical 校验）。
   * @param {string} target
   * @returns {Promise<string>}
   */
  async function realpathDeepest(target) {
    let current = target;
    for (let depth = 0; depth < 64; depth++) {
      try {
        return await fs.realpath(current);
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
        const parent = path.dirname(current);
        if (parent === current) throw error;
        current = parent;
      }
    }
    return current;
  }

  /**
   * 解析工具传入的路径：纯校验 + canonical（realpath 已存在部分）+ 文件类型检查。
   *
   * 拒绝：逃逸 cwd、`.git`/`node_modules`、符号链接、非普通文件、插件自己的数据目录。
   * @param {string} cwd 会话工作目录
   * @param {unknown} input 工具传入的路径
   * @returns {Promise<ResolvedWorkspacePath | PathSkip>}
   */
  async function resolveWorkspacePath(cwd, input) {
    const base = safeRelativePath(cwd, input);
    if (!base.ok) return base;
    if (isInside(home, base.absPath)) return { ok: false, reason: SKIP_REASONS.excluded };
    let realRoot;
    let realDir;
    try {
      realRoot = await fs.realpath(path.resolve(cwd));
      realDir = await realpathDeepest(path.dirname(base.absPath));
    } catch (error) {
      return {
        ok: false,
        reason: errorCode(error) === "ENOENT" ? SKIP_REASONS.invalidCwd : SKIP_REASONS.unreadable,
      };
    }
    if (!isInside(realRoot, realDir)) return { ok: false, reason: SKIP_REASONS.outsideCwd };
    let info;
    try {
      info = await fs.lstat(base.absPath);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") return { ok: false, reason: SKIP_REASONS.unreadable };
      info = null;
    }
    if (info?.isSymbolicLink()) return { ok: false, reason: SKIP_REASONS.symlink };
    if (info !== null && !info.isFile()) return { ok: false, reason: SKIP_REASONS.notFile };
    return {
      ok: true,
      relPath: base.relPath,
      absPath: base.absPath,
      existed: info !== null,
      mode: info === null ? null : info.mode & 0o777,
      bytes: info === null ? 0 : info.size,
      symlink: false,
    };
  }

  /**
   * 写入前的路径校验：与捕获侧同一套 canonical 规则（AUD-REW-05）。
   *
   * 纯词法校验不够：父目录被换成指向工作区外的符号链接时，写文件会写到工作区外。
   * 这里对**父目录**重跑 `realpath` + `isInside(cwd)`，并 `lstat` 拒绝目标本身是符号链接；
   * `applyRestore` / `restoreRescue` / `restoreTrash` 三处共用。
   * @param {string} cwd 会话工作目录
   * @param {unknown} input 相对或绝对的写入路径
   * @returns {Promise<{ok: true, relPath: string, absPath: string} | {ok: false, reason: string}>}
   */
  async function assertWriteTarget(cwd, input) {
    const base = safeRelativePath(cwd, input);
    if (!base.ok) return base;
    if (isInside(home, base.absPath)) return { ok: false, reason: SKIP_REASONS.excluded };
    let realRoot;
    let realDir;
    try {
      realRoot = await fs.realpath(path.resolve(cwd));
      realDir = await realpathDeepest(path.dirname(base.absPath));
    } catch (error) {
      return {
        ok: false,
        reason: errorCode(error) === "ENOENT" ? SKIP_REASONS.invalidCwd : SKIP_REASONS.unreadable,
      };
    }
    if (!isInside(realRoot, realDir)) return { ok: false, reason: SKIP_REASONS.outsideCwd };
    try {
      const info = await fs.lstat(base.absPath);
      if (info.isSymbolicLink()) return { ok: false, reason: SKIP_REASONS.symlink };
    } catch (error) {
      if (errorCode(error) !== "ENOENT") return { ok: false, reason: SKIP_REASONS.unreadable };
    }
    return { ok: true, relPath: base.relPath, absPath: base.absPath };
  }

  // ---------------------------------------------------------------- before 捕获

  /**
   * @typedef {object} CapturedFile
   * @property {true} ok
   * @property {string} path 相对 cwd 的 POSIX 路径
   * @property {string} absPath 绝对路径
   * @property {boolean} existedBefore
   * @property {Buffer | null} content
   * @property {string | null} text
   * @property {number | null} mode
   * @property {number} bytes
   */

  /**
   * @typedef {object} CaptureSkipResult
   * @property {false} ok
   * @property {string} path 原始/相对路径（尽力给出）
   * @property {string} reason 跳过原因
   * @property {number} [bytes]
   */

  /**
   * 读取 before 状态（不写任何东西）。超限/二进制/符号链接/排除目录都返回结构化 skip。
   * @param {string} cwd
   * @param {unknown} input
   * @returns {Promise<CapturedFile | CaptureSkipResult>}
   */
  async function captureBefore(cwd, input) {
    const resolved = await resolveWorkspacePath(cwd, input);
    if (!resolved.ok) {
      return {
        ok: false,
        path: typeof input === "string" ? input : "",
        reason: resolved.reason,
        ...(typeof resolved.bytes === "number" ? { bytes: resolved.bytes } : {}),
      };
    }
    if (!resolved.existed) {
      return {
        ok: true,
        path: resolved.relPath,
        absPath: resolved.absPath,
        existedBefore: false,
        content: null,
        text: null,
        mode: null,
        bytes: 0,
      };
    }
    let buffer;
    try {
      buffer = await fs.readFile(resolved.absPath);
    } catch {
      return {
        ok: false,
        path: resolved.relPath,
        reason: SKIP_REASONS.unreadable,
        bytes: resolved.bytes,
      };
    }
    if (buffer.length > options.maxFileBytes) {
      return {
        ok: false,
        path: resolved.relPath,
        reason: SKIP_REASONS.tooLarge,
        bytes: buffer.length,
      };
    }
    const text = decodeText(buffer);
    if (text === null) {
      return {
        ok: false,
        path: resolved.relPath,
        reason: SKIP_REASONS.binary,
        bytes: buffer.length,
      };
    }
    return {
      ok: true,
      path: resolved.relPath,
      absPath: resolved.absPath,
      existedBefore: true,
      content: buffer,
      text,
      mode: resolved.mode,
      bytes: buffer.length,
    };
  }

  // ---------------------------------------------------------------- 写入 entry

  /**
   * 规范化改动内容：string -> Buffer；null 表示「不存在」；undefined 表示「未知」。
   * @param {string | Buffer | Uint8Array | null | undefined} content
   * @returns {Buffer | null | undefined}
   */
  function contentBuffer(content) {
    if (content === null || content === undefined) return content;
    if (typeof content === "string") return bufferOf(content);
    if (Buffer.isBuffer(content)) return content;
    return Buffer.from(content);
  }

  /**
   * @typedef {object} RecordChangeInput
   * @property {string} sessionId 会话 id
   * @property {string} [cwd] 会话工作目录（写入会话 meta 用）
   * @property {number} [anchorSeq] 最近的真人 user/message seq
   * @property {string} [tool] 工具名
   * @property {string | null} [callId] 调用 id
   * @property {unknown} path 改动路径（相对或绝对）
   * @property {boolean} [existedBefore] 显式覆盖「改动前是否存在」
   * @property {string | Buffer | Uint8Array | null} [beforeContent] 改动前内容
   * @property {string | Buffer | Uint8Array | null} [afterContent] 改动后内容
   * @property {number | null} [mode] 改动前权限位
   * @property {string} [skipReason] 捕获阶段已判定无法追踪的原因（AUD-REW-04；上层直接传入）
   */

  /**
   * 记录一次文件改动：存 before/after blob + 追加 entry。
   *
   * AUD-REW-04：超限/二进制/路径不合法/捕获失败都会落一条 `skipped` 告警 entry（不阻断工具，
   * 但预览会展示原因与数量），返回 `{ok:false, reason}`。软上限暂停捕获时返回 `storage-full`
   * 且不写盘。
   * @param {RecordChangeInput} change
   * @returns {Promise<{ok: true, entry: FileEntry} | {ok: false, path: string, reason: string, entry?: FileEntry}>}
   */
  async function recordChange(change) {
    const sessionId = typeof change.sessionId === "string" ? change.sessionId : "";
    if (sessionId.length === 0) return { ok: false, path: "", reason: SKIP_REASONS.invalidPath };
    if (state.captureBlocked) {
      return { ok: false, path: String(change.path ?? ""), reason: SKIP_REASONS.storageFull };
    }
    /** 捕获阶段已判定的跳过原因（file-tracking 传入）；优先级高于重新解析。 */
    const knownSkip =
      typeof change.skipReason === "string" && change.skipReason.length > 0
        ? change.skipReason
        : undefined;
    const cwd = change.cwd ?? (await sessionCwdOf(sessionId)) ?? "";
    const resolved = await resolveWorkspacePath(cwd, change.path);
    const before = contentBuffer(change.beforeContent);
    const after = contentBuffer(change.afterContent);
    const beforeBytes = before === null || before === undefined ? 0 : before.length;
    const afterBytes = after === null || after === undefined ? 0 : after.length;

    /**
     * 落一条 skipped entry（路径无法规范化时保留原始输入，便于预览里定位原因）。
     * @param {string} reason
     * @param {string} [relPath]
     * @param {number} [bytes]
     * @returns {Promise<{ok: false, path: string, reason: string, entry: FileEntry}>}
     */
    async function skip(reason, relPath, bytes) {
      /** @type {FileEntry} */
      const entry = {
        v: ENTRY_VERSION,
        sessionId,
        anchorSeq: seqOf(change.anchorSeq),
        path: relPath ?? (resolved.ok ? resolved.relPath : displayPathOf(cwd, change.path)),
        existedBefore: false,
        beforeHash: null,
        afterHash: null,
        mode: null,
        bytes: bytes ?? Math.max(beforeBytes, afterBytes),
        beforeBytes: 0,
        tool: typeof change.tool === "string" ? change.tool : "unknown",
        callId: typeof change.callId === "string" ? change.callId : null,
        time: now(),
        skipped: reason,
      };
      await ensureSessionMeta(sessionId, change.cwd);
      await appendEntry(sessionId, entry);
      return { ok: false, path: entry.path, reason, entry };
    }

    if (!resolved.ok) return skip(knownSkip ?? resolved.reason);
    if (before === undefined || after === undefined)
      return skip(knownSkip ?? SKIP_REASONS.unreadable);
    if (knownSkip !== undefined) return skip(knownSkip);
    const existedBefore =
      typeof change.existedBefore === "boolean" ? change.existedBefore : before !== null;
    const tooLarge = Math.max(beforeBytes, afterBytes) > options.maxFileBytes;
    const binary =
      (before !== null && decodeText(before) === null) ||
      (after !== null && decodeText(after) === null);

    if (tooLarge) return skip(SKIP_REASONS.tooLarge);
    if (binary) return skip(SKIP_REASONS.binary);

    await ensureSessionMeta(sessionId, change.cwd);
    const beforeBlob = before === null ? null : await putBlob(before);
    const afterBlob = after === null ? null : await putBlob(after);
    if (before === null && after === null) return skip(SKIP_REASONS.unreadable);
    /** @type {FileEntry} */
    const entry = {
      v: ENTRY_VERSION,
      sessionId,
      anchorSeq: seqOf(change.anchorSeq),
      path: resolved.relPath,
      existedBefore,
      beforeHash: beforeBlob === null ? null : beforeBlob.hash,
      afterHash: afterBlob === null ? null : afterBlob.hash,
      mode: existedBefore ? (change.mode ?? resolved.mode ?? null) : null,
      bytes: afterBytes,
      beforeBytes,
      tool: typeof change.tool === "string" ? change.tool : "unknown",
      callId: typeof change.callId === "string" ? change.callId : null,
      time: now(),
    };
    await appendEntry(sessionId, entry);
    state.writesSincePrune += 1;
    if (options.pruneEvery > 0 && state.writesSincePrune >= options.pruneEvery) {
      state.writesSincePrune = 0;
      try {
        await prune({});
      } catch (error) {
        try {
          logger?.warn?.(`session-rewind/files: automatic prune failed: ${messageOf(error)}`);
        } catch {
          // 日志失败也不影响捕获
        }
      }
    }
    return { ok: true, entry };
  }

  // ---------------------------------------------------------------- 计划

  /**
   * @typedef {object} CurrentState
   * @property {boolean} exists
   * @property {string | null} hash
   * @property {number} bytes
   * @property {number | null} mode
   * @property {boolean} symlink
   * @property {boolean} [tooLarge] 超过单文件上限、未整块读进内存（AUD-REW-12）
   */

  /**
   * 读当前文件状态（存在性 + sha256）。
   * @param {string} cwd
   * @param {string} relPath
   * @returns {Promise<CurrentState>}
   */
  async function currentStateOf(cwd, relPath) {
    const absPath = joinRelative(cwd, relPath);
    let info;
    try {
      info = await fs.lstat(absPath);
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return { exists: false, hash: null, bytes: 0, mode: null, symlink: false };
      }
      throw error;
    }
    if (info.isSymbolicLink())
      return { exists: false, hash: null, bytes: 0, mode: null, symlink: true };
    if (!info.isFile()) return { exists: false, hash: null, bytes: 0, mode: null, symlink: false };
    // AUD-REW-12：恢复侧也用捕获时的单文件上限做 stat 预检。外部把一个被追踪文件写成
    // 超大文件时，整块 readFile 可能触发 ERR_FS_FILE_TOO_LARGE（>2 GiB）或把内存打满；
    // 这里直接标记 too-large，由 planRestore 记 skipped + 明确原因，交给用户处理。
    if (info.size > options.maxFileBytes) {
      return {
        exists: true,
        hash: null,
        bytes: info.size,
        mode: info.mode & 0o777,
        symlink: false,
        tooLarge: true,
      };
    }
    try {
      const buffer = await fs.readFile(absPath);
      return {
        exists: true,
        hash: hashOf(buffer),
        bytes: buffer.length,
        mode: info.mode & 0o777,
        symlink: false,
      };
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return { exists: false, hash: null, bytes: 0, mode: null, symlink: false };
      }
      return {
        exists: true,
        hash: null,
        bytes: info.size,
        mode: info.mode & 0o777,
        symlink: false,
      };
    }
  }

  /**
   * 一组 entry 里记录过的全部内容哈希（before/after 两端的已知状态）。
   * @param {FileEntry[]} entries
   * @returns {Set<string>}
   */
  function recordedHashesOf(entries) {
    /** @type {Set<string>} */
    const hashes = new Set();
    for (const entry of entries) {
      if (entry.skipped !== undefined) continue;
      if (typeof entry.beforeHash === "string") hashes.add(entry.beforeHash);
      if (typeof entry.afterHash === "string") hashes.add(entry.afterHash);
    }
    return hashes;
  }

  /**
   * 会话回收站里出现过的 path -> 内容哈希集合（用于区分「上次回溯自己移走的」）。
   * 读失败时退化为空表（只影响诊断注记，不影响判定）。
   * @param {string} sessionId
   * @returns {Promise<Map<string, Set<string>>>}
   */
  async function trashedHashesOf(sessionId) {
    /** @type {Map<string, Set<string>>} */
    const map = new Map();
    if (typeof sessionId !== "string" || sessionId.length === 0) return map;
    try {
      const sessionDir = path.join(home, "trash", safeSegment(sessionId));
      for (const id of await listSubdirs(sessionDir)) {
        const manifest = await readJson(path.join(sessionDir, id, "manifest.json"));
        const entries = isRecord(manifest) && Array.isArray(manifest.paths) ? manifest.paths : [];
        for (const entry of entries) {
          if (
            !isRecord(entry) ||
            typeof entry.path !== "string" ||
            typeof entry.sha256 !== "string"
          ) {
            continue;
          }
          let hashes = map.get(entry.path);
          if (hashes === undefined) {
            hashes = new Set();
            map.set(entry.path, hashes);
          }
          hashes.add(entry.sha256);
        }
      }
    } catch {
      map.clear();
    }
    return map;
  }

  /**
   * 计算恢复计划（**只读，不写任何东西**）。
   *
   * 选中 `anchorSeq >= targetSeq` 的 entry；每个 path 取最早一条的 before 作为恢复目标，
   * 最后一条的 after 作为「当前应该是什么样」；不一致即冲突（设计 §2.3）。
   * @param {any} query `{sessionId, targetSeq, cwd?}` 或 `(sessionId, targetSeq)`
   * @param {unknown} [targetSeqArg]
   * @returns {Promise<RestorePlan>}
   */
  async function planRestore(query, targetSeqArg) {
    const { sessionId, targetSeq, cwd: requestCwd } = normalizeQuery(query, targetSeqArg);
    /** @type {RestorePlan} */
    const plan = {
      available: false,
      tracked: false,
      sessionId,
      targetSeq,
      cwd: null,
      restore: [],
      trash: [],
      skipped: [],
      conflicts: [],
      warnings: [],
      totalBytes: 0,
      actions: [],
    };
    /** @type {FileEntry[]} */
    let entries;
    try {
      entries = await readEntries(sessionId);
    } catch (error) {
      plan.warnings.push({ code: "files-unreadable", message: messageOf(error) });
      return plan;
    }
    plan.tracked = entries.length > 0;
    const selected = entries.filter(
      (entry) =>
        entry.skipped === undefined && isSeq(entry.anchorSeq) && entry.anchorSeq >= targetSeq,
    );
    const skippedSelected = entries.filter(
      (entry) =>
        entry.skipped !== undefined && isSeq(entry.anchorSeq) && entry.anchorSeq >= targetSeq,
    );
    const cwd = requestCwd ?? (await sessionCwdOf(sessionId));
    if (cwd === null) {
      plan.warnings.push({
        code: "files-unavailable",
        message: "session working directory is unknown",
      });
      return plan;
    }
    try {
      const info = await fs.stat(cwd);
      if (!info.isDirectory()) throw new Error(`${cwd} is not a directory`);
    } catch (error) {
      plan.warnings.push({
        code: "files-unavailable",
        message: `session working directory is unavailable: ${messageOf(error)}`,
      });
      return plan;
    }
    plan.cwd = cwd;

    /** @type {Map<string, {path: string, first: FileEntry, latest: FileEntry, entries: FileEntry[]}>} */
    const groups = new Map();
    for (const entry of selected) {
      const group = groups.get(entry.path);
      if (group === undefined) {
        groups.set(entry.path, { path: entry.path, first: entry, latest: entry, entries: [entry] });
      } else {
        group.latest = entry;
        group.entries.push(entry);
      }
    }
    // 回收站里出现过的 (path, sha256)：用来区分「上次回溯自己移走的文件」与真正的外部改动。
    const trashed = await trashedHashesOf(sessionId);

    for (const group of groups.values()) {
      const beforeHash = group.first.existedBefore ? group.first.beforeHash : null;
      const afterHash = group.latest.afterHash ?? null;
      const current = await currentStateOf(cwd, group.path);
      if (current.symlink) {
        plan.skipped.push({ path: group.path, reason: SKIP_REASONS.symlink });
        continue;
      }
      // AUD-REW-12：当前文件超过单文件上限时不整块读，也不写；记 skipped（原因可见）。
      if (current.tooLarge === true) {
        plan.skipped.push({ path: group.path, reason: SKIP_REASONS.tooLarge });
        continue;
      }
      // 目标态 = before 状态：beforeHash 为 null 表示「回溯后这个路径不存在」。
      const targetIsAbsent = beforeHash === null;
      const currentAtTarget = targetIsAbsent
        ? !current.exists
        : current.exists && current.hash !== null && current.hash === beforeHash;
      // 已经等于目标态：不需要动作（两次回溯、新建文件已进回收站等都属于这一类）。
      if (currentAtTarget) continue;
      // 记录本身没有内容变化：没有可还原的东西。
      if (beforeHash === afterHash) continue;
      // 当前仍存在时，内容必须是「本会话记录过的某个状态」，否则视为外部改动。
      // 当前不存在不在冲突之列：目标态存在就按 before 内容重建（AUD-REW-02）。
      if (current.exists) {
        if (current.hash === null || !recordedHashesOf(group.entries).has(current.hash)) {
          plan.conflicts.push({ path: group.path, reason: CONFLICT_REASONS.modifiedExternally });
          continue;
        }
      }
      /** @type {string | undefined} */
      let note;
      if (beforeHash !== null && !current.exists) {
        // 目标存在但当前不存在：只有「agent 删除」（afterHash === null）或「上次回溯自己把该
        // afterHash 移入回收站」才按 before 内容重建（AUD-REW-02）。其余缺失属于**外部删除**，
        // 按 ADR 0007 决策 5 / 冻结设计 §2.3 整体拒绝（B2），不静默复活。
        const selfTrashed = afterHash !== null && trashed.get(group.path)?.has(afterHash) === true;
        if (afterHash !== null && !selfTrashed) {
          plan.conflicts.push({ path: group.path, reason: CONFLICT_REASONS.missing });
          continue;
        }
        note = selfTrashed ? "missing-because-trashed" : "missing-because-deleted";
      }
      plan.actions.push({
        path: group.path,
        action: beforeHash === null ? "trash" : "restore",
        beforeHash,
        afterHash,
        currentHash: current.exists ? current.hash : null,
        currentExists: current.exists,
        bytes: beforeHash === null ? current.bytes : Math.max(group.first.beforeBytes ?? 0, 0),
        mode: group.first.mode ?? null,
        anchorSeq: group.first.anchorSeq,
        ...(note === undefined ? {} : { note }),
      });
    }

    /** @type {Map<string, string>} */
    const skippedByPath = new Map();
    for (const entry of skippedSelected) {
      if (entry.skipped === undefined) continue;
      if (!skippedByPath.has(entry.path)) skippedByPath.set(entry.path, entry.skipped);
    }
    for (const [skippedPath, reason] of skippedByPath) {
      if (!groups.has(skippedPath)) plan.skipped.push({ path: skippedPath, reason });
    }

    for (const action of plan.actions) {
      if (action.action === "restore") {
        /** @type {{path: string, bytes: number, deleted?: boolean, note?: string}} */
        const item = { path: action.path, bytes: action.bytes };
        if (action.currentExists === false) item.deleted = true;
        if (action.note !== undefined) item.note = action.note;
        plan.restore.push(item);
      } else {
        plan.trash.push({ path: action.path, bytes: action.bytes });
      }
      plan.totalBytes += action.bytes;
    }
    if (plan.skipped.length > 0) {
      // AUD-REW-04：按原因分组报数，预览能区分「太大 / 二进制 / 符号链接 / 工作区外 / 排除目录」。
      /** @type {Map<string, number>} */
      const byReason = new Map();
      for (const item of plan.skipped) {
        byReason.set(item.reason, (byReason.get(item.reason) ?? 0) + 1);
      }
      const detail = [...byReason.entries()]
        .map(([reason, count]) => `${reason}: ${count}`)
        .join(", ");
      plan.warnings.push({
        code: "files-skipped",
        message: `${plan.skipped.length} file(s) were not tracked (${detail})`,
      });
    }
    plan.available = plan.conflicts.length === 0 && plan.actions.length > 0;
    return plan;
  }

  /**
   * 轻量汇总（candidates 的 hasFiles/fileCount 用）。
   * @param {any} query `{sessionId, targetSeq}` 或 `(sessionId, targetSeq)`
   * @param {unknown} [targetSeqArg]
   * @returns {Promise<{tracked: boolean, anchorCount: number, fileCount: number, totalBytes: number, available: boolean}>}
   */
  async function summarize(query, targetSeqArg) {
    const { sessionId, targetSeq } = normalizeQuery(query, targetSeqArg);
    /** @type {FileEntry[]} */
    let entries;
    try {
      entries = await readEntries(sessionId);
    } catch {
      entries = [];
    }
    const selected = entries.filter(
      (entry) =>
        entry.skipped === undefined && isSeq(entry.anchorSeq) && entry.anchorSeq >= targetSeq,
    );
    /** @type {Map<string, number>} */
    const bytesByPath = new Map();
    /** @type {Set<number>} */
    const anchors = new Set();
    for (const entry of selected) {
      anchors.add(entry.anchorSeq);
      const bytes = Math.max(entry.beforeBytes ?? 0, entry.bytes ?? 0);
      bytesByPath.set(entry.path, Math.max(bytesByPath.get(entry.path) ?? 0, bytes));
    }
    let totalBytes = 0;
    for (const bytes of bytesByPath.values()) totalBytes += bytes;
    return {
      tracked: entries.length > 0,
      anchorCount: anchors.size,
      fileCount: bytesByPath.size,
      totalBytes,
      available: bytesByPath.size > 0,
    };
  }

  // ---------------------------------------------------------------- 救援点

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
        await writeFileAtomic(rescueFileOf(dir, safe.relPath), buffer, mode);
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
   * 空计划外壳（内部复用）。
   * @returns {RestorePlan}
   */
  function planRestoreShell() {
    return {
      available: false,
      tracked: false,
      sessionId: "",
      targetSeq: 0,
      cwd: null,
      restore: [],
      trash: [],
      skipped: [],
      conflicts: [],
      warnings: [],
      totalBytes: 0,
      actions: [],
    };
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

  // ---------------------------------------------------------------- 执行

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
        await moveFile(target.absPath, destination, current.mode ?? undefined);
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
    paths: {
      home,
      meta: path.join(home, "meta.json"),
      audit: path.join(home, "audit.jsonl"),
      blobs: path.join(home, "blobs"),
      sessions: path.join(home, "sessions"),
      trash: path.join(home, "trash"),
      rescues: path.join(home, "rescues"),
    },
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
