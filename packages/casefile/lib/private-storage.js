// @ts-check
// casefile 的私有存储守卫（同步 API）：只作用于 casefile 自己的数据根及根内已知插件数据。
// 目录 0700、插件自有文件 0600；路径符号链接 / 越界一律 fail-closed（不 chmod 目标、不跟随）；
// 写入/追加/原子写拒绝硬链接；搬移只移动目录项（不 chmod、不写 inode）。
// 规范副本 fs-atomic.js 只负责原子替换，不负责权限与符号链接校验：这里在写前收紧每一级父目录
// 并校验目标，再用它的 mode 选项写文件。初始化由 CaseStore 构造时同步调用（失败只 warn，不阻断
// 宿主启动）；每次写入也都走本模块复查权限边界，不保留未防护的写入口。

import {
  closeSync,
  fchmodSync,
  constants as fsConstants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { isTempSibling, writeJsonAtomicSync } from "./fs-atomic.js";

/** 插件私有目录权限位（仅 casefile 数据根及其子目录）。 */
const PRIVATE_DIR_MODE = 0o700;

/** 插件私有文件权限位（记录、审计、导出物、归档产物等）。 */
const PRIVATE_FILE_MODE = 0o600;

/** 数据根下已知的私有文件（迁移时只收紧这些，外加 projects/、trash/ 递归树）。 */
const KNOWN_ROOT_FILES = new Set([
  "audit.jsonl",
  "last-opened.json",
  "session-pointers.json",
  "builder-sessions.jsonl",
]);

/** 数据根下已知的私有目录（迁移时递归收紧）。 */
const KNOWN_ROOT_DIRS = new Set(["projects", "trash"]);

/**
 * 根级已知文件：已知文件本身、它们的 `.broken` 兄弟，以及可识别的原子写临时残留
 * （isTempSibling 模式且前缀属于已知文件）。未知顶层文件不在迁移范围。
 * @param {string} name
 * @returns {boolean}
 */
function isKnownRootFileName(name) {
  for (const known of KNOWN_ROOT_FILES) {
    if (name === known || name === `${known}.broken`) return true;
    if (name.startsWith(`${known}.`) && isTempSibling(name)) return true;
  }
  return false;
}

/** 私有存储路径不安全（符号链接、越界、目标类型不对或硬链接）时抛出的错误。 */
export class CasefileStorageError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "CasefileStorageError";
    this.code = code;
  }
}

/** @param {unknown} error @returns {string} */
function errorCode(error) {
  const record = /** @type {{ code?: unknown } | null | undefined} */ (error);
  return typeof record?.code === "string" ? record.code : "";
}

/**
 * lstat 的可空包装：只有 ENOENT 返回 null，其它错误照常抛出。
 * @param {string} target
 * @returns {import("node:fs").Stats | null}
 */
function lstatOrNull(target) {
  try {
    return lstatSync(target);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

/**
 * 校验 target 在私有根 root 内（含 root 本身）；返回相对路径。
 * @param {string} root
 * @param {string} target
 * @returns {string}
 */
function assertContained(root, target) {
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new CasefileStorageError(
      "casefile-storage-outside-root",
      `private storage path escapes its root: ${target}`,
    );
  }
  return rel;
}

/**
 * 通过已打开的 fd 改权限：O_NOFOLLOW 保证即使检查后被换成符号链接也绝不 chmod 链接目标。
 * Windows 没有 POSIX 权限位，直接返回（测试只在 POSIX 断言 mode）。
 * @param {string} target
 * @param {number} mode
 * @param {"dir" | "file"} kind
 * @returns {void}
 */
function chmodNoFollow(target, mode, kind) {
  if (process.platform === "win32") return;
  const flags =
    fsConstants.O_RDONLY |
    (fsConstants.O_NOFOLLOW ?? 0) |
    (kind === "dir" ? (fsConstants.O_DIRECTORY ?? 0) : 0);
  let fd;
  try {
    fd = openSync(target, flags);
  } catch (error) {
    if (errorCode(error) === "ELOOP") {
      throw new CasefileStorageError(
        "casefile-storage-symlink",
        `refusing symlinked private storage ${kind}: ${target}`,
      );
    }
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  try {
    // 打开后先按 fd 复查类型/nlink，再 fchmod：即使 lstat 之后被换成硬链接/其他类型也不会误改。
    const info = fstatSync(fd);
    if (kind === "dir") {
      if (!info.isDirectory()) {
        throw new CasefileStorageError(
          "casefile-storage-not-directory",
          `private storage directory is not a directory: ${target}`,
        );
      }
    } else {
      if (!info.isFile()) {
        throw new CasefileStorageError(
          "casefile-storage-not-file",
          `private storage file is not a regular file: ${target}`,
        );
      }
      if (info.nlink !== 1) {
        throw new CasefileStorageError(
          "casefile-storage-hardlink",
          `refusing hard-linked private storage file: ${target}`,
        );
      }
    }
    fchmodSync(fd, mode);
  } finally {
    closeSync(fd);
  }
}

/**
 * 创建并收紧插件私有目录为 0700（root 本身或 root 内任意深度的目录）。
 * 从 root 到目标逐段 lstat：符号链接 / 非目录 fail-closed；缺失段以 0700 创建并显式收紧。
 * 公共数据根（root 的父目录）缺失时按默认权限创建，存在的公共目录绝不 chmod。
 * @param {string} root 插件私有根（信任边界，已是绝对路径）
 * @param {string} dir 绝对路径，且必须在 root 内
 * @returns {void}
 */
function ensurePrivateDir(root, dir) {
  const rel = assertContained(root, dir);
  const rootInfo = lstatOrNull(root);
  if (rootInfo === null) {
    // dataRoot 属于宿主：缺失时让 mkdir 走默认权限，不套用 0700。
    mkdirSync(dirname(root), { recursive: true });
    mkdirSync(root, { mode: PRIVATE_DIR_MODE });
  } else {
    if (rootInfo.isSymbolicLink()) {
      throw new CasefileStorageError(
        "casefile-storage-symlink",
        `refusing symlinked private storage directory: ${root}`,
      );
    }
    if (!rootInfo.isDirectory()) {
      throw new CasefileStorageError(
        "casefile-storage-not-directory",
        `private storage directory is not a directory: ${root}`,
      );
    }
  }
  chmodNoFollow(root, PRIVATE_DIR_MODE, "dir");
  const parts = rel === "" ? [] : rel.split(sep);
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const info = lstatOrNull(current);
    if (info === null) {
      mkdirSync(current, { mode: PRIVATE_DIR_MODE });
    } else {
      if (info.isSymbolicLink()) {
        throw new CasefileStorageError(
          "casefile-storage-symlink",
          `refusing symlinked private storage directory: ${current}`,
        );
      }
      if (!info.isDirectory()) {
        throw new CasefileStorageError(
          "casefile-storage-not-directory",
          `private storage directory is not a directory: ${current}`,
        );
      }
    }
    chmodNoFollow(current, PRIVATE_DIR_MODE, "dir");
  }
}

/**
 * 校验现有文件目标：不能是符号链接、目录或其它非普通文件；不存在则留给写入创建。
 * 写入/覆盖/追加时同时拒绝 nlink > 1 的硬链接（避免改到 root 之外的同一 inode）。
 * @param {string} file
 * @param {{ rejectHardlinks?: boolean }} [options]
 * @returns {import("node:fs").Stats | null}
 */
function inspectFileTarget(file, options = {}) {
  const info = lstatOrNull(file);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    throw new CasefileStorageError(
      "casefile-storage-symlink",
      `refusing symlinked private storage file: ${file}`,
    );
  }
  if (!info.isFile()) {
    throw new CasefileStorageError(
      "casefile-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
  if (options.rejectHardlinks === true && info.nlink > 1) {
    throw new CasefileStorageError(
      "casefile-storage-hardlink",
      `refusing hard-linked private storage file: ${file}`,
    );
  }
  return info;
}

/**
 * 打开私有文件，把 ELOOP 归一成稳定存储错误（检查后被换成符号链接的竞态也拒绝）。
 * @param {string} file
 * @param {number} flags
 * @returns {number}
 */
function openPrivateFile(file, flags) {
  try {
    return openSync(file, flags, PRIVATE_FILE_MODE);
  } catch (error) {
    if (errorCode(error) === "ELOOP") {
      throw new CasefileStorageError(
        "casefile-storage-symlink",
        `refusing symlinked private storage file: ${file}`,
      );
    }
    throw error;
  }
}

/**
 * 通过 fd 复查刚打开的是普通文件且不是硬链接，再显式收紧为 0600。
 * 在写之前调用：竞态下也不会改动外部 inode 的内容或权限。
 * @param {number} fd
 * @param {string} file
 * @returns {void}
 */
function prepareOpenFile(fd, file) {
  const info = fstatSync(fd);
  if (!info.isFile()) {
    throw new CasefileStorageError(
      "casefile-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
  if (info.nlink > 1) {
    throw new CasefileStorageError(
      "casefile-storage-hardlink",
      `refusing hard-linked private storage file: ${file}`,
    );
  }
  if (process.platform !== "win32") fchmodSync(fd, PRIVATE_FILE_MODE);
}

/**
 * 确保 root 内目录存在且收紧为 0700（逐段拒绝符号链接/非目录）。路径必须位于 root 内。
 * @param {string} root 插件私有根
 * @param {string} dir 必须位于 root 内
 * @returns {void}
 */
export function ensurePrivateDirSync(root, dir) {
  const rootAbs = resolve(root);
  ensurePrivateDir(rootAbs, resolve(dir));
}

/**
 * 整份覆盖写一个私有文件：父目录逐段收紧为 0700，目标以 O_NOFOLLOW + 0600 打开并显式收紧。
 * 现有符号链接、非普通文件、nlink > 1 的硬链接都拒绝（不改动目标/外部 inode）。
 * @param {string} root 插件私有根
 * @param {string} file 必须位于 root 内
 * @param {string | Uint8Array} data
 * @param {{ encoding?: BufferEncoding }} [options]
 * @returns {void}
 */
export function writePrivateFileSync(root, file, data, options = {}) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new CasefileStorageError(
      "casefile-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  ensurePrivateDir(rootAbs, dirname(fileAbs));
  inspectFileTarget(fileAbs, { rejectHardlinks: true });
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | (fsConstants.O_NOFOLLOW ?? 0);
  const fd = openPrivateFile(fileAbs, flags);
  try {
    prepareOpenFile(fd, fileAbs);
    // 先截断再写，确保覆盖写不会在文件尾部留下旧内容（也不使用 O_TRUNC，避免竞态下截断外部 inode）。
    ftruncateSync(fd, 0);
    if (typeof data === "string") {
      writeFileSync(fd, data, options.encoding ?? "utf8");
    } else {
      writeFileSync(fd, data);
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * 追加一行到私有文件：父目录逐段收紧为 0700，目标以 O_NOFOLLOW + O_APPEND + 0600 打开。
 * 现有符号链接、非普通文件、nlink > 1 的硬链接都拒绝。
 * @param {string} root
 * @param {string} file
 * @param {string} text
 * @returns {void}
 */
export function appendPrivateFileSync(root, file, text) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new CasefileStorageError(
      "casefile-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  ensurePrivateDir(rootAbs, dirname(fileAbs));
  inspectFileTarget(fileAbs, { rejectHardlinks: true });
  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_APPEND |
    (fsConstants.O_NOFOLLOW ?? 0);
  const fd = openPrivateFile(fileAbs, flags);
  try {
    prepareOpenFile(fd, fileAbs);
    writeFileSync(fd, text, "utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * 私有 JSON 的原子写：先经守卫收紧父目录并校验目标，再用规范副本的 mode 选项替换为 0600 文件。
 * @param {string} root
 * @param {string} file
 * @param {unknown} value
 * @returns {void}
 */
export function writePrivateJsonAtomicSync(root, file, value) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new CasefileStorageError(
      "casefile-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  ensurePrivateDir(rootAbs, dirname(fileAbs));
  inspectFileTarget(fileAbs, { rejectHardlinks: true });
  writeJsonAtomicSync(fileAbs, value, { mode: PRIVATE_FILE_MODE });
}

/**
 * 在 root 内搬移一个文件/目录（回收站 drop/恢复、坏 JSON 改名 `.broken`）。
 * 两侧父目录逐段收紧为 0700；源与目标若是符号链接或非普通条目拒绝。
 * 普通硬链接文件的 rename 只移动目录项，不 chmod、不写 inode，因此允许（外部链接不变）。
 * 不存在留给 rename 自己报错（不改变调用方原有错误语义）。
 * @param {string} root
 * @param {string} from
 * @param {string} to
 * @returns {void}
 */
export function movePrivateEntrySync(root, from, to) {
  const rootAbs = resolve(root);
  const fromAbs = resolve(from);
  const toAbs = resolve(to);
  assertContained(rootAbs, fromAbs);
  assertContained(rootAbs, toAbs);
  ensurePrivateDir(rootAbs, dirname(fromAbs));
  ensurePrivateDir(rootAbs, dirname(toAbs));
  for (const target of [fromAbs, toAbs]) {
    const info = lstatOrNull(target);
    if (info === null) continue;
    if (info.isSymbolicLink()) {
      throw new CasefileStorageError(
        "casefile-storage-symlink",
        `refusing symlinked private storage entry: ${target}`,
      );
    }
    if (!info.isDirectory() && !info.isFile()) {
      throw new CasefileStorageError(
        "casefile-storage-not-file",
        `private storage entry is not a regular file or directory: ${target}`,
      );
    }
  }
  renameSync(fromAbs, toAbs);
}

/**
 * 非创建型目录读守卫：逐段 lstat，返回目录是否存在；越界/符号链接/非目录抛稳定存储错误。
 * 不创建目录、不改权限、不跟随符号链接。root 缺失或任一目录段缺失返回 false。
 * @param {string} root
 * @param {string} dir
 * @returns {boolean}
 */
export function assertPrivateDirSync(root, dir) {
  const rootAbs = resolve(root);
  const dirAbs = resolve(dir);
  const rel = assertContained(rootAbs, dirAbs);
  const rootInfo = lstatOrNull(rootAbs);
  if (rootInfo === null) return false;
  if (rootInfo.isSymbolicLink()) {
    throw new CasefileStorageError(
      "casefile-storage-symlink",
      `refusing symlinked private storage directory: ${rootAbs}`,
    );
  }
  if (!rootInfo.isDirectory()) {
    throw new CasefileStorageError(
      "casefile-storage-not-directory",
      `private storage directory is not a directory: ${rootAbs}`,
    );
  }
  const parts = rel === "" ? [] : rel.split(sep);
  let current = rootAbs;
  for (const part of parts) {
    current = join(current, part);
    const info = lstatOrNull(current);
    if (info === null) return false;
    if (info.isSymbolicLink()) {
      throw new CasefileStorageError(
        "casefile-storage-symlink",
        `refusing symlinked private storage directory: ${current}`,
      );
    }
    if (!info.isDirectory()) {
      throw new CasefileStorageError(
        "casefile-storage-not-directory",
        `private storage directory is not a directory: ${current}`,
      );
    }
  }
  return true;
}

/**
 * 受守卫的目录枚举：先通过非创建型目录守卫；缺失返回 []，符号链接/越界/非目录抛稳定错误。
 * 枚举结果带 Dirent（调用方仍应逐项 lstat/守卫，避免枚举后替换）。
 * @param {string} root
 * @param {string} dir
 * @returns {import("node:fs").Dirent[]}
 */
export function readdirPrivateSync(root, dir) {
  const rootAbs = resolve(root);
  const dirAbs = resolve(dir);
  if (!assertPrivateDirSync(rootAbs, dirAbs)) return [];
  return readdirSync(dirAbs, { withFileTypes: true });
}

/**
 * 读前校验（不创建目录、不改权限）：返回目标普通文件是否存在；符号链接/越界/非普通文件抛错。
 * 目录路径统一复用非创建型目录守卫。
 * @param {string} root
 * @param {string} file
 * @returns {boolean}
 */
export function assertPrivateReadableSync(root, file) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new CasefileStorageError(
      "casefile-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  if (!assertPrivateDirSync(rootAbs, dirname(fileAbs))) return false;
  const info = inspectFileTarget(fileAbs);
  return info !== null;
}

/**
 * 只收紧单个已知私有文件：符号链接/非普通文件 fail-closed；硬链接跳过（保护外部 inode）。
 * @param {string} file
 * @returns {void}
 */
function tightenPrivateFile(file) {
  const info = lstatOrNull(file);
  if (info === null) return;
  if (info.isSymbolicLink()) {
    throw new CasefileStorageError(
      "casefile-storage-symlink",
      `refusing symlinked private storage file: ${file}`,
    );
  }
  if (!info.isFile()) {
    throw new CasefileStorageError(
      "casefile-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
  if (info.nlink > 1) return;
  chmodNoFollow(file, PRIVATE_FILE_MODE, "file");
}

/**
 * 递归收紧 projects/、trash/ 已知数据树：目录 0700、普通文件 0600。
 * 符号链接/越界/特殊文件 fail-closed（不跟随、不 chmod 目标）；nlink > 1 的硬链接文件跳过。
 * @param {string} root
 * @param {string} dir
 * @returns {void}
 */
function tightenPrivateTree(root, dir) {
  assertContained(root, dir);
  const info = lstatOrNull(dir);
  if (info === null) return;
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
  chmodNoFollow(dir, PRIVATE_DIR_MODE, "dir");
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new CasefileStorageError(
        "casefile-storage-symlink",
        `refusing symlinked private storage entry: ${full}`,
      );
    }
    const child = lstatOrNull(full);
    if (child === null) continue;
    if (child.isSymbolicLink()) {
      throw new CasefileStorageError(
        "casefile-storage-symlink",
        `refusing symlinked private storage entry: ${full}`,
      );
    }
    if (child.isDirectory()) {
      tightenPrivateTree(root, full);
      continue;
    }
    if (!child.isFile()) {
      throw new CasefileStorageError(
        "casefile-storage-not-file",
        `private storage entry is not a regular file: ${full}`,
      );
    }
    if (child.nlink > 1) continue;
    chmodNoFollow(full, PRIVATE_FILE_MODE, "file");
  }
}

/**
 * 激活/构造时收紧 casefile 私有根：root 0700、已知私有文件 0600、projects/ 与 trash/ 递归树
 * 目录 0700 / 普通文件 0600。已知根文件包括 `.broken` 兄弟与可识别的原子写临时残留。
 * 未知顶层条目（包括符号链接）不 chmod、不递归、不跟随；只有已知路径的符号链接/非目录
 * fail-closed。已有文件只改权限，绝不改内容。
 * 失败只记录 warn 并返回 false：不抛未处理异常，也不阻断插件启动（写入不安全路径仍会失败）。
 * @param {string} root casefile 私有根（pluginDataDir 或 <dataRoot>/casefile）
 * @param {{ warn?: (message: string) => unknown } | undefined} [logger]
 * @returns {boolean}
 */
export function initializePrivateStorage(root, logger = console) {
  try {
    const rootAbs = resolve(root);
    ensurePrivateDir(rootAbs, rootAbs);
    for (const entry of readdirSync(rootAbs, { withFileTypes: true })) {
      const full = join(rootAbs, entry.name);
      if (isKnownRootFileName(entry.name)) {
        tightenPrivateFile(full);
        continue;
      }
      if (KNOWN_ROOT_DIRS.has(entry.name)) {
        tightenPrivateTree(rootAbs, full);
      }
      // 其它顶层条目（.DS_Store、用户文件、未知目录、未知符号链接）：不 chmod、不递归、不跟随。
    }
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      const result = logger?.warn?.(`[casefile] unable to harden private storage: ${message}`);
      // 同步 logger 若返回 rejected Promise，也不能变成未处理 rejection。
      if (
        result != null &&
        typeof (/** @type {{ catch?: unknown }} */ (result).catch) === "function"
      ) {
        /** @type {Promise<unknown>} */ (result).catch(() => {});
      }
    } catch {
      // 日志钩子自身失败也不能变成异常；初始化失败仍由返回值 false 表示。
    }
    return false;
  }
}
