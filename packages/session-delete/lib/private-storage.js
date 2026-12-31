// @ts-check
// session-delete 的私有存储守卫（异步 API）：只作用于 <dataRoot>/session-trash 私有根及其内
// 已知插件元数据；绝不 chmod 公共 dataRoot、sessions/、storages/、其它插件或外部 inode。
// 目录 0700、插件自有元数据文件 0600；每段 lstat 拒绝符号链接/非目录/越界；写入/追加/原子写
// 拒绝符号链接/非普通文件/硬链接（读硬链接允许，不改 inode）；删除/搬移不跟随目标符号链接，
// 目录内部符号链接只 unlink 链接自身、不进入目标。回收站条目的 data/ 子树是移入的原始会话
// 文件：只作为不透明目录搬移，不 chmod、不递归、不读内容。已知路径不安全时写入口 fail-closed；
// 启动初始化只 warn 并返回 false（logger 同步/异步异常也不会产生未处理 rejection），不阻断
// 注册/启动对账；每次读写仍逐次守卫，不依赖初始化完成。
//
// 路径守卫是路径级的（lstat/open O_NOFOLLOW 逐次复查）：不防同一用户进程在 lstat 与
// open/unlink/rename/readdir 之间恶意替换父目录的竞态；0700 私有根是抵御其它用户的边界。
import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

import { isTempSibling, writeJsonAtomic } from "./fs-atomic.js";
import { trashRoot } from "./paths.js";

/** 插件私有目录权限位（仅 <dataRoot>/session-trash 目录树）。 */
const PRIVATE_DIR_MODE = 0o700;

/** 插件私有元数据文件权限位（回收站 meta、回执、偏好、journal、审计日志、旧历史）。 */
const PRIVATE_FILE_MODE = 0o600;

/** session-trash 根下由插件管理的特殊目录（不是回收站条目）。 */
const SPECIAL_DIRS = new Set(["journal", "receipts", ".history"]);

/** 回收站条目目录名：与 trash.js 的 requireEntryId 同口径的单段安全 id。 */
const ENTRY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** 回收站条目 meta.json 的插件标记；trash.js 从本模块导入，单一来源。 */
export const TRASH_PLUGIN = "@kangyishuai/dsh-session-delete";

/** 私有存储路径不安全（符号链接、越界、不安全根、目标类型不对或硬链接）时抛出。 */
export class SessionDeleteStorageError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "SessionDeleteStorageError";
    this.code = code;
  }
}

/** @param {unknown} error @returns {string} */
function errorCode(error) {
  const record = /** @type {{ code?: unknown } | null | undefined} */ (error);
  return typeof record?.code === "string" ? record.code : "";
}

/**
 * 路径的规范形式：存在时用 realpath；缺失时取最近存在祖先的 realpath 再拼剩余后缀。
 * 只有 ENOENT/ENOTDIR 表示该段不存在；其它错误照常抛出。
 * @param {string} target
 * @returns {Promise<string>}
 */
async function canonicalPathOf(target) {
  const abs = resolve(target);
  /** @type {string[]} */
  let suffix = [];
  let current = abs;
  for (;;) {
    try {
      const real = await realpath(current);
      return suffix.length > 0 ? resolve(real, ...suffix) : real;
    } catch (error) {
      const code = errorCode(error);
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      const parent = dirname(current);
      if (parent === current) return abs;
      suffix = [basename(current), ...suffix];
      current = parent;
    }
  }
}

/**
 * 危险根全集：文件系统根、用户 home 与其直接父目录、/home；每个候选同时收集 lexical 与
 * canonical（realpath）形式，覆盖 HOME 位于符号链接路径（如 /tmp→/private/tmp）及别名。
 * @param {string} [home] 测试可注入（生产用 homedir()）
 * @returns {Promise<Set<string>>}
 */
async function dangerousRootPaths(home = homedir()) {
  const lexicalHome = resolve(home);
  const lexicalParent = dirname(lexicalHome);
  const canonicalHome = await canonicalPathOf(lexicalHome);
  const canonicalParent = dirname(canonicalHome);
  const raw = [
    parse(lexicalHome).root,
    lexicalHome,
    lexicalParent,
    canonicalHome,
    canonicalParent,
    resolve("/home"),
  ];
  /** @type {Set<string>} */
  const out = new Set();
  for (const candidate of raw) {
    const abs = resolve(candidate);
    out.add(abs);
    out.add(await canonicalPathOf(abs));
  }
  return out;
}

/**
 * 路径是否是所在文件系统/盘符的根：用当前平台 path（或注入 path 实现供跨平台单测）解析后
 * 与 parse(...).root 比较。覆盖任意 Windows 盘符根（home 在 C: 而 dataRoot 为 D:\ 等情况）。
 * @param {string} target
 * @param {{ resolve: (...parts: string[]) => string, parse: (path: string) => { root: string } }} [pathApi]
 * @returns {boolean}
 */
export function isFilesystemRootPath(target, pathApi = { resolve, parse }) {
  const abs = pathApi.resolve(target);
  return abs === pathApi.parse(abs).root;
}

/**
 * 拒绝把文件系统根、用户 home 或其直接父目录（如 /home、/Users）当作 dataRoot。
 * dataRoot 的 lexical 与 canonical（含缺失时最近存在祖先 + 后缀）都要与危险根全集比较，
 * 任何一对相等都拒绝；此外每个候选自身若等于其所在文件系统/盘符根也拒绝（任意盘符）。
 * @param {string} abs 已 resolve 的 dataRoot
 * @param {Set<string>} dangerous 危险根 lexical+canonical 全集
 * @returns {Promise<void>}
 */
async function assertSafeDataRootPath(abs, dangerous) {
  const candidates = new Set([abs, await canonicalPathOf(abs)]);
  for (const candidate of candidates) {
    if (dangerous.has(candidate) || isFilesystemRootPath(candidate)) {
      throw new SessionDeleteStorageError(
        "session-delete/storage-unsafe-root",
        `refusing unsafe session-trash data root: ${abs}`,
      );
    }
  }
}

/**
 * 校验 dataRoot 不危险，返回解析后的绝对路径。dataRoot 可以是共享根或符号链接路径
 * （只做私有边界的 session-trash 子目录）；lexical 与 canonical（realpath，缺失时取
 * 最近存在祖先 realpath + 剩余后缀）两套都与 home/home 父目录/文件系统根比较。
 * @param {unknown} dataRoot
 * @returns {Promise<string>}
 */
async function safeDataRoot(dataRoot) {
  if (typeof dataRoot !== "string" || dataRoot.trim() === "") {
    throw new SessionDeleteStorageError(
      "session-delete/storage-unsafe-root",
      "session-trash data root must be a non-empty path",
    );
  }
  const abs = resolve(dataRoot.trim());
  await assertSafeDataRootPath(abs, await dangerousRootPaths());
  return abs;
}

/**
 * lstat 的可空包装：只有 ENOENT 返回 null，其它错误照常抛出。
 * @param {string} target
 * @param {(target: string) => Promise<import("node:fs").Stats | null>} [read]
 * @returns {Promise<import("node:fs").Stats | null>}
 */
async function lstatOrNull(target, read = lstat) {
  try {
    return await read(target);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

/**
 * 校验 target 在私有根 root 内（含 root 本身），返回相对路径。
 * @param {string} root 已 resolve 的私有根（<dataRoot>/session-trash）
 * @param {string} target 已 resolve 的目标路径
 * @returns {string}
 */
function assertContained(root, target) {
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-outside-root",
      `private storage path escapes session-trash: ${target}`,
    );
  }
  return rel;
}

/**
 * lstat 结果必须是真实目录（符号链接/非目录 fail-closed）。
 * @param {string} target
 * @param {import("node:fs").Stats} info
 * @returns {void}
 */
function assertRealDirInfo(target, info) {
  if (info.isSymbolicLink()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-symlink",
      `refusing symlinked private storage directory: ${target}`,
    );
  }
  if (!info.isDirectory()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-directory",
      `private storage directory is not a directory: ${target}`,
    );
  }
}

/**
 * 通过已打开的 fd 改权限：O_NOFOLLOW 保证检查后被换成符号链接也绝不 chmod 链接目标。
 * 打开后按 fd 复查类型（文件还要复查 nlink === 1）再 fchmod。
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
    const code = errorCode(error);
    if (code === "ELOOP") {
      throw new SessionDeleteStorageError(
        "session-delete/storage-symlink",
        `refusing symlinked private storage ${kind}: ${target}`,
      );
    }
    if (kind === "dir" && (code === "ENOTDIR" || code === "EISDIR")) {
      throw new SessionDeleteStorageError(
        "session-delete/storage-not-directory",
        `private storage directory is not a directory: ${target}`,
      );
    }
    if (code === "ENOENT") return;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (kind === "dir") {
      if (!info.isDirectory()) {
        throw new SessionDeleteStorageError(
          "session-delete/storage-not-directory",
          `private storage directory is not a directory: ${target}`,
        );
      }
    } else {
      if (!info.isFile()) {
        throw new SessionDeleteStorageError(
          "session-delete/storage-not-file",
          `private storage file is not a regular file: ${target}`,
        );
      }
      if (info.nlink !== 1) {
        throw new SessionDeleteStorageError(
          "session-delete/storage-hardlink",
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
 * 创建一个私有目录段并重新 lstat 确认：并发下 mkdir 可能报 EEXIST（另一个写者先创建）。
 * 绝不能只吞 EEXIST：必须重新确认目标确实是真实目录，符号链接/非目录立即抛稳定存储错误
 * （不 chmod 外部目标）。创建后立即被移除的极端竞态最多重试 3 次，仍消失则 fail-closed。
 * @param {string} target
 * @param {(target: string) => Promise<import("node:fs").Stats | null>} readLstat
 * @returns {Promise<import("node:fs").Stats>}
 */
async function mkdirPrivateDirVerified(target, readLstat) {
  /** @type {SessionDeleteStorageError | null} */
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await mkdir(target, { mode: PRIVATE_DIR_MODE });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      // 另一个并发者先创建了：落到下面重新 lstat 验证，不绕过符号链接/类型检查。
    }
    const info = await lstatOrNull(target, readLstat);
    if (info === null) {
      lastError = new SessionDeleteStorageError(
        "session-delete/storage-not-directory",
        `private storage directory disappeared during creation: ${target}`,
      );
      continue;
    }
    assertRealDirInfo(target, info);
    return info;
  }
  throw (
    lastError ??
    new SessionDeleteStorageError(
      "session-delete/storage-not-directory",
      `private storage directory could not be created: ${target}`,
    )
  );
}

/**
 * 创建并收紧插件私有目录为 0700（root 本身或 root 内任意深度的目录）。
 * 从 root 到目标逐段 lstat：符号链接 / 非目录 fail-closed；缺失段以 0700 创建并显式收紧。
 * 公共 dataRoot（root 的父目录）缺失时按默认权限创建，存在的公共目录绝不 chmod。
 * @param {string} dataRootAbs 已校验安全的 dataRoot 绝对路径
 * @param {string} dirAbs 已 resolve 的绝对路径，必须在 session-trash 内
 * @param {(target: string) => Promise<import("node:fs").Stats | null>} [readLstat]
 * @returns {Promise<void>}
 */
async function ensurePrivateDirAt(dataRootAbs, dirAbs, readLstat = lstat) {
  const rootAbs = resolve(trashRoot(dataRootAbs));
  const rel = assertContained(rootAbs, resolve(dirAbs));
  const rootInfo = await lstatOrNull(rootAbs, readLstat);
  if (rootInfo === null) {
    // dataRoot 的父目录属于宿主：缺失时让 mkdir 走默认权限，绝不套用 0700。
    await mkdir(dirname(rootAbs), { recursive: true });
    await mkdirPrivateDirVerified(rootAbs, readLstat);
  } else {
    assertRealDirInfo(rootAbs, rootInfo);
  }
  await chmodNoFollow(rootAbs, PRIVATE_DIR_MODE, "dir");
  if (rel === "") return;
  let current = rootAbs;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    const info = await lstatOrNull(current, readLstat);
    if (info === null) await mkdirPrivateDirVerified(current, readLstat);
    else assertRealDirInfo(current, info);
    await chmodNoFollow(current, PRIVATE_DIR_MODE, "dir");
  }
}

/**
 * 非创建型目录守卫（不 chmod、不跟随）：逐段 lstat。
 * root 缺失或任一目录段缺失返回 false；越界/符号链接/非目录抛稳定存储错误。
 * @param {string} dataRootAbs 已校验安全的 dataRoot 绝对路径
 * @param {string} dirAbs 已 resolve 的绝对路径
 * @returns {Promise<boolean>}
 */
async function assertPrivateDirAt(dataRootAbs, dirAbs) {
  const rootAbs = resolve(trashRoot(dataRootAbs));
  const rel = assertContained(rootAbs, resolve(dirAbs));
  const rootInfo = await lstatOrNull(rootAbs);
  if (rootInfo === null) return false;
  assertRealDirInfo(rootAbs, rootInfo);
  if (rel === "") return true;
  let current = rootAbs;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    const info = await lstatOrNull(current);
    if (info === null) return false;
    assertRealDirInfo(current, info);
  }
  return true;
}

/**
 * 确保 session-trash 内目录存在并收紧为 0700（逐段拒绝符号链接/非目录）。
 * 公共 dataRoot 缺失时以默认权限创建、绝不 chmod；dataRoot 本身可以是共享根/符号链接。
 * @param {string} dataRoot
 * @param {string} dir 必须位于 <dataRoot>/session-trash 内
 * @param {{ lstat?: (target: string) => Promise<import("node:fs").Stats | null> }} [io]
 *   仅供测试注入 lstat（生产不传）
 * @returns {Promise<void>}
 */
export async function ensurePrivateDir(dataRoot, dir, io = {}) {
  const dataRootAbs = await safeDataRoot(dataRoot);
  await ensurePrivateDirAt(dataRootAbs, resolve(dir), io.lstat ?? lstat);
}

/**
 * 非创建型目录守卫：目录缺失返回 false；越界/符号链接/非目录抛稳定存储错误。
 * @param {string} dataRoot
 * @param {string} dir
 * @returns {Promise<boolean>}
 */
export async function assertPrivateDir(dataRoot, dir) {
  const dataRootAbs = await safeDataRoot(dataRoot);
  return assertPrivateDirAt(dataRootAbs, resolve(dir));
}

/**
 * 受守卫的目录枚举：缺失返回 []；越界/符号链接/非目录抛稳定存储错误。
 * @param {string} dataRoot
 * @param {string} dir
 * @returns {Promise<import("node:fs").Dirent[]>}
 */
export async function readdirPrivate(dataRoot, dir) {
  const dataRootAbs = await safeDataRoot(dataRoot);
  const dirAbs = resolve(dir);
  if (!(await assertPrivateDirAt(dataRootAbs, dirAbs))) return [];
  return readdir(dirAbs, { withFileTypes: true });
}

/**
 * 校验现有文件目标：符号链接/非普通文件 fail-closed；可选拒绝 nlink > 1 的硬链接。
 * @param {string} fileAbs
 * @param {{ rejectHardlinks?: boolean }} [options]
 * @returns {Promise<import("node:fs").Stats | null>}
 */
async function inspectFileTarget(fileAbs, options = {}) {
  const info = await lstatOrNull(fileAbs);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-symlink",
      `refusing symlinked private storage file: ${fileAbs}`,
    );
  }
  if (!info.isFile()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      `private storage file is not a regular file: ${fileAbs}`,
    );
  }
  if (options.rejectHardlinks === true && info.nlink > 1) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-hardlink",
      `refusing hard-linked private storage file: ${fileAbs}`,
    );
  }
  return info;
}

/**
 * 打开私有文件，把 ELOOP 归一成稳定存储错误（检查后被换成符号链接的竞态也拒绝）。
 * @param {string} fileAbs
 * @param {number} flags
 * @returns {Promise<import("node:fs/promises").FileHandle>}
 */
async function openPrivateFile(fileAbs, flags) {
  try {
    return await open(fileAbs, flags, PRIVATE_FILE_MODE);
  } catch (error) {
    if (errorCode(error) === "ELOOP") {
      throw new SessionDeleteStorageError(
        "session-delete/storage-symlink",
        `refusing symlinked private storage file: ${fileAbs}`,
      );
    }
    throw error;
  }
}

/**
 * 通过 fd 复查刚打开的是普通文件且不是硬链接，再显式收紧为 0600。
 * 在写之前调用：竞态下也不会改动外部 inode 的内容或权限。
 * @param {import("node:fs/promises").FileHandle} handle
 * @param {string} fileAbs
 * @returns {Promise<void>}
 */
async function prepareOpenForWrite(handle, fileAbs) {
  const info = await handle.stat();
  if (!info.isFile()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      `private storage file is not a regular file: ${fileAbs}`,
    );
  }
  if (info.nlink > 1) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-hardlink",
      `refusing hard-linked private storage file: ${fileAbs}`,
    );
  }
  if (process.platform !== "win32") await handle.chmod(PRIVATE_FILE_MODE);
}

/**
 * 校验私有文件路径位于 session-trash 内且不是根本身，并收紧/创建父目录。
 * @param {string} dataRootAbs
 * @param {string} fileAbs
 * @returns {Promise<void>}
 */
async function preparePrivateFileParent(dataRootAbs, fileAbs) {
  const rootAbs = resolve(trashRoot(dataRootAbs));
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      "private storage file path is session-trash itself",
    );
  }
  await ensurePrivateDirAt(dataRootAbs, dirname(fileAbs));
}

/**
 * 整份覆盖写一个私有文件：父目录逐段收紧为 0700，目标以 O_NOFOLLOW + 0600 打开并显式收紧。
 * 现有符号链接、非普通文件、nlink > 1 的硬链接都拒绝（不改动目标/外部 inode）。
 * @param {string} dataRoot
 * @param {string} file 必须位于 <dataRoot>/session-trash 内
 * @param {string | Uint8Array} data
 * @param {{ encoding?: BufferEncoding }} [options]
 * @returns {Promise<void>}
 */
export async function writePrivateFile(dataRoot, file, data, options = {}) {
  const dataRootAbs = await safeDataRoot(dataRoot);
  const fileAbs = resolve(file);
  await preparePrivateFileParent(dataRootAbs, fileAbs);
  await inspectFileTarget(fileAbs, { rejectHardlinks: true });
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await openPrivateFile(fileAbs, flags);
  try {
    await prepareOpenForWrite(handle, fileAbs);
    // 先截断再写，确保覆盖写不在文件尾部留下旧内容（也不使用 O_TRUNC，避免竞态下截断外部 inode）。
    await handle.truncate(0);
    if (typeof data === "string") {
      await handle.writeFile(data, { encoding: options.encoding ?? "utf8" });
    } else {
      await handle.writeFile(data);
    }
  } finally {
    await handle.close();
  }
}

/**
 * 私有 JSON 的原子写：先守卫收紧父目录并校验目标（拒绝符号链接/非普通/硬链接），
 * 再用规范副本的 mode 选项把临时文件替换为 0600 文件。规范 fs-atomic.js 未改动。
 * @param {string} dataRoot
 * @param {string} file 必须位于 <dataRoot>/session-trash 内
 * @param {unknown} value
 * @returns {Promise<void>}
 */
export async function writePrivateJsonAtomic(dataRoot, file, value) {
  const dataRootAbs = await safeDataRoot(dataRoot);
  const fileAbs = resolve(file);
  await preparePrivateFileParent(dataRootAbs, fileAbs);
  await inspectFileTarget(fileAbs, { rejectHardlinks: true });
  await writeJsonAtomic(fileAbs, value, { mode: PRIVATE_FILE_MODE });
}

/**
 * 追加到私有文件：父目录逐段收紧为 0700，目标以 O_NOFOLLOW + O_APPEND + 0600 打开并复查
 * fd 类型/nlink。现有符号链接、非普通文件、nlink > 1 的硬链接都拒绝。
 * @param {string} dataRoot
 * @param {string} file
 * @param {string} text
 * @returns {Promise<void>}
 */
export async function appendPrivateFile(dataRoot, file, text) {
  const dataRootAbs = await safeDataRoot(dataRoot);
  const fileAbs = resolve(file);
  await preparePrivateFileParent(dataRootAbs, fileAbs);
  await inspectFileTarget(fileAbs, { rejectHardlinks: true });
  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_APPEND |
    (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await openPrivateFile(fileAbs, flags);
  try {
    await prepareOpenForWrite(handle, fileAbs);
    await handle.writeFile(text, { encoding: "utf8" });
  } finally {
    await handle.close();
  }
}

/**
 * 读一个私有文件（缺失返回 null）：逐段目录守卫 + O_NOFOLLOW 打开 + fd fstat 复核普通文件。
 * 符号链接/越界/非普通文件 fail-closed；硬链接只读允许（不改 inode、不 chmod）。
 * @param {string} dataRoot
 * @param {string} file
 * @param {BufferEncoding} [encoding]
 * @returns {Promise<string | null>}
 */
export async function readPrivateFile(dataRoot, file, encoding = "utf8") {
  const dataRootAbs = await safeDataRoot(dataRoot);
  return readPrivateFileAt(dataRootAbs, resolve(file), encoding);
}

/**
 * 已校验安全 dataRoot 的内部读取实现（初始化迁移校验 meta.json 时复用，避免重复解析危险根）。
 * @param {string} dataRootAbs
 * @param {string} fileAbs 已 resolve
 * @param {BufferEncoding} [encoding]
 * @returns {Promise<string | null>}
 */
async function readPrivateFileAt(dataRootAbs, fileAbs, encoding = "utf8") {
  const rootAbs = resolve(trashRoot(dataRootAbs));
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      "private storage file path is session-trash itself",
    );
  }
  if (!(await assertPrivateDirAt(dataRootAbs, dirname(fileAbs)))) return null;
  const info = await lstatOrNull(fileAbs);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-symlink",
      `refusing symlinked private storage file: ${fileAbs}`,
    );
  }
  if (!info.isFile()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      `private storage file is not a regular file: ${fileAbs}`,
    );
  }
  let handle;
  try {
    handle = await open(fileAbs, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT") return null;
    if (code === "ELOOP") {
      throw new SessionDeleteStorageError(
        "session-delete/storage-symlink",
        `refusing symlinked private storage file: ${fileAbs}`,
      );
    }
    throw error;
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) {
      throw new SessionDeleteStorageError(
        "session-delete/storage-not-file",
        `private storage file is not a regular file: ${fileAbs}`,
      );
    }
    return /** @type {string} */ (await handle.readFile({ encoding }));
  } finally {
    await handle.close();
  }
}

/**
 * 私有文件的安全 stat（缺失返回 null）：逐段目录守卫 + lstat，不跟随符号链接。
 * 硬链接只读允许（不改 inode）；写入/追加/原子写/滚动才拒绝硬链接。
 * @param {string} dataRoot
 * @param {string} file
 * @returns {Promise<import("node:fs").Stats | null>}
 */
export async function inspectPrivateFile(dataRoot, file) {
  const dataRootAbs = await safeDataRoot(dataRoot);
  const rootAbs = resolve(trashRoot(dataRootAbs));
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      "private storage file path is session-trash itself",
    );
  }
  if (!(await assertPrivateDirAt(dataRootAbs, dirname(fileAbs)))) return null;
  return inspectFileTarget(fileAbs);
}

/**
 * 在私有根内 lstat 一个目录项（不跟随目标本身）；父目录链逐段守卫，缺失返回 null。
 * 符号链接会作为 Stats 返回（调用方决定 fail-closed 还是跳过）；越界/父目录符号链接抛错。
 * @param {string} dataRoot
 * @param {string} target
 * @returns {Promise<import("node:fs").Stats | null>}
 */
export async function lstatPrivate(dataRoot, target) {
  const dataRootAbs = await safeDataRoot(dataRoot);
  const rootAbs = resolve(trashRoot(dataRootAbs));
  const targetAbs = resolve(target);
  assertContained(rootAbs, targetAbs);
  if (targetAbs === rootAbs) return lstatOrNull(rootAbs);
  if (!(await assertPrivateDirAt(dataRootAbs, dirname(targetAbs)))) return null;
  return lstatOrNull(targetAbs);
}

/**
 * 私有根内某路径是否是真实目录（存在、非符号链接、是目录）；父目录链不安全/缺失返回 false。
 * 只读辅助：供 health / recovery 的「条目 data/ 是否存在」等检查使用，绝不跟随符号链接。
 * @param {string} dataRoot
 * @param {string} target
 * @returns {Promise<boolean>}
 */
export async function isPrivateDirectory(dataRoot, target) {
  try {
    const info = await lstatPrivate(dataRoot, target);
    return info !== null && !info.isSymbolicLink() && info.isDirectory();
  } catch (error) {
    if (error instanceof SessionDeleteStorageError) return false;
    throw error;
  }
}

/**
 * 删除一个私有普通文件（缺失返回 false）：符号链接/非普通文件 fail-closed，不跟随也不删目标；
 * 硬链接只解除本目录项（不 chmod、不改外部 inode）。
 * @param {string} dataRoot
 * @param {string} file
 * @returns {Promise<boolean>}
 */
export async function removePrivateFile(dataRoot, file) {
  const dataRootAbs = await safeDataRoot(dataRoot);
  const rootAbs = resolve(trashRoot(dataRootAbs));
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      "private storage file path is session-trash itself",
    );
  }
  if (!(await assertPrivateDirAt(dataRootAbs, dirname(fileAbs)))) return false;
  const info = await lstatOrNull(fileAbs);
  if (info === null) return false;
  if (info.isSymbolicLink()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-symlink",
      `refusing symlinked private storage file: ${fileAbs}`,
    );
  }
  if (!info.isFile()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      `private storage file is not a regular file: ${fileAbs}`,
    );
  }
  await unlink(fileAbs);
  return true;
}

/**
 * 不跟随符号链接地递归删除目录内容（内部符号链接只 unlink 链接本身，绝不进入目标）。
 * @param {string} dirAbs
 * @returns {Promise<void>}
 */
async function removeTreeNoFollow(dirAbs) {
  for (const entry of await readdir(dirAbs, { withFileTypes: true })) {
    const full = join(dirAbs, entry.name);
    const info = await lstatOrNull(full);
    if (info === null) continue;
    if (info.isSymbolicLink()) {
      await unlink(full);
      continue;
    }
    if (info.isDirectory()) {
      await removeTreeNoFollow(full);
      continue;
    }
    await unlink(full);
  }
  await rmdir(dirAbs);
}

/**
 * 删除私有根内的一个条目（普通文件或目录；缺失返回 false）。
 * 目标本身是符号链接时 fail-closed（绝不删除链接目标，也不把链接当目录进入）；
 * 目录内部符号链接只 unlink 链接本身（不跟随）。越界/父目录符号链接按守卫拒绝。
 * @param {string} dataRoot
 * @param {string} target
 * @returns {Promise<boolean>}
 */
export async function removePrivateEntry(dataRoot, target) {
  const dataRootAbs = await safeDataRoot(dataRoot);
  const rootAbs = resolve(trashRoot(dataRootAbs));
  const targetAbs = resolve(target);
  const rel = assertContained(rootAbs, targetAbs);
  if (rel === "") {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      "private storage entry path is session-trash itself",
    );
  }
  if (!(await assertPrivateDirAt(dataRootAbs, dirname(targetAbs)))) return false;
  const info = await lstatOrNull(targetAbs);
  if (info === null) return false;
  if (info.isSymbolicLink()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-symlink",
      `refusing symlinked private storage entry: ${targetAbs}`,
    );
  }
  if (info.isDirectory()) {
    await removeTreeNoFollow(targetAbs);
    return true;
  }
  if (!info.isFile()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      `private storage entry is not a regular file or directory: ${targetAbs}`,
    );
  }
  await unlink(targetAbs);
  return true;
}

/**
 * 在私有根内原子重命名一个普通文件（审计日志滚动）：两侧父目录收紧为 0700；源必须存在且是
 * 普通非硬链接文件；目标若存在必须是普通非硬链接文件（符号链接/目录/硬链接 fail-closed）。
 * 目标存在时 rename 原子替换，不 rm 外部、不 chmod 目标 inode。
 * @param {string} dataRoot
 * @param {string} from
 * @param {string} to
 * @returns {Promise<void>}
 */
export async function renamePrivateFile(dataRoot, from, to) {
  const dataRootAbs = await safeDataRoot(dataRoot);
  const rootAbs = resolve(trashRoot(dataRootAbs));
  const fromAbs = resolve(from);
  const toAbs = resolve(to);
  const fromRel = assertContained(rootAbs, fromAbs);
  const toRel = assertContained(rootAbs, toAbs);
  if (fromRel === "" || toRel === "") {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      "refusing to rename session-trash itself",
    );
  }
  await ensurePrivateDirAt(dataRootAbs, dirname(fromAbs));
  await ensurePrivateDirAt(dataRootAbs, dirname(toAbs));
  const fromInfo = await lstatOrNull(fromAbs);
  if (fromInfo === null) {
    // 源缺失：保留 rename 的 ENOENT 语义，不吞成成功。
    await rename(fromAbs, toAbs);
    return;
  }
  if (fromInfo.isSymbolicLink()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-symlink",
      `refusing symlinked private storage file: ${fromAbs}`,
    );
  }
  if (!fromInfo.isFile()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      `private storage file is not a regular file: ${fromAbs}`,
    );
  }
  if (fromInfo.nlink > 1) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-hardlink",
      `refusing hard-linked private storage file: ${fromAbs}`,
    );
  }
  const toInfo = await lstatOrNull(toAbs);
  if (toInfo !== null) {
    if (toInfo.isSymbolicLink()) {
      throw new SessionDeleteStorageError(
        "session-delete/storage-symlink",
        `refusing symlinked private storage file: ${toAbs}`,
      );
    }
    if (!toInfo.isFile()) {
      throw new SessionDeleteStorageError(
        "session-delete/storage-not-file",
        `private storage file is not a regular file: ${toAbs}`,
      );
    }
    if (toInfo.nlink > 1) {
      throw new SessionDeleteStorageError(
        "session-delete/storage-hardlink",
        `refusing hard-linked private storage file: ${toAbs}`,
      );
    }
  }
  await rename(fromAbs, toAbs);
  // 私有文件统一 0600（例如旧 audit.log 0644 滚动成 `.1` 时也要收紧）；只改权限不改内容。
  await chmodNoFollow(toAbs, PRIVATE_FILE_MODE, "file");
}

/** @param {string} name @returns {boolean} 是否是已知的 JSON 元数据或其原子写临时残留。 */
function isMetadataJsonName(name) {
  if (name.endsWith(".json")) return true;
  // 临时名知识归 fs-atomic.js（isTempSibling）；这里只额外限定是某个 *.json 的残留。
  return isTempSibling(name) && name.includes(".json");
}

/** @param {string} name @returns {boolean} 根级已知元数据文件（含可识别的偏好临时残留）。 */
function isKnownRootMetadataName(name) {
  if (name === "audit.log" || name === "audit.log.1" || name === "preferences.json") return true;
  return name.startsWith("preferences.json.") && isTempSibling(name);
}

/**
 * 只收紧单个已知私有文件：符号链接/非普通文件 fail-closed；硬链接跳过（保护外部 inode）。
 * @param {string} fileAbs
 * @returns {Promise<void>}
 */
async function tightenPrivateFile(fileAbs) {
  const info = await lstatOrNull(fileAbs);
  if (info === null) return;
  if (info.isSymbolicLink()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-symlink",
      `refusing symlinked private storage file: ${fileAbs}`,
    );
  }
  if (!info.isFile()) {
    throw new SessionDeleteStorageError(
      "session-delete/storage-not-file",
      `private storage file is not a regular file: ${fileAbs}`,
    );
  }
  if (info.nlink > 1) return;
  await chmodNoFollow(fileAbs, PRIVATE_FILE_MODE, "file");
}

/**
 * 收紧 journal/receipts/.history：目录 0700、内部已知 *.json 及可识别临时残留 0600。
 * 未知文件/未知符号链接不触碰、不递归、不跟随；已知路径不安全记为失败但不中断其它文件。
 * @param {string} dirAbs
 * @param {unknown[]} failures
 * @returns {Promise<void>}
 */
async function tightenMetadataDir(dirAbs, failures) {
  const info = await lstatOrNull(dirAbs);
  if (info === null) return;
  try {
    assertRealDirInfo(dirAbs, info);
    await chmodNoFollow(dirAbs, PRIVATE_DIR_MODE, "dir");
  } catch (error) {
    failures.push(error);
    return;
  }
  let entries;
  try {
    entries = await readdir(dirAbs, { withFileTypes: true });
  } catch (error) {
    failures.push(error);
    return;
  }
  for (const entry of entries) {
    const name = String(entry.name);
    if (!isMetadataJsonName(name)) continue;
    try {
      await tightenPrivateFile(join(dirAbs, name));
    } catch (error) {
      failures.push(error);
    }
  }
}

/**
 * 收紧一个回收站条目：只认领真实非 symlink 目录、安全单段 id，且 meta.json 是可安全读取的
 * 普通文件（symlink/非普通 fail-closed）、JSON 合法、带本插件标记与字符串 sessionId
 * （与 trash.js readEntry / listEntries 同口径）；条目目录 0700、meta.json 0600；绝不进入/
 * 不 chmod data/ 子树。合法硬链接 meta 仍校验收紧条目目录，但不改 meta inode（跳过 chmod）。
 * foreign/corrupt 条目与未知目录/未知符号链接一样跳过不触碰；meta.json 是符号链接/非普通
 * 文件时记录失败并跳过该条目（不改目标、不 chmod 条目目录）。
 * @param {string} dataRootAbs 已校验安全的 dataRoot 绝对路径
 * @param {string} entryAbs
 * @param {unknown[]} failures
 * @returns {Promise<void>}
 */
async function tightenTrashEntry(dataRootAbs, entryAbs, failures) {
  const info = await lstatOrNull(entryAbs);
  if (info === null) return;
  if (info.isSymbolicLink() || !info.isDirectory()) return;
  const metaAbs = join(entryAbs, "meta.json");
  const metaInfo = await lstatOrNull(metaAbs);
  if (metaInfo === null) return;
  if (metaInfo.isSymbolicLink() || !metaInfo.isFile()) {
    failures.push(
      new SessionDeleteStorageError(
        metaInfo.isSymbolicLink()
          ? "session-delete/storage-symlink"
          : "session-delete/storage-not-file",
        `refusing unsafe private storage entry metadata: ${metaAbs}`,
      ),
    );
    return;
  }
  let raw;
  try {
    raw = await readPrivateFileAt(dataRootAbs, metaAbs);
  } catch (error) {
    failures.push(error);
    return;
  }
  if (raw === null) return;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // 损坏 meta.json：listEntries 归为 unknown；迁移不认领、不改权限。
    return;
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    /** @type {{ plugin?: unknown, sessionId?: unknown }} */ (parsed).plugin !== TRASH_PLUGIN ||
    typeof (/** @type {{ sessionId?: unknown }} */ (parsed).sessionId) !== "string"
  ) {
    // 外来/形状不符的 meta：与 listEntries 的 unknown 口径一致，跳过不触碰。
    return;
  }
  await chmodNoFollow(entryAbs, PRIVATE_DIR_MODE, "dir");
  if (metaInfo.nlink > 1) return;
  await tightenPrivateFile(metaAbs);
}

/**
 * 日志警告：logger 同步抛错或返回 rejected Promise 都被吞掉，绝不产生未处理 rejection。
 * @param {{ warn?: (message: string) => unknown } | undefined} logger
 * @param {string} message
 * @returns {Promise<void>}
 */
async function warnSafely(logger, message) {
  try {
    await Promise.resolve(logger?.warn?.(message)).catch(() => {
      // logger.warn 返回的 Promise 失败也不能变成未处理 rejection。
    });
  } catch {
    // logger.warn 同步抛错同样不能变成异常；初始化失败仍由返回值 false 表示。
  }
}

/**
 * 启动/激活时收紧 session-trash 私有元数据：
 *  - session-trash 根 0700（缺失时创建；公共 dataRoot 缺失时以默认权限创建、绝不 chmod）；
 *  - journal/、receipts/、.history/ 目录 0700，内部已知 *.json 与可识别临时残留 0600；
 *  - 根文件 audit.log、audit.log.1、preferences.json（及可识别偏好临时残留）0600；
 *  - 真实非 symlink、名字符合安全单段 id、meta.json 合法且带本插件标记与字符串 sessionId
 *    的条目目录 0700、meta.json 0600；foreign/corrupt/缺失 meta 的目录不认领、不触碰；
 *    data/ 子树与其中原始会话文件权限/内容/mtime 一律不动。
 * 未知顶层/未知子项/未知 symlink/硬链接不 chmod、不递归、不跟随；只改权限不改内容。
 * 已知路径不安全（symlink/非普通/非目录）fail-closed：记录失败并继续处理其它真实条目，
 * 最终 warn 一次并返回 false；危险 dataRoot（/、home 等）直接 warn+false 不触碰文件系统。
 * 失败不抛出、不阻断服务启动；写入口仍会逐次 fail-closed。
 * @param {string} dataRoot 公共 DSH 数据根（config.dataRoot / $DSH_HOME / ~/.dsh）
 * @param {{ warn?: (message: string) => unknown }} [logger]
 * @returns {Promise<boolean>}
 */
export async function initializePrivateStorage(dataRoot, logger = console) {
  try {
    const dataRootAbs = await safeDataRoot(dataRoot);
    const rootAbs = resolve(trashRoot(dataRootAbs));
    await ensurePrivateDirAt(dataRootAbs, rootAbs);
    /** @type {unknown[]} */
    const failures = [];
    const entries = await readdir(rootAbs, { withFileTypes: true });
    for (const entry of entries) {
      const name = String(entry.name);
      const full = join(rootAbs, name);
      if (SPECIAL_DIRS.has(name)) {
        try {
          await tightenMetadataDir(full, failures);
        } catch (error) {
          failures.push(error);
        }
        continue;
      }
      if (isKnownRootMetadataName(name)) {
        try {
          await tightenPrivateFile(full);
        } catch (error) {
          failures.push(error);
        }
        continue;
      }
      if (!ENTRY_ID_RE.test(name)) continue;
      try {
        await tightenTrashEntry(dataRootAbs, full, failures);
      } catch (error) {
        failures.push(error);
      }
      // 其它未知顶层目录/文件/符号链接：不 chmod、不递归、不跟随（由 root 0700 保护）。
    }
    if (failures.length > 0) {
      const detail = failures
        .map((error) => (error instanceof Error ? error.message : String(error)))
        .join("; ");
      await warnSafely(
        logger,
        `[session-delete] unable to fully harden session-trash private storage: ${detail}`,
      );
      return false;
    }
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await warnSafely(
      logger,
      `[session-delete] unable to harden session-trash private storage: ${message}`,
    );
    return false;
  }
}
