// @ts-check
// artifacts 的私有存储守卫（异步 API）：只作用于插件自有的
// `<dataRoot>/artifacts/` 与 `<dataRoot>/artifacts-trash/` 两个目录树，
// 绝不 chmod 公共 dataRoot、其父目录、其它插件/用户文件或用户导出物。
// 目录 0700、插件自有文件 0600；路径逐段 lstat，符号链接/非目录/越界 fail-closed
// （不跟随、不改目标）；硬链接只读允许、写入/原子写/独占发布拒绝（避免改到根外同一 inode）。
// 规范副本 fs-atomic.js 只负责原子替换，不负责权限与符号链接校验：这里在写前收紧父目录并
// 校验目标，再用它的 mode 选项写入文件。生命周期：ArtifactsService 构造时调用
// initializePrivateStorage（失败只 warn、返回 false，不阻断宿主启动，不产生未处理 rejection）；
// 每次读写也都走本模块复查权限边界，不依赖初始化完成。
import { constants as fsConstants, realpathSync } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rmdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

import { isTempSibling, writeFileAtomic, writeJsonAtomic } from "./fs-atomic.js";
import { artifactsDir, artifactsTrashDir, resolveDataRoot } from "./paths.js";

/** 插件私有目录权限位（仅 artifacts/ 与 artifacts-trash/ 目录树）。 */
const PRIVATE_DIR_MODE = 0o700;

/** 插件私有文件权限位（meta.json、notes.json、vN.<ext>）。 */
const PRIVATE_FILE_MODE = 0o600;

/** 版本文件名（与 store 的版本布局同一正则）。 */
const VERSION_FILE_NAME = /^v\d+\.[a-z0-9]{1,8}$/u;

/** 私有存储路径不安全（符号链接、越界、目标类型不对或硬链接）时抛出的错误。 */
export class ArtifactsStorageError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "ArtifactsStorageError";
    this.code = code;
  }
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isArtifactsStorageError(error) {
  return error instanceof ArtifactsStorageError;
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
 * 安全单段目录名：与 artifacts 的 id 校验同口径（非空、非 . / ..、不以点开头、
 * 无路径分隔符与控制字符）。回收站条目名 `<id>.<base36>` 也满足这个形状。
 * @param {unknown} value
 * @returns {boolean}
 */
function isSafeEntryName(value) {
  const name = typeof value === "string" ? value : "";
  if (name === "" || name === "." || name === "..") return false;
  if (name.startsWith(".")) return false;
  if (name.includes("/") || name.includes("\\")) return false;
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * 拒绝把文件系统根、用户 home 或公共 DSH 数据根当作插件私有根（artifacts/ 与
 * artifacts-trash/ 本身）。dataRoot 本身允许是共享根或指向安全位置的符号链接路径：
 * 词法路径与 canonical（对最近存在祖先 realpath 后拼回剩余段）两套都检查；
 * 绝不 chmod 解析后的公共目录。
 * @param {string} rootAbs 已 resolve 的插件私有根
 * @returns {void}
 */
export function assertPrivateRootSafe(rootAbs) {
  const target = resolve(rootAbs);
  const fsRoot = parse(target).root;
  const home = resolve(homedir());
  // 公共 DSH 根（默认 ~/.dsh，或 $DSH_HOME）。默认的 <DSH_HOME>/artifacts 是其子目录，仍允许。
  const sharedRoot = resolve(resolveDataRoot(undefined));
  // 即使 DSH_HOME 指向别处，~/.dsh 仍是公共根（默认历史布局），也必须拒绝。
  const legacySharedRoot = resolve(home, ".dsh");
  const lexicalDanger =
    target === fsRoot ||
    target === home ||
    target === sharedRoot ||
    target === legacySharedRoot ||
    dirname(target) === fsRoot ||
    dirname(target) === home;
  const canonicalTarget = canonicalPath(target);
  const canonicalFsRoot = canonicalPath(fsRoot);
  const canonicalHome = canonicalPath(home);
  const canonicalSharedRoot = canonicalPath(sharedRoot);
  const canonicalLegacySharedRoot = canonicalPath(legacySharedRoot);
  const canonicalDanger =
    canonicalTarget === canonicalFsRoot ||
    canonicalTarget === canonicalHome ||
    canonicalTarget === canonicalSharedRoot ||
    canonicalTarget === canonicalLegacySharedRoot ||
    dirname(canonicalTarget) === canonicalFsRoot ||
    dirname(canonicalTarget) === canonicalHome;
  if (lexicalDanger || canonicalDanger) {
    throw new ArtifactsStorageError(
      "artifacts-storage-unsafe-root",
      `refusing shared directory as artifacts private storage root: ${target}`,
    );
  }
}

/**
 * 把路径 canonical 化：对最近存在的祖先做 realpath，再拼回尚未存在的后缀段。
 * 这样 `<symlink-to-home>/artifacts` 即使 `artifacts` 尚未创建也会被规范到 home 之下。
 * realpath 的非 ENOENT/ENOTDIR 错误按不安全根 fail-closed（不猜测、不回落词法）。
 * @param {string} target
 * @returns {string}
 */
function canonicalPath(target) {
  let current = resolve(target);
  /** @type {string[]} */
  const suffix = [];
  while (true) {
    try {
      const real = realpathSync(current);
      return suffix.length === 0 ? resolve(real) : resolve(real, ...suffix);
    } catch (error) {
      const code = errorCode(error);
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw new ArtifactsStorageError(
          "artifacts-storage-unsafe-root",
          `unable to resolve artifacts private storage root safely: ${target}`,
        );
      }
      const parent = dirname(current);
      if (parent === current) return resolve(current);
      suffix.unshift(basename(current));
      current = parent;
    }
  }
}

/**
 * 解析某个插件私有区域（artifacts / trash）的根目录，并确认它不在危险根上。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} area
 * @returns {string}
 */
function areaRoot(dataRoot, area) {
  const dataRootAbs = resolve(dataRoot);
  let rootAbs;
  if (area === "artifacts") rootAbs = resolve(artifactsDir(dataRootAbs));
  else if (area === "trash") rootAbs = resolve(artifactsTrashDir(dataRootAbs));
  else {
    throw new ArtifactsStorageError(
      "artifacts-storage-invalid-area",
      `unknown artifacts private storage area: ${String(area)}`,
    );
  }
  assertPrivateRootSafe(rootAbs);
  return rootAbs;
}

/**
 * 校验 target 在私有根 root 内（含 root 本身）；返回相对路径。
 * @param {string} root 已 resolve 的私有根
 * @param {string} target 已 resolve 的目标路径
 * @returns {string}
 */
function assertContained(root, target) {
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new ArtifactsStorageError(
      "artifacts-storage-outside-root",
      `private storage path escapes its root: ${target}`,
    );
  }
  return rel;
}

/**
 * 把相对路径解析到私有根内并拒绝越界。
 * @param {string} root
 * @param {string} relTarget
 * @returns {{ targetAbs: string, rel: string }}
 */
function resolveInside(root, relTarget) {
  const targetAbs = resolve(root, relTarget);
  const rel = assertContained(root, targetAbs);
  return { targetAbs, rel };
}

/**
 * @param {string} target
 * @param {import("node:fs").Stats} info
 * @returns {void}
 */
function assertRealDirInfo(target, info) {
  if (info.isSymbolicLink()) {
    throw new ArtifactsStorageError(
      "artifacts-storage-symlink",
      `refusing symlinked private storage directory: ${target}`,
    );
  }
  if (!info.isDirectory()) {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-directory",
      `private storage directory is not a directory: ${target}`,
    );
  }
}

/**
 * 创建私有目录；并发下 mkdir 可能报 EEXIST（另一个写者先创建）。绝不能只吞 EEXIST：
 * 必须重新 lstat 确认目标确实是真实目录，符号链接/非目录立即抛稳定存储错误（不 chmod 目标）。
 * 创建后立即被移除的极端竞态最多重试 3 次，仍消失则 fail-closed。
 * @param {string} target
 * @returns {Promise<import("node:fs").Stats>}
 */
async function mkdirPrivateDirVerified(target) {
  /** @type {ArtifactsStorageError | null} */
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await mkdir(target, { mode: PRIVATE_DIR_MODE });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      // 另一个并发者先创建了：落到下面重新 lstat 验证，不绕过符号链接/类型检查。
    }
    const info = await lstatOrNull(target);
    if (info === null) {
      lastError = new ArtifactsStorageError(
        "artifacts-storage-not-directory",
        `private storage directory disappeared during creation: ${target}`,
      );
      continue;
    }
    assertRealDirInfo(target, info);
    return info;
  }
  throw (
    lastError ??
    new ArtifactsStorageError(
      "artifacts-storage-not-directory",
      `private storage directory could not be created: ${target}`,
    )
  );
}

/**
 * 通过已打开的 fd 改权限：O_NOFOLLOW 保证即使检查后被换成符号链接也绝不 chmod 链接目标。
 * 打开后按 fd 复查类型（文件还要复查 nlink === 1）才 fchmod。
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
      throw new ArtifactsStorageError(
        "artifacts-storage-symlink",
        `refusing symlinked private storage ${kind}: ${target}`,
      );
    }
    if (kind === "dir" && errorCode(error) === "ENOTDIR") {
      throw new ArtifactsStorageError(
        "artifacts-storage-not-directory",
        `private storage directory is not a directory: ${target}`,
      );
    }
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (kind === "dir") {
      if (!info.isDirectory()) {
        throw new ArtifactsStorageError(
          "artifacts-storage-not-directory",
          `private storage directory is not a directory: ${target}`,
        );
      }
    } else {
      if (!info.isFile()) {
        throw new ArtifactsStorageError(
          "artifacts-storage-not-file",
          `private storage file is not a regular file: ${target}`,
        );
      }
      if (info.nlink !== 1) {
        throw new ArtifactsStorageError(
          "artifacts-storage-hardlink",
          `refusing hard-linked private storage file: ${target}`,
        );
      }
    }
    await handle.chmod(mode);
  } finally {
    await handle.close();
  }
}

/**
 * 校验 root 到 dir 的每个既有路径段：符号链接或非目录一律拒绝（fail-closed）。
 * root 以上的公共路径不在范围内（root 自身可能经 dataRoot 的符号链接到达，但 root 本身
 * 与 root 内每一段必须是真实目录）。缺失返回 false，不创建任何目录。
 * @param {string} root
 * @param {string} dir
 * @returns {Promise<boolean>}
 */
async function inspectDirPath(root, dir) {
  const rel = assertContained(root, dir);
  const parts = rel === "" ? [] : rel.split(sep);
  let current = root;
  for (let index = 0; index <= parts.length; index += 1) {
    if (index > 0) current = join(current, parts[index - 1]);
    const info = await lstatOrNull(current);
    if (info === null) return false;
    assertRealDirInfo(current, info);
  }
  return true;
}

/**
 * 确保插件私有根存在并收紧为 0700；公共 dataRoot（根的父目录）缺失时按默认权限创建，
 * 存在的公共目录绝不 chmod。
 * @param {string} rootAbs
 * @returns {Promise<void>}
 */
async function ensureRootDir(rootAbs) {
  const rootInfo = await lstatOrNull(rootAbs);
  if (rootInfo === null) {
    // dataRoot 属于宿主：缺失时让 mkdir 走默认权限，不套用 0700。
    await mkdir(dirname(rootAbs), { recursive: true });
    await mkdirPrivateDirVerified(rootAbs);
  } else {
    assertRealDirInfo(rootAbs, rootInfo);
  }
  await chmodNoFollow(rootAbs, PRIVATE_DIR_MODE, "dir");
}

/**
 * 在已经验证过的私有根内逐段创建并收紧目录为 0700。
 * @param {string} rootAbs
 * @param {string} dirAbs
 * @returns {Promise<void>}
 */
async function ensurePrivateDir(rootAbs, dirAbs) {
  const rel = assertContained(rootAbs, dirAbs);
  await ensureRootDir(rootAbs);
  if (rel === "") return;
  let current = rootAbs;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    const info = await lstatOrNull(current);
    if (info === null) await mkdirPrivateDirVerified(current);
    else assertRealDirInfo(current, info);
    await chmodNoFollow(current, PRIVATE_DIR_MODE, "dir");
  }
}

/**
 * 确保 `<dataRoot>/<area>/<relDir>` 存在且为 0700（逐段拒绝符号链接/非目录）。
 * root 缺失时创建；公共 dataRoot 缺失时按默认权限创建，存在时绝不 chmod。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} area
 * @param {string} [relDir]
 * @returns {Promise<void>}
 */
export async function ensurePrivateAreaDir(dataRoot, area, relDir = "") {
  const rootAbs = areaRoot(dataRoot, area);
  const { targetAbs } = resolveInside(rootAbs, relDir);
  await ensurePrivateDir(rootAbs, targetAbs);
}

/**
 * 非创建型目录读守卫：逐段 lstat，返回目录是否存在；越界/符号链接/非目录抛稳定存储错误。
 * 不创建目录、不改权限、不跟随符号链接。root 缺失或任一目录段缺失返回 false。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} area
 * @param {string} [relDir]
 * @returns {Promise<boolean>}
 */
export async function assertPrivateAreaDir(dataRoot, area, relDir = "") {
  const rootAbs = areaRoot(dataRoot, area);
  const { targetAbs } = resolveInside(rootAbs, relDir);
  return inspectDirPath(rootAbs, targetAbs);
}

/**
 * 受守卫的目录枚举：先通过非创建型目录守卫；缺失返回 []；符号链接/越界/非目录抛稳定错误。
 * 返回 Dirent（调用方仍应逐项 lstat/守卫，避免枚举后被替换）。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} area
 * @param {string} [relDir]
 * @returns {Promise<import("node:fs").Dirent[]>}
 */
export async function readdirPrivateArea(dataRoot, area, relDir = "") {
  const rootAbs = areaRoot(dataRoot, area);
  const { targetAbs } = resolveInside(rootAbs, relDir);
  if (!(await inspectDirPath(rootAbs, targetAbs))) return [];
  try {
    return await readdir(targetAbs, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
}

/**
 * 校验现有文件目标：不能是符号链接、目录或其它非普通文件；不存在返回 null。
 * 写入/覆盖/原子写/独占发布时同时拒绝 nlink > 1 的硬链接（避免改到根外的同一 inode）。
 * @param {string} file
 * @param {{ rejectHardlinks?: boolean }} [options]
 * @returns {Promise<import("node:fs").Stats | null>}
 */
async function inspectFileTarget(file, options = {}) {
  const info = await lstatOrNull(file);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    throw new ArtifactsStorageError(
      "artifacts-storage-symlink",
      `refusing symlinked private storage file: ${file}`,
    );
  }
  if (!info.isFile()) {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
  if (options.rejectHardlinks === true && info.nlink > 1) {
    throw new ArtifactsStorageError(
      "artifacts-storage-hardlink",
      `refusing hard-linked private storage file: ${file}`,
    );
  }
  return info;
}

/**
 * 受守卫的二进制读取：缺失或目录缺失返回 null；符号链接/越界/非普通文件抛稳定存储错误。
 * 用 O_NOFOLLOW 打开并按 fd 复查类型，检查后被换成符号链接也不会跟随目标。
 * 硬链接只读允许（不改 inode 内容或权限），与写入拒绝的分工一致。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} area
 * @param {string} relFile
 * @returns {Promise<Buffer | null>}
 */
export async function readPrivateAreaFileBytes(dataRoot, area, relFile) {
  const rootAbs = areaRoot(dataRoot, area);
  const { targetAbs, rel } = resolveInside(rootAbs, relFile);
  if (rel === "") {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  if (!(await inspectDirPath(rootAbs, dirname(targetAbs)))) return null;
  // 跨平台预打开检查最终组件：Windows 没有 O_NOFOLLOW，必须先在 lstat 层面拒绝 symlink/非普通文件。
  // 读/stat 不改 inode，硬链接允许。
  if ((await inspectFileTarget(targetAbs)) === null) return null;
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(targetAbs, flags);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    if (errorCode(error) === "ELOOP") {
      throw new ArtifactsStorageError(
        "artifacts-storage-symlink",
        `refusing symlinked private storage file: ${targetAbs}`,
      );
    }
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new ArtifactsStorageError(
        "artifacts-storage-not-file",
        `private storage file is not a regular file: ${targetAbs}`,
      );
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/**
 * 受守卫的 stat：缺失或目录缺失返回 null；符号链接/越界/非普通文件抛稳定存储错误。
 * 读取不改 inode，硬链接允许。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} area
 * @param {string} relFile
 * @returns {Promise<import("node:fs").Stats | null>}
 */
export async function statPrivateAreaFile(dataRoot, area, relFile) {
  const rootAbs = areaRoot(dataRoot, area);
  const { targetAbs, rel } = resolveInside(rootAbs, relFile);
  if (rel === "") {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  if (!(await inspectDirPath(rootAbs, dirname(targetAbs)))) return null;
  // 跨平台预打开检查最终组件（同 readPrivateAreaFileBytes）：不依赖 Windows 不支持 O_NOFOLLOW。
  if ((await inspectFileTarget(targetAbs)) === null) return null;
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(targetAbs, flags);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    if (errorCode(error) === "ELOOP") {
      throw new ArtifactsStorageError(
        "artifacts-storage-symlink",
        `refusing symlinked private storage file: ${targetAbs}`,
      );
    }
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new ArtifactsStorageError(
        "artifacts-storage-not-file",
        `private storage file is not a regular file: ${targetAbs}`,
      );
    }
    return info;
  } finally {
    await handle.close();
  }
}

/**
 * 在私有根内 lstat 一个目录项（不跟随目标本身）；父目录链逐段守卫，缺失返回 null。
 * 符号链接会作为 Stats 返回（调用方决定 fail-closed 还是跳过）；越界/父目录符号链接抛错。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} area
 * @param {string} relEntry
 * @returns {Promise<import("node:fs").Stats | null>}
 */
export async function lstatPrivateAreaEntry(dataRoot, area, relEntry) {
  const rootAbs = areaRoot(dataRoot, area);
  const { targetAbs, rel } = resolveInside(rootAbs, relEntry);
  if (rel === "") {
    const info = await lstatOrNull(rootAbs);
    if (info === null) return null;
    assertRealDirInfo(rootAbs, info);
    return info;
  }
  if (!(await inspectDirPath(rootAbs, dirname(targetAbs)))) return null;
  return lstatOrNull(targetAbs);
}

/**
 * 写前复查父目录与目标文件：父目录逐段收紧为 0700，目标拒绝符号链接 / 非普通文件 / 硬链接。
 * @param {string} rootAbs
 * @param {string} targetAbs
 * @returns {Promise<import("node:fs").Stats | null>}
 */
async function preparePrivateFileTarget(rootAbs, targetAbs) {
  const rel = assertContained(rootAbs, targetAbs);
  if (rel === "") {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  await ensurePrivateDir(rootAbs, dirname(targetAbs));
  return inspectFileTarget(targetAbs, { rejectHardlinks: true });
}

/**
 * 原子写插件私有文件：父目录 0700，文件最终 0600（新建/覆盖写都适用）。
 * 现有符号链接、非普通文件、nlink > 1 的硬链接都拒绝（不改动目标/外部 inode）。
 * canonical fs-atomic 的临时文件按 umask 短暂创建、chmod 后再 rename；插件根 0700 保护它。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} area
 * @param {string} relFile
 * @param {string | Uint8Array} data
 * @returns {Promise<void>}
 */
export async function writePrivateAreaFileAtomic(dataRoot, area, relFile, data) {
  const rootAbs = areaRoot(dataRoot, area);
  const { targetAbs, rel } = resolveInside(rootAbs, relFile);
  if (rel === "") {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  await preparePrivateFileTarget(rootAbs, targetAbs);
  await writeFileAtomic(targetAbs, data, { mode: PRIVATE_FILE_MODE });
}

/**
 * 插件私有 JSON 的原子写（父目录 0700、文件 0600）。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} area
 * @param {string} relFile
 * @param {unknown} value
 * @returns {Promise<void>}
 */
export async function writePrivateAreaJsonAtomic(dataRoot, area, relFile, value) {
  const rootAbs = areaRoot(dataRoot, area);
  const { targetAbs, rel } = resolveInside(rootAbs, relFile);
  if (rel === "") {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  await preparePrivateFileTarget(rootAbs, targetAbs);
  await writeJsonAtomic(targetAbs, value, { mode: PRIVATE_FILE_MODE });
}

/**
 * 只清理本次独占创建且仍是普通非硬链接的占位文件；不跟随符号链接、不删别人的目录/链接。
 * @param {string} file
 * @returns {Promise<void>}
 */
async function removeOwnClaim(file) {
  try {
    const info = await lstatOrNull(file);
    if (info === null || info.isSymbolicLink() || !info.isFile() || info.nlink > 1) return;
    await unlink(file);
  } catch {
    // 清理失败不掩盖原始错误；残留占位可由后续分发/扫描识别。
  }
}

/**
 * 独占发布一个私有版本文件：O_CREAT|O_EXCL|O_NOFOLLOW 占住名字（空占位、fchmod 0600），
 * 再用 canonical writeFileAtomic 写同目录唯一临时文件（chmod 0600 后 rename）覆盖占位。
 * 目标已存在时保留 EEXIST（调用方重算版本号）；符号链接/非普通文件/硬链接在打开前 fail-closed。
 * 读者要么看到占位（meta 尚未声明该版本），要么看到完整字节。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} area
 * @param {string} relFile
 * @param {Buffer} data
 * @returns {Promise<void>}
 */
export async function publishPrivateAreaFileExclusive(dataRoot, area, relFile, data) {
  const rootAbs = areaRoot(dataRoot, area);
  const { targetAbs, rel } = resolveInside(rootAbs, relFile);
  if (rel === "") {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  await preparePrivateFileTarget(rootAbs, targetAbs);
  const flags =
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(targetAbs, flags, PRIVATE_FILE_MODE);
  } catch (error) {
    if (errorCode(error) === "ELOOP") {
      throw new ArtifactsStorageError(
        "artifacts-storage-symlink",
        `refusing symlinked private storage file: ${targetAbs}`,
      );
    }
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new ArtifactsStorageError(
        "artifacts-storage-not-file",
        `private storage file is not a regular file: ${targetAbs}`,
      );
    }
    if (info.nlink > 1) {
      throw new ArtifactsStorageError(
        "artifacts-storage-hardlink",
        `refusing hard-linked private storage file: ${targetAbs}`,
      );
    }
    if (process.platform !== "win32") await handle.chmod(PRIVATE_FILE_MODE);
  } catch (error) {
    await handle.close().catch(() => {});
    await removeOwnClaim(targetAbs);
    throw error;
  }
  await handle.close();
  try {
    await writeFileAtomic(targetAbs, data, { mode: PRIVATE_FILE_MODE });
  } catch (error) {
    await removeOwnClaim(targetAbs);
    throw error;
  }
}

/**
 * 移动两个插件私有区域之间的目录项（remove / restore）：源必须是真实目录、目标必须不存在。
 * 源父目录逐段守卫；目标父目录 ensure 0700（可创建目标根）；任一端是符号链接/非目录、
 * 目标已存在（包括符号链接）都 fail-closed，绝不覆盖活工件或外部路径。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} fromArea
 * @param {string} fromRel
 * @param {"artifacts" | "trash"} toArea
 * @param {string} toRel
 * @returns {Promise<void>}
 */
export async function movePrivateAreaEntry(dataRoot, fromArea, fromRel, toArea, toRel) {
  const fromRoot = areaRoot(dataRoot, fromArea);
  const toRoot = areaRoot(dataRoot, toArea);
  const from = resolveInside(fromRoot, fromRel);
  const to = resolveInside(toRoot, toRel);
  if (from.rel === "" || to.rel === "") {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-directory",
      "private storage move target is the root itself",
    );
  }
  if (!(await inspectDirPath(fromRoot, dirname(from.targetAbs)))) {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-directory",
      `private storage source directory is missing: ${dirname(from.targetAbs)}`,
    );
  }
  const sourceInfo = await lstatOrNull(from.targetAbs);
  if (sourceInfo === null) {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-directory",
      `private storage source is missing: ${from.targetAbs}`,
    );
  }
  assertRealDirInfo(from.targetAbs, sourceInfo);
  await ensurePrivateDir(toRoot, dirname(to.targetAbs));
  const destinationInfo = await lstatOrNull(to.targetAbs);
  if (destinationInfo !== null) {
    if (destinationInfo.isSymbolicLink()) {
      throw new ArtifactsStorageError(
        "artifacts-storage-symlink",
        `refusing symlinked private storage target: ${to.targetAbs}`,
      );
    }
    throw new ArtifactsStorageError(
      "artifacts-storage-target-exists",
      `private storage target already exists: ${to.targetAbs}`,
    );
  }
  await rename(from.targetAbs, to.targetAbs);
}

/**
 * 不跟随符号链接地递归删除目录内容（内部符号链接只 unlink 链接本身，绝不进入目标）。
 * @param {string} dirAbs
 * @returns {Promise<void>}
 */
async function removeTreeNoFollow(dirAbs) {
  const entries = await readdir(dirAbs, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dirAbs, entry.name);
    const info = await lstatOrNull(full);
    if (info === null) continue;
    if (info.isSymbolicLink()) {
      await unlink(full).catch((error) => {
        if (errorCode(error) !== "ENOENT") throw error;
      });
      continue;
    }
    if (info.isDirectory()) {
      await removeTreeNoFollow(full);
      continue;
    }
    await unlink(full).catch((error) => {
      if (errorCode(error) !== "ENOENT") throw error;
    });
  }
  await rmdir(dirAbs);
}

/**
 * 删除插件私有区域内的一个条目（普通文件或目录）：目标本身是符号链接时 fail-closed
 * （不删链接目标，也不把链接当目录进入）；目录内部符号链接只 unlink 链接本身（不跟随）。
 * 缺父目录或目标缺失返回 false；越界/父目录符号链接抛稳定存储错误。
 * @param {string} dataRoot
 * @param {"artifacts" | "trash"} area
 * @param {string} relEntry
 * @returns {Promise<boolean>}
 */
export async function removePrivateAreaEntry(dataRoot, area, relEntry) {
  const rootAbs = areaRoot(dataRoot, area);
  const { targetAbs, rel } = resolveInside(rootAbs, relEntry);
  if (rel === "") {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-file",
      "private storage entry path is the root itself",
    );
  }
  if (!(await inspectDirPath(rootAbs, dirname(targetAbs)))) return false;
  const info = await lstatOrNull(targetAbs);
  if (info === null) return false;
  if (info.isSymbolicLink()) {
    throw new ArtifactsStorageError(
      "artifacts-storage-symlink",
      `refusing symlinked private storage entry: ${targetAbs}`,
    );
  }
  if (info.isDirectory()) {
    await removeTreeNoFollow(targetAbs);
    return true;
  }
  if (!info.isFile()) {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-file",
      `private storage entry is not a regular file or directory: ${targetAbs}`,
    );
  }
  await unlink(targetAbs);
  return true;
}

/**
 * artifacts/ 内文件名是否属于已知私有文件（含其可识别的原子写临时残留：
 * isTempSibling 且前缀是 meta.json、notes.json 或 vN.<ext>）。未知条目不属于迁移范围。
 * @param {string} name
 * @returns {boolean}
 */
function isKnownArtifactFileName(name) {
  if (name === "meta.json" || name === "notes.json") return true;
  if (VERSION_FILE_NAME.test(name)) return true;
  if (!isTempSibling(name)) return false;
  if (name.startsWith("meta.json.") || name.startsWith("notes.json.")) return true;
  return /^v\d+\.[a-z0-9]{1,8}\./u.test(name);
}

/**
 * 只收紧单个已知私有文件：符号链接/非普通文件 fail-closed（不跟随、不改目标）；
 * 硬链接跳过（chmod inode 会误伤插件目录外的同一 inode）。只改权限，不改内容。
 * @param {string} file
 * @returns {Promise<void>}
 */
async function tightenKnownFile(file) {
  const info = await lstatOrNull(file);
  if (info === null) return;
  if (info.isSymbolicLink()) {
    throw new ArtifactsStorageError(
      "artifacts-storage-symlink",
      `refusing symlinked private storage file: ${file}`,
    );
  }
  if (!info.isFile()) {
    throw new ArtifactsStorageError(
      "artifacts-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
  if (info.nlink > 1) return;
  await chmodNoFollow(file, PRIVATE_FILE_MODE, "file");
}

/**
 * 收紧一个已知 artifact/trash 条目目录：目录本身 0700，其内已知文件/临时残留 0600。
 * 未知子项（包括未知符号链接/子目录）不触碰、不递归、不跟随；已知路径类型不对 fail-closed。
 * @param {string} dirAbs
 * @returns {Promise<void>}
 */
async function tightenKnownEntryDir(dirAbs) {
  for (const entry of await readdir(dirAbs, { withFileTypes: true })) {
    if (!isKnownArtifactFileName(entry.name)) continue;
    await tightenKnownFile(join(dirAbs, entry.name));
  }
}

/**
 * 目录里是否存在已知插件文件布局：只看直接子项名字并 lstat 至少一个
 * meta.json / notes.json / vN.<ext> / 可识别临时残留。不读内容、不读 JSON；
 * 已知名字的子项是 symlink/非普通文件时仍返回 true，由 tightenKnownEntryDir fail-closed。
 * 目录读取遇 EACCES/EPERM 时无法判定布局，返回 null（调用方告警跳过，不中断后续条目）；
 * 其它读取错误照常抛出（initialize fail-closed）。
 * @param {string} dirAbs
 * @returns {Promise<boolean | null>}
 */
async function hasKnownArtifactLayout(dirAbs) {
  /** @type {import("node:fs").Dirent[]} */
  let entries;
  try {
    entries = await readdir(dirAbs, { withFileTypes: true });
  } catch (error) {
    const code = errorCode(error);
    if (code === "EACCES" || code === "EPERM") return null;
    throw error;
  }
  for (const entry of entries) {
    if (!isKnownArtifactFileName(entry.name)) continue;
    const info = await lstatOrNull(join(dirAbs, entry.name));
    if (info !== null) return true;
  }
  return false;
}

/**
 * 跳过未知顶层项时告警；logger 同步抛错/异步 reject 不能把跳过变成初始化失败。
 * @param {{ warn?: (message: string) => unknown } | undefined} logger
 * @param {string} message
 * @returns {Promise<void>}
 */
async function warnSkipped(logger, message) {
  try {
    await logger?.warn?.(message);
  } catch {
    // 日志钩子失败不影响迁移。
  }
}

/**
 * 收紧可识别的顶层条目：安全单段名字 + 真实目录 + 至少一个已知插件文件布局，
 * 才认为它是 artifact/trash 条目并收紧为 0700、收紧其中已知文件。
 * 无已知布局的目录、顶层普通文件、顶层 symlink、特殊文件一律视为未知：
 * 告警/跳过，不 chmod、不递归、不跟随、不抛错（不使初始化 false）。
 * 目录自身不可读（readdir EACCES/EPERM）同样无法判定布局：告警跳过、不影响后续条目；
 * 其它严重 readdir 错误保留 fail-closed。
 * @param {string} dirAbs
 * @param {{ warn?: (message: string) => unknown } | undefined} logger
 * @returns {Promise<void>}
 */
async function tightenAreaEntries(dirAbs, logger) {
  for (const entry of await readdir(dirAbs, { withFileTypes: true })) {
    const name = String(entry.name);
    if (!isSafeEntryName(name)) continue;
    const full = join(dirAbs, name);
    const info = await lstatOrNull(full);
    if (info === null) continue;
    if (info.isSymbolicLink() || !info.isDirectory()) {
      await warnSkipped(logger, `[artifacts] skipping unknown top-level entry: ${name}`);
      continue;
    }
    const layout = await hasKnownArtifactLayout(full);
    if (layout === null) {
      await warnSkipped(logger, `[artifacts] skipping unreadable top-level entry: ${name}`);
      continue;
    }
    if (!layout) {
      await warnSkipped(logger, `[artifacts] skipping unknown artifact layout: ${name}`);
      continue;
    }
    await chmodNoFollow(full, PRIVATE_DIR_MODE, "dir");
    await tightenKnownEntryDir(full);
  }
}

/**
 * 激活/初始化时收紧 artifacts 私有存储：`<dataRoot>/artifacts` 缺失则创建、存在则收紧为 0700；
 * `<dataRoot>/artifacts-trash` 仅在已存在时收紧为 0700（不主动创建）；
 * 已知 artifact/trash 条目目录（安全单段 id 形状、真实目录且含已知插件文件布局；
 * trashKey 的 .base36 后缀兼容）0700；
 * 其中的 meta.json、notes.json、vN.<ext> 与可识别 isTempSibling 残留 0600。
 * 只改权限、不改内容；未知顶层（无已知布局的目录、普通文件、symlink、特殊文件）/
 * 不可读目录（EACCES/EPERM）/未知子项/未知符号链接不 chmod、不递归、不跟随，只告警/跳过；
 * 已识别条目内的已知路径若是符号链接/非普通文件则 fail-closed（返回 false 并 warn，安全前缀可能已收紧）；
 * 硬链接跳过。
 * 失败只记录 warn 并返回 false：绝不抛出未处理 rejection，也不阻断 ArtifactsService 启动。
 * @param {string} dataRoot
 * @param {{ warn?: (message: string) => unknown }} [logger]
 * @returns {Promise<boolean>}
 */
export async function initializePrivateStorage(dataRoot, logger = console) {
  try {
    await ensurePrivateAreaDir(dataRoot, "artifacts");
    await tightenAreaEntries(areaRoot(dataRoot, "artifacts"), logger);
    const trashRoot = areaRoot(dataRoot, "trash");
    const trashInfo = await lstatOrNull(trashRoot);
    if (trashInfo !== null) {
      assertRealDirInfo(trashRoot, trashInfo);
      await chmodNoFollow(trashRoot, PRIVATE_DIR_MODE, "dir");
      await tightenAreaEntries(trashRoot, logger);
    }
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      // await 同时覆盖同步抛错与返回 rejected Promise 的 logger.warn。
      await logger?.warn?.(`[artifacts] unable to harden private storage: ${message}`);
    } catch {
      // 日志钩子自身失败也不能变成未处理的 rejection；初始化失败仍由返回值 false 表示。
    }
    return false;
  }
}
