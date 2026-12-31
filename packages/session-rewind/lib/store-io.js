// @ts-check
// 文件引擎的**存储层**：布局（哪个目录放什么）、原子写、blob、entries、审计文件。
//
// 为什么从 files.js 抽出来：这些函数只依赖「注入的 fs + 固定的 home + 时钟 + 哈希」，
// 不参与恢复/回溯的编排。抽出来之后 files.js 只剩编排（捕获、plan、rescue、apply、trash、gc），
// 存储布局也只有一个所有者——`orphans.js` 此前自己拼同一套路径，现在消费 `store.paths`。
//
// 约定：所有 IO 都经过注入的 `fs`（测试用它模拟 ENOSPC/EACCES），不要直接 import node:fs。

import path from "node:path";

// 原子写是跨包规范副本（docs/architecture/cross-cutting.md）；这里用别名接注入的 fs 端口。
import { writeFileAtomic as writeFileAtomicWith } from "./fs-atomic.js";

/**
 * 文件引擎的失败（存储层与编排层共用；code 是稳定失败码）。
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

/** 对外失败码（客户端按这些码分支，见 README 的错误码表）。 */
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

/** 插件私有目录权限位（仅本插件数据根及子目录）。 */
const PRIVATE_DIR_MODE = 0o700;

/** 插件私有文件权限位（元数据 / 索引 / 快照 / 审计 / manifest）。 */
export const PRIVATE_FILE_MODE = 0o600;

/**
 * 把任意字符串收敛成安全的单层目录名（会话 id / 回收站 id 都可能来自外部输入）。
 * @param {string} value
 * @returns {string}
 */
export function safeSegment(value) {
  const cleaned = String(value).replace(/[^A-Za-z0-9._-]/g, "_");
  if (cleaned.length === 0 || cleaned === "." || cleaned === "..") return "_";
  return cleaned;
}

/**
 * `sha256:<hex>` → `<hex>`（blob 文件名就是纯 hex）。
 * @param {string} hash
 * @returns {string}
 */
export function hexOf(hash) {
  const value = String(hash);
  const index = value.indexOf(":");
  return (index === -1 ? value : value.slice(index + 1)).toLowerCase();
}

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) {
  return typeof value === "object" && value !== null;
}

/**
 * 错误 → 可展示消息（非 Error 也归一成字符串，日志里不出现 `[object Object]`）。
 * @param {unknown} error
 * @returns {string}
 */
export function messageOf(error) {
  if (error instanceof Error) return error.message;
  if (isRecord(error) && typeof error.message === "string") return String(error.message);
  return String(error);
}

/**
 * 非负安全整数（seq 的合法范围）。
 * @param {unknown} value
 * @returns {value is number}
 */
export function isSeq(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * 从错误里取稳定的 `code`（`ENOENT` / `EXDEV` 这些），没有就是空串。
 * 存储层与编排层都要用，放这里给两边共用。
 * @param {unknown} error
 * @returns {string}
 */
export function errorCode(error) {
  return isRecord(error) && typeof (/** @type {any} */ (error).code) === "string"
    ? String(/** @type {any} */ (error).code)
    : "";
}

/**
 * 原子写的注入端口选项。注入的 fs 没有 chmod 时降级为不带 mode（测试替身兼容）。
 * @param {any} fs
 * @param {number | undefined} mode
 * @returns {{fs: any, mode?: number}}
 */
function atomicWriteOptions(fs, mode) {
  return typeof mode === "number" && typeof fs.chmod === "function" ? { fs, mode } : { fs };
}

/**
 * 校验 root 到 dir 的既有路径段：任何一段是符号链接或非目录都拒绝（fail-closed）。
 * 不存在的前缀留给 mkdir 创建；不检查 root 之上的系统路径（如 /var -> /private/var）。
 * @param {any} fs
 * @param {string} root
 * @param {string} dir
 * @returns {Promise<void>}
 */
async function assertPrivateDirPath(fs, root, dir) {
  if (typeof fs.lstat !== "function") return;
  const relative = path.relative(root, dir);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new FileStoreError(FILE_ERROR_CODES.storage, "private storage path escapes its root");
  }
  const parts = relative === "" ? [] : relative.split(path.sep);
  let current = root;
  for (let index = 0; index <= parts.length; index += 1) {
    if (index > 0) current = path.join(current, parts[index - 1]);
    let info;
    try {
      info = await fs.lstat(current);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return;
      throw error;
    }
    if (info.isSymbolicLink()) {
      throw new FileStoreError(
        FILE_ERROR_CODES.storage,
        `refusing symlinked private storage directory: ${current}`,
      );
    }
    if (!info.isDirectory()) {
      throw new FileStoreError(
        FILE_ERROR_CODES.storage,
        `private storage directory is not a directory: ${current}`,
      );
    }
  }
}

/**
 * 创建 / 收紧插件私有目录为 0700，并拒绝路径上的符号链接（绝不 chmod 链接目标）。
 * 注入的 fs 端口可以没有 chmod（跳过权限收紧）；规范原子写仍无条件要求 mkdir。
 * @param {any} fs
 * @param {string} root 插件数据根（信任边界）
 * @param {string} dir
 * @returns {Promise<void>}
 */
async function ensurePrivateDir(fs, root, dir) {
  await assertPrivateDirPath(fs, root, dir);
  if (typeof fs.mkdir === "function") {
    await fs.mkdir(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  }
  await assertPrivateDirPath(fs, root, dir);
  if (typeof fs.chmod === "function") await fs.chmod(dir, PRIVATE_DIR_MODE);
}

/**
 * 递归收紧既有子目录（不碰文件，也不跟随符号链接）。
 * @param {any} fs
 * @param {string} root
 * @param {string} dir
 * @returns {Promise<void>}
 */
async function tightenPrivateTree(fs, root, dir) {
  if (typeof fs.readdir !== "function") return;
  let items;
  try {
    items = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return;
    throw error;
  }
  for (const item of items) {
    if (typeof item?.isDirectory !== "function" || !item.isDirectory()) continue;
    const child = path.join(dir, item.name);
    await ensurePrivateDir(fs, root, child);
    await tightenPrivateTree(fs, root, child);
  }
}

/**
 * 创建 / 收紧插件数据根、固定子目录与既有子目录。
 * @param {any} fs
 * @param {string} home
 * @returns {Promise<void>}
 */
async function preparePrivateRoot(fs, home) {
  await ensurePrivateDir(fs, home, home);
  for (const dir of ["blobs", "sessions", "trash", "rescues"]) {
    await ensurePrivateDir(fs, home, path.join(home, dir));
  }
  await tightenPrivateTree(fs, home, home);
}

/**
 * 原子写插件私有文件：父目录先收紧为 0700；mode 默认 0600。
 * 用户工作区文件的恢复不走这里（它们必须保留捕获到的源 mode）。
 * @param {any} fs
 * @param {string} root 插件数据根（信任边界）
 * @param {string} filePath
 * @param {string | Uint8Array} data
 * @param {number} [mode]
 * @returns {Promise<void>}
 */
export async function writePrivateFileAtomic(fs, root, filePath, data, mode = PRIVATE_FILE_MODE) {
  await ensurePrivateDir(fs, root, path.dirname(filePath));
  await writeFileAtomicWith(filePath, data, atomicWriteOptions(fs, mode));
}

/**
 * 插件私有 JSON 的原子写（manifest / meta）；父目录同样收紧为 0700。
 * @param {any} fs
 * @param {string} root
 * @param {string} filePath
 * @param {unknown} value
 * @returns {Promise<void>}
 */
function writePrivateJsonAtomic(fs, root, filePath, value) {
  return writePrivateFileAtomic(
    fs,
    root,
    filePath,
    `${JSON.stringify(value, null, 2)}\n`,
    PRIVATE_FILE_MODE,
  );
}

/**
 * 一条文件改动记录（entries.jsonl 一行）。**存储层拥有这个形状**：只有读写 entries 的代码
 * 需要知道它长什么样，编排层只是透传。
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
 * @param {{
 *   fs: any,
 *   home: string,
 *   now: () => number,
 *   digest: (buffer: Buffer) => string,
 * }} input
 */
export function createStoreIo(input) {
  const fs = input.fs;
  const home = input.home;
  const now = input.now;
  const digest = input.digest;

  /** @type {Promise<void> | null} */
  let readyPromise = null;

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
   * 原子写：规范原语见 ./fs-atomic.js。这里的薄适配只有一个目的——把**注入的** fs 端口传进去，
   * 让测试能模拟 ENOSPC / EACCES（本引擎的失败路径都靠这个端口覆盖）。
   * @param {string} filePath
   * @param {string | Uint8Array} data
   * @param {number} [mode]
   * @returns {Promise<void>}
   */
  function writeFileAtomic(filePath, data, mode) {
    return writeFileAtomicWith(filePath, data, atomicWriteOptions(fs, mode));
  }

  /**
   * @param {string} filePath
   * @param {unknown} value
   * @returns {Promise<void>}
   */
  function writeJsonAtomic(filePath, value) {
    return writePrivateJsonAtomic(fs, home, filePath, value);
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
    /** @type {import("node:fs").Dirent[]} */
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
   * @param {boolean} [privateDestination] 目标目录是否属于插件私有存储（收紧为 0700）
   * @returns {Promise<void>}
   */
  async function moveFile(source, destination, mode, privateDestination = false) {
    const parent = path.dirname(destination);
    if (privateDestination) await ensurePrivateDir(fs, home, parent);
    else await fs.mkdir(parent, { recursive: true });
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
        await preparePrivateRoot(fs, home);
        if ((await readJson(path.join(home, "meta.json"))) === null) {
          await writeJsonAtomic(path.join(home, "meta.json"), { version: 1, createdAt: now() });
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
    if (!exists) await writePrivateFileAtomic(fs, home, file, buffer);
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
    await writePrivateFileAtomic(fs, home, file, body);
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
    await ensurePrivateDir(fs, home, sessionDirOf(sessionId));
    const file = entriesFileOf(sessionId);
    await fs.appendFile(file, `${JSON.stringify(entry)}\n`, { mode: PRIVATE_FILE_MODE });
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

  const paths = {
    home,
    meta: path.join(home, "meta.json"),
    audit: path.join(home, "audit.jsonl"),
    blobs: path.join(home, "blobs"),
    sessions: path.join(home, "sessions"),
    trash: path.join(home, "trash"),
    rescues: path.join(home, "rescues"),
  };

  return {
    paths,
    sessionDirOf,
    entriesFileOf,
    sessionMetaFileOf,
    trashDirOf,
    rescueDirOf,
    blobPathOf,
    joinRelative,
    writeFileAtomic,
    writeJsonAtomic,
    readJson,
    listSubdirs,
    dirStats,
    sizeOf,
    removeTree,
    moveFile,
    hashOf,
    decodeText,
    bufferOf,
    ensureReady,
    ensureSessionMeta,
    sessionCwdOf,
    putBlob,
    readBlob,
    isFileEntry,
    readEntries,
    writeEntries,
    appendEntry,
    entriesForSession,
  };
}
