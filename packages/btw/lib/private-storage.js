// @ts-check
// btw 的私有存储守卫：只作用于 <dataRoot>/btw 目录树，不碰公共 dataRoot 或用户其它目录。
// 目录 0700、插件自有的设置与旁问历史文件 0600；符号链接路径 fail-closed（不 chmod 目标、不跟随）。
// 规范副本 fs-atomic.js 只负责原子替换，不负责权限与符号链接校验：这里在写前收紧父目录并校验
// 目标，再用它的 mode 选项写入文件。生命周期：service 构造时异步调用 initializePrivateStorage
// （失败只 warn，不阻断宿主）；settings/history 的每次写也都走本模块复查权限边界。

import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

import { writeFileAtomic } from "./fs-atomic.js";
import { btwRoot } from "./paths.js";

/** 插件私有目录权限位（仅 btw 目录及其子目录）。 */
const PRIVATE_DIR_MODE = 0o700;

/** 插件私有文件权限位（设置、旁问历史等）。 */
const PRIVATE_FILE_MODE = 0o600;

/** 私有存储路径不安全（符号链接、越界或目标类型不对）时抛出的错误。 */
export class BtwStorageError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "BtwStorageError";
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
 * @returns {Promise<import("node:fs").Stats | null>}
 */
async function lstatOrNull(target) {
  try {
    return await lstat(target);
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
    throw new BtwStorageError(
      "btw-storage-outside-root",
      `private storage path escapes its root: ${target}`,
    );
  }
  return rel;
}

/**
 * 校验 root 到 dir 的每个既有路径段：符号链接或非目录一律拒绝（fail-closed）。
 * 不存在的后缀留给 mkdir 创建；root 以上的公共路径（如 /var -> /private/var）不在范围内。
 * @param {string} root
 * @param {string} dir
 * @returns {Promise<void>}
 */
async function assertDirPath(root, dir) {
  const rel = assertContained(root, dir);
  const parts = rel === "" ? [] : rel.split(sep);
  let current = root;
  for (let index = 0; index <= parts.length; index += 1) {
    if (index > 0) current = join(current, parts[index - 1]);
    const info = await lstatOrNull(current);
    if (info === null) return;
    if (info.isSymbolicLink()) {
      throw new BtwStorageError(
        "btw-storage-symlink",
        `refusing symlinked private storage directory: ${current}`,
      );
    }
    if (!info.isDirectory()) {
      throw new BtwStorageError(
        "btw-storage-not-directory",
        `private storage directory is not a directory: ${current}`,
      );
    }
  }
}

/**
 * 校验私有文件目标：不能是符号链接、目录或其它非普通文件；不存在则留给写入创建。
 * @param {string} root
 * @param {string} file
 * @returns {Promise<void>}
 */
async function assertFileTarget(root, file) {
  const rel = assertContained(root, file);
  if (rel === "") {
    throw new BtwStorageError(
      "btw-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  const info = await lstatOrNull(file);
  if (info === null) return;
  if (info.isSymbolicLink()) {
    throw new BtwStorageError(
      "btw-storage-symlink",
      `refusing symlinked private storage file: ${file}`,
    );
  }
  if (!info.isFile()) {
    throw new BtwStorageError(
      "btw-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
}

/**
 * 通过已打开的 fd 改权限：O_NOFOLLOW 保证即使检查后被换成符号链接也绝不 chmod 链接目标。
 * Windows 没有 POSIX 权限位，直接返回（测试只在 POSIX 断言 mode）。
 * @param {string} target
 * @param {number} mode
 * @param {"dir" | "file"} kind
 * @returns {Promise<void>}
 */
async function chmodNoFollow(target, mode, kind) {
  if (process.platform === "win32") return;
  const flags =
    fsConstants.O_RDONLY |
    (fsConstants.O_NOFOLLOW ?? 0) |
    (kind === "dir" ? (fsConstants.O_DIRECTORY ?? 0) : 0);
  let handle;
  try {
    handle = await open(target, flags);
  } catch (error) {
    if (errorCode(error) === "ELOOP") {
      throw new BtwStorageError(
        "btw-storage-symlink",
        `refusing symlinked private storage ${kind}: ${target}`,
      );
    }
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  try {
    await handle.chmod(mode);
  } finally {
    await handle.close();
  }
}

/**
 * 创建并收紧插件私有目录为 0700（root 本身或 root 内目录）。
 * 公共 dataRoot（root 的父目录）缺失时按默认权限创建，存在的公共目录绝不 chmod。
 * @param {string} root 插件私有根（信任边界）
 * @param {string} dir
 * @returns {Promise<void>}
 */
async function ensurePrivateDir(root, dir) {
  assertContained(root, dir);
  await assertDirPath(root, dir);
  if (dir === root) {
    // dataRoot 属于宿主：缺失时让 mkdir 走默认权限，不套用 0700。
    await mkdir(dirname(root), { recursive: true });
  } else {
    await ensurePrivateDir(root, root);
  }
  await mkdir(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  await assertDirPath(root, dir);
  await chmodNoFollow(dir, PRIVATE_DIR_MODE, "dir");
}

/**
 * 写前复查父目录与目标文件（目录 0700、拒绝符号链接/越界路径）。
 * @param {string} root
 * @param {string} file
 * @returns {Promise<void>}
 */
async function ensurePrivateFile(root, file) {
  const rel = assertContained(root, file);
  if (rel === "") {
    throw new BtwStorageError(
      "btw-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  await ensurePrivateDir(root, dirname(file));
  await assertFileTarget(root, file);
}

/**
 * 判断 btw 根下的文件名是否为本插件已知私有文件（settings.json 与历史 *.jsonl）。
 * 目录里的其它文件（.DS_Store、用户误放文件、临时文件等）不属于迁移范围。
 * @param {string} name
 * @returns {boolean}
 */
function isKnownPrivateFileName(name) {
  return name === "settings.json" || /^[A-Za-z0-9][A-Za-z0-9_$.-]{0,127}\.jsonl$/u.test(name);
}

/**
 * 只收紧 btw 根下已知的私有文件（settings.json、历史 *.jsonl 及其临时文件）。
 * 不递归 chmod 任意目录/文件；遇到符号链接立即拒绝（不跟随、不改目标）；
 * nlink > 1 的硬链接跳过（chmod inode 会误伤该 inode 在 btw 目录外的其它链接）。
 * @param {string} root
 * @returns {Promise<void>}
 */
async function tightenPrivateFiles(root) {
  let items;
  try {
    items = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  for (const item of items) {
    const full = join(root, item.name);
    if (item.isSymbolicLink()) {
      throw new BtwStorageError(
        "btw-storage-symlink",
        `refusing symlinked private storage entry: ${full}`,
      );
    }
    if (!item.isFile() || !isKnownPrivateFileName(item.name)) continue;
    const info = await lstatOrNull(full);
    if (info === null || info.isSymbolicLink() || !info.isFile()) continue;
    if (info.nlink > 1) continue;
    await chmodNoFollow(full, PRIVATE_FILE_MODE, "file");
  }
}

/**
 * 原始写入口：先收紧父目录并校验目标，再原子替换为 0600 文件（新建/覆盖写都适用）。
 * @param {string} root 插件私有根（信任边界）
 * @param {string} file 必须位于 root 内
 * @param {string | Uint8Array} data
 * @param {number} [mode]
 * @returns {Promise<void>}
 */
export async function writePrivateFileAtomic(root, file, data, mode = PRIVATE_FILE_MODE) {
  await ensurePrivateFile(root, file);
  await writeFileAtomic(file, data, { mode });
}

/**
 * 读前校验：符号链接/越界路径一类问题一律拒绝，不跟随、也不创建任何目录。
 * @param {string} root
 * @param {string} file
 * @returns {Promise<void>}
 */
export async function assertPrivateReadable(root, file) {
  assertContained(root, file);
  await assertDirPath(root, dirname(file));
  await assertFileTarget(root, file);
}

/**
 * 插件私有 JSON 的原子写（父目录 0700、文件 0600）。
 * @param {string} root
 * @param {string} file
 * @param {unknown} value
 * @returns {Promise<void>}
 */
export function writePrivateJsonAtomic(root, file, value) {
  return writePrivateFileAtomic(root, file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * 激活/初始化时收紧 <dataRoot>/btw（目录 0700、既有文件 0600）。
 * 失败只记录 warn 并返回 false：绝不抛出未处理 rejection，也不阻断命令注册或宿主启动。
 * @param {string} dataRoot
 * @param {{ logger?: { warn?: (message: string) => void } }} [options]
 * @returns {Promise<boolean>}
 */
export async function initializePrivateStorage(dataRoot, options = {}) {
  const logger = options.logger ?? console;
  try {
    const root = btwRoot(dataRoot);
    await ensurePrivateDir(root, root);
    await tightenPrivateFiles(root);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      // await 同时覆盖同步抛错与返回 rejected Promise 的 logger.warn。
      await logger?.warn?.(`[btw] unable to harden private storage: ${message}`);
    } catch {
      // 日志钩子自身失败也不能变成未处理的 rejection；初始化失败仍由返回值 false 表示。
    }
    return false;
  }
}
