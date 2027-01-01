// @ts-check
// projects 的私有存储守卫（同步 API）：只作用于 projects 自己的数据根及根内已知插件数据。
// 目录 0700、插件自有文件 0600；路径符号链接 / 越界一律 fail-closed（不 chmod 目标、不跟随）；
// 写入/追加/原子写拒绝硬链接；删除/搬移只移动目录项（不 chmod、不写 inode）。
// 规范副本 fs-atomic.js 只负责原子替换，不负责权限与符号链接校验：这里在写前收紧每一级父目录
// 并校验目标，再用它的 mode 选项写文件。初始化由 ProjectsService 构造时同步调用（失败只 warn，
// 不阻断宿主启动）；每次写入也都走本模块复查权限边界，不保留未防护的写入口。
//
// 根目录的布局（见 README / memory-layout.js）：
//   projects.json（含 .corrupt-* 隔离与 .tmp 残留）、workspaces/<key>/、trash/、
//   <projectId>/{instructions.md, AGENTS.md, memory/MEMORY.md, memory/fragments/*.md}。
// workspaces/<key>/ 与 trash/<entry>/workspace/ 可能含用户工作成果：只收紧容器目录本身的 0700，
// 绝不递归 chmod 内部用户文件（可执行位/脚本权限必须保留）。未知顶层条目（插件未引用的目录）不读、
// 不删、不 chmod，只受根 0700 保护。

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
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

import { isTempSibling, writeFileAtomicSync, writeJsonAtomicSync } from "./fs-atomic.js";
import { FRAGMENT_DIR, INSTRUCTIONS_FILE, MEMORY_DIR, MEMORY_INDEX_FILE } from "./memory-layout.js";
import { projectWorkspaceDir, resolveDataRoot } from "./paths.js";
import { MAX_TRASH_ENTRY_NAME } from "./trash.js";

/** 插件私有目录权限位（仅 projects 数据根及其子目录）。 */
const PRIVATE_DIR_MODE = 0o700;

/** 插件私有文件权限位（元数据、指令、记忆、回收站清单、清理记录）。 */
const PRIVATE_FILE_MODE = 0o600;

/** 没有 `projects.json` 可参考时的旧版 `prj_` 兼容形状（允许 `-`）。 */
const LEGACY_PROJECT_ID_PATTERN = /^prj_[A-Za-z0-9_-]+$/u;

/** release 前遗留的目录名也可能是任意安全项目 id；workspaces 下直接子目录用同一形状约束。 */
const WORKSPACE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,120}$/u;

/** 回收站保留期清理留下的可读清单：`purge-<ISO 时间戳>.md`。 */
const PURGE_FILE_PATTERN = /^purge-[A-Za-z0-9._-]+\.md$/u;

/** 项目内容目录里由插件维护的已知文件。 */
const KNOWN_CONTENT_FILES = new Set([INSTRUCTIONS_FILE, "AGENTS.md"]);

/**
 * 与 store 的 `isSafeRecordKey` 同口径的单段安全名：非空、非 `.`/`..`、≤120、
 * 不含路径分隔符与控制字符（允许 Unicode、`-` 等旧/自定义项目 id）。
 * @param {unknown} value
 * @returns {boolean}
 */
function isSafeDirectoryKey(value) {
  const id = String(value ?? "");
  if (id === "" || id === "." || id === ".." || id.length > 120) return false;
  if (id.includes("/") || id.includes("\\")) return false;
  for (const ch of id) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * 回收站条目名里的 id 段可能已被 `trashDirFor` 可逆编码（`~HH`），长度会超过项目 id 上限；
 * 对 id 段采用与 `isSafeTrashEntryId` 相同的字符/长度规则（UTF-16 与 UTF-8 字节都 ≤255），
 * 拒绝空/`.`/`..`/含 `..` 子串/路径分隔符/控制字符与超长；hash 条目名（`h~<sha256>`）
 * 的 id 段同样满足。
 * @param {unknown} value
 * @returns {boolean}
 */
function isSafeEncodedTrashKey(value) {
  const id = String(value ?? "");
  if (id === "" || id === "." || id === "..") return false;
  if (id.length > MAX_TRASH_ENTRY_NAME || Buffer.byteLength(id, "utf8") > MAX_TRASH_ENTRY_NAME)
    return false;
  if (id.includes("/") || id.includes("\\") || id.includes("..")) return false;
  for (const ch of id) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * 从回收站条目名取项目 id 段（按尾部 ISO 时间戳解析；可含 `-`/Unicode/可逆转义）。
 * @param {string} name
 * @returns {string | null}
 */
function trashEntryProjectId(name) {
  const raw = String(name ?? "");
  if (raw.length > MAX_TRASH_ENTRY_NAME || Buffer.byteLength(raw, "utf8") > MAX_TRASH_ENTRY_NAME)
    return null;
  const match = /^(.+)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/u.exec(raw);
  if (!match) return null;
  const id = String(match[1]);
  return isSafeEncodedTrashKey(id) ? id : null;
}

/**
 * 拒绝把文件系统根、用户 home 或公共 DSH 数据根当作 projects 私有根。
 * 这些目录是共享/危险目录，绝不能被 chmod 0700、迁移、读取或删除。
 * @param {string} rootAbs 已 resolve 的私有根
 * @returns {void}
 */
export function assertPrivateRootSafeSync(rootAbs) {
  const target = resolve(rootAbs);
  const fsRoot = parse(target).root;
  const home = resolve(homedir());
  // 公共 DSH 根（默认 ~/.dsh，或 $DSH_HOME）。默认的 ~/.dsh/projects 是其子目录，仍允许。
  const sharedRoot = resolve(resolveDataRoot(undefined));
  // 即使 DSH_HOME 指向别处，~/.dsh 仍是公共根（默认历史布局），也必须拒绝。
  const legacySharedRoot = resolve(home, ".dsh");
  if (
    target === fsRoot ||
    target === home ||
    target === sharedRoot ||
    target === legacySharedRoot
  ) {
    throw new ProjectsStorageError(
      "projects-storage-unsafe-root",
      `refusing shared directory as projects private storage root: ${target}`,
    );
  }
}

/**
 * 从根上的 projects.json 收集项目 id（只读、守卫；无效 JSON 返回空集，由调用方走
 * `prj_` 兼容形状兜底）。符号链接/非普通文件按守卫 fail-closed。
 * @param {string} rootAbs
 * @returns {Set<string>}
 */
function readProjectIdsFromRoot(rootAbs) {
  const file = join(rootAbs, "projects.json");
  const text = readPrivateFileSync(rootAbs, file);
  if (text === null) return new Set();
  try {
    const raw = JSON.parse(text);
    const projects = raw && typeof raw === "object" ? raw.projects : null;
    if (!projects || typeof projects !== "object") return new Set();
    return new Set(
      Object.keys(/** @type {Record<string, unknown>} */ (projects)).filter(isSafeDirectoryKey),
    );
  } catch {
    return new Set();
  }
}

/**
 * 根级已知文件：`projects.json`、它的损坏隔离兄弟 `.corrupt-*`，以及可识别的原子写临时残留
 * （isTempSibling 模式且前缀属于 projects.json）。未知顶层文件不在迁移范围。
 * @param {string} name
 * @returns {boolean}
 */
function isKnownRootFileName(name) {
  if (name === "projects.json") return true;
  if (name.startsWith("projects.json.corrupt-")) return true;
  return name.startsWith("projects.json.") && isTempSibling(name);
}

/** 私有存储路径不安全（符号链接、越界、目标类型不对或硬链接）时抛出的错误。 */
export class ProjectsStorageError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "ProjectsStorageError";
    this.code = code;
  }
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isProjectsStorageError(error) {
  return error instanceof ProjectsStorageError;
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
 * @param {string} root 已 resolve 的私有根
 * @param {string} target 已 resolve 的目标路径
 * @returns {string}
 */
function assertContained(root, target) {
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new ProjectsStorageError(
      "projects-storage-outside-root",
      `private storage path escapes its root: ${target}`,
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
    throw new ProjectsStorageError(
      "projects-storage-symlink",
      `refusing symlinked private storage directory: ${target}`,
    );
  }
  if (!info.isDirectory()) {
    throw new ProjectsStorageError(
      "projects-storage-not-directory",
      `private storage directory is not a directory: ${target}`,
    );
  }
}

/**
 * 通过已打开的 fd 改权限：O_NOFOLLOW 保证即使检查后被换成符号链接也绝不 chmod 链接目标。
 * 打开后先按 fd 复查类型（文件还要复查 nlink === 1）再 fchmod。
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
      throw new ProjectsStorageError(
        "projects-storage-symlink",
        `refusing symlinked private storage ${kind}: ${target}`,
      );
    }
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (kind === "dir") {
      if (!info.isDirectory()) {
        throw new ProjectsStorageError(
          "projects-storage-not-directory",
          `private storage directory is not a directory: ${target}`,
        );
      }
    } else {
      if (!info.isFile()) {
        throw new ProjectsStorageError(
          "projects-storage-not-file",
          `private storage file is not a regular file: ${target}`,
        );
      }
      if (info.nlink !== 1) {
        throw new ProjectsStorageError(
          "projects-storage-hardlink",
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
 * 创建一个私有目录段并重新 lstat 确认：并发下 mkdir 可能报 EEXIST（另一个写者先创建）。
 * 绝不能只吞 EEXIST：必须重新确认目标确实是真实目录，符号链接/非目录立即抛稳定存储错误
 * （不 chmod 外部目标）。创建后立即被移除的极端竞态最多重试 3 次，仍消失则 fail-closed。
 * @param {string} target
 * @returns {import("node:fs").Stats}
 */
function mkdirDirVerified(target) {
  /** @type {ProjectsStorageError | null} */
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      mkdirSync(target, { mode: PRIVATE_DIR_MODE });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      // 另一个并发者先创建了：落到下面重新 lstat 验证，不绕过符号链接/类型检查。
    }
    const info = lstatOrNull(target);
    if (info === null) {
      lastError = new ProjectsStorageError(
        "projects-storage-not-directory",
        `private storage directory disappeared during creation: ${target}`,
      );
      continue;
    }
    assertRealDirInfo(target, info);
    return info;
  }
  throw (
    lastError ??
    new ProjectsStorageError(
      "projects-storage-not-directory",
      `private storage directory could not be created: ${target}`,
    )
  );
}

/**
 * 创建并收紧插件私有目录为 0700（root 本身或 root 内任意深度的目录）。
 * 从 root 到目标逐段 lstat：符号链接 / 非目录 fail-closed；缺失段以 0700 创建并显式收紧。
 * 公共数据根（root 的父目录）缺失时按默认权限创建，存在的公共目录绝不 chmod。
 * @param {string} rootAbs 已 resolve 的私有根（信任边界）
 * @param {string} dirAbs 已 resolve 的绝对路径，且必须在 root 内
 * @returns {void}
 */
function ensurePrivateDir(rootAbs, dirAbs) {
  assertPrivateRootSafeSync(rootAbs);
  const rel = assertContained(rootAbs, dirAbs);
  const rootInfo = lstatOrNull(rootAbs);
  if (rootInfo === null) {
    // dataRoot 的父目录属于宿主：缺失时让 mkdir 走默认权限，绝不套用 0700。
    mkdirSync(dirname(rootAbs), { recursive: true });
    mkdirDirVerified(rootAbs);
  } else {
    assertRealDirInfo(rootAbs, rootInfo);
  }
  chmodNoFollow(rootAbs, PRIVATE_DIR_MODE, "dir");
  if (rel === "") return;
  let current = rootAbs;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    const info = lstatOrNull(current);
    if (info === null) mkdirDirVerified(current);
    else assertRealDirInfo(current, info);
    chmodNoFollow(current, PRIVATE_DIR_MODE, "dir");
  }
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
 * 非创建型目录读守卫：逐段 lstat，返回目录是否存在；越界/符号链接/非目录抛稳定存储错误。
 * 不创建目录、不改权限、不跟随符号链接。root 缺失或任一目录段缺失返回 false。
 * @param {string} root
 * @param {string} dir
 * @returns {boolean}
 */
export function assertPrivateDirSync(root, dir) {
  const rootAbs = resolve(root);
  assertPrivateRootSafeSync(rootAbs);
  const dirAbs = resolve(dir);
  const rel = assertContained(rootAbs, dirAbs);
  const rootInfo = lstatOrNull(rootAbs);
  if (rootInfo === null) return false;
  assertRealDirInfo(rootAbs, rootInfo);
  if (rel === "") return true;
  let current = rootAbs;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    const info = lstatOrNull(current);
    if (info === null) return false;
    assertRealDirInfo(current, info);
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
    throw new ProjectsStorageError(
      "projects-storage-symlink",
      `refusing symlinked private storage file: ${file}`,
    );
  }
  if (!info.isFile()) {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
  if (options.rejectHardlinks === true && info.nlink > 1) {
    throw new ProjectsStorageError(
      "projects-storage-hardlink",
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
      throw new ProjectsStorageError(
        "projects-storage-symlink",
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
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
  if (info.nlink > 1) {
    throw new ProjectsStorageError(
      "projects-storage-hardlink",
      `refusing hard-linked private storage file: ${file}`,
    );
  }
  if (process.platform !== "win32") fchmodSync(fd, PRIVATE_FILE_MODE);
}

/**
 * 校验文件路径在 root 内且不是 root 本身，并收紧/创建父目录。
 * @param {string} rootAbs
 * @param {string} fileAbs
 * @returns {void}
 */
function preparePrivateFileParent(rootAbs, fileAbs) {
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  ensurePrivateDir(rootAbs, dirname(fileAbs));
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
  preparePrivateFileParent(rootAbs, fileAbs);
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
 * 独占创建一个私有文件（fragment 的 wx、模板 instructions.md）：O_CREAT|O_EXCL|O_NOFOLLOW +
 * fd fstat/nlink + fchmod 0600。已存在时保留 openSync 的 EEXIST（调用方只忽略真实已存在）；
 * 现有符号链接/非普通文件/硬链接在打开前就以稳定存储错误拒绝。
 * @param {string} root
 * @param {string} file
 * @param {string | Uint8Array} data
 * @param {{ encoding?: BufferEncoding }} [options]
 * @returns {void}
 */
export function createPrivateFileExclusiveSync(root, file, data, options = {}) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  preparePrivateFileParent(rootAbs, fileAbs);
  inspectFileTarget(fileAbs, { rejectHardlinks: true });
  const flags =
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
  const fd = openPrivateFile(fileAbs, flags);
  try {
    prepareOpenFile(fd, fileAbs);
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
 * 追加到私有文件：父目录逐段收紧为 0700，目标以 O_NOFOLLOW + O_APPEND + 0600 打开。
 * 现有符号链接、非普通文件、nlink > 1 的硬链接都拒绝。
 * @param {string} root
 * @param {string} file
 * @param {string} text
 * @returns {void}
 */
export function appendPrivateFileSync(root, file, text) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  preparePrivateFileParent(rootAbs, fileAbs);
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
 * 私有文件的原子替换：先经守卫收紧父目录并校验目标（拒绝符号链接/非普通/硬链接），
 * 再用规范副本的 mode 选项把临时文件替换为 0600 文件。
 * @param {string} root
 * @param {string} file
 * @param {string | Uint8Array} data
 * @returns {void}
 */
export function writePrivateFileAtomicSync(root, file, data) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  preparePrivateFileParent(rootAbs, fileAbs);
  inspectFileTarget(fileAbs, { rejectHardlinks: true });
  writeFileAtomicSync(fileAbs, data, { mode: PRIVATE_FILE_MODE });
}

/**
 * 私有 JSON 的原子写（缩进版，适合 manifest 等小 JSON）。
 * @param {string} root
 * @param {string} file
 * @param {unknown} value
 * @returns {void}
 */
export function writePrivateJsonAtomicSync(root, file, value) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  preparePrivateFileParent(rootAbs, fileAbs);
  inspectFileTarget(fileAbs, { rejectHardlinks: true });
  writeJsonAtomicSync(fileAbs, value, { mode: PRIVATE_FILE_MODE });
}

/**
 * 读前校验（不创建目录、不改权限）：返回目标普通文件是否存在；符号链接/越界/非普通文件抛错。
 * 目录路径统一复用非创建型目录守卫。硬链接只读允许（不改 inode）。
 * @param {string} root
 * @param {string} file
 * @returns {boolean}
 */
export function assertPrivateReadableSync(root, file) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  if (!assertPrivateDirSync(rootAbs, dirname(fileAbs))) return false;
  return inspectFileTarget(fileAbs) !== null;
}

/**
 * 读一个私有文件（缺失返回 null）：逐段目录守卫 + O_NOFOLLOW 打开 + fd fstat 复核普通文件。
 * 符号链接/越界/非普通文件 fail-closed；硬链接只读允许（不改 inode）。
 * @param {string} root
 * @param {string} file
 * @param {BufferEncoding} [encoding]
 * @returns {string | null}
 */
export function readPrivateFileSync(root, file, encoding = "utf8") {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  if (!assertPrivateDirSync(rootAbs, dirname(fileAbs))) return null;
  const info = lstatOrNull(fileAbs);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    throw new ProjectsStorageError(
      "projects-storage-symlink",
      `refusing symlinked private storage file: ${fileAbs}`,
    );
  }
  if (!info.isFile()) {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      `private storage file is not a regular file: ${fileAbs}`,
    );
  }
  let fd;
  try {
    fd = openSync(fileAbs, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    if (errorCode(error) === "ELOOP") {
      throw new ProjectsStorageError(
        "projects-storage-symlink",
        `refusing symlinked private storage file: ${fileAbs}`,
      );
    }
    throw error;
  }
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) {
      throw new ProjectsStorageError(
        "projects-storage-not-file",
        `private storage file is not a regular file: ${fileAbs}`,
      );
    }
    return readFileSync(fd, encoding);
  } finally {
    closeSync(fd);
  }
}

/**
 * 私有文件的安全 stat（缺失返回 null）：逐段守卫 + O_NOFOLLOW + fd fstat，不跟随符号链接。
 * 硬链接只读允许（不改 inode）。
 * @param {string} root
 * @param {string} file
 * @returns {import("node:fs").Stats | null}
 */
export function statPrivateFileSync(root, file) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  if (!assertPrivateDirSync(rootAbs, dirname(fileAbs))) return null;
  const info = lstatOrNull(fileAbs);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    throw new ProjectsStorageError(
      "projects-storage-symlink",
      `refusing symlinked private storage file: ${fileAbs}`,
    );
  }
  if (!info.isFile()) {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      `private storage file is not a regular file: ${fileAbs}`,
    );
  }
  let fd;
  try {
    fd = openSync(fileAbs, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    if (errorCode(error) === "ELOOP") {
      throw new ProjectsStorageError(
        "projects-storage-symlink",
        `refusing symlinked private storage file: ${fileAbs}`,
      );
    }
    throw error;
  }
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) {
      throw new ProjectsStorageError(
        "projects-storage-not-file",
        `private storage file is not a regular file: ${fileAbs}`,
      );
    }
    return opened;
  } finally {
    closeSync(fd);
  }
}

/**
 * 在私有根内 lstat 一个目录项（不跟随目标本身）；父目录链逐段守卫，缺失返回 null。
 * 符号链接会作为 Stats 返回（调用方决定 fail-closed 还是跳过）；越界/父目录符号链接抛稳定错误。
 * @param {string} root
 * @param {string} target
 * @returns {import("node:fs").Stats | null}
 */
export function lstatPrivateEntrySync(root, target) {
  const rootAbs = resolve(root);
  const targetAbs = resolve(target);
  assertContained(rootAbs, targetAbs);
  if (targetAbs === rootAbs) return lstatOrNull(rootAbs);
  if (!assertPrivateDirSync(rootAbs, dirname(targetAbs))) return null;
  return lstatOrNull(targetAbs);
}

/**
 * 递归统计目录体积，全程 lstat、不跟随任何符号链接（内部链接/特殊文件不计入）。
 * @param {string} dirAbs
 * @returns {number}
 */
function treeSizeNoFollow(dirAbs) {
  let total = 0;
  for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
    const full = join(dirAbs, entry.name);
    let info;
    try {
      info = lstatSync(full);
    } catch {
      continue; /* 读不到就跳过，不因为统计失败阻断调用方 */
    }
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) total += treeSizeNoFollow(full);
    else if (info.isFile()) total += Number(info.size) || 0;
  }
  return total;
}

/**
 * 受守卫的目录体积统计（仅用于回收站影响面展示）：目标必须位于 root 内；
 * 目标本身或其父目录链是符号链接时 fail-closed/计 0，绝不统计 root 之外的 inode。
 * 目标缺失返回 0；目录内部符号链接/特殊文件跳过；硬链接按普通文件计。
 * @param {string} root
 * @param {string} dir
 * @returns {number}
 */
export function privateTreeSizeSync(root, dir) {
  const rootAbs = resolve(root);
  assertPrivateRootSafeSync(rootAbs);
  const dirAbs = resolve(dir);
  const rel = assertContained(rootAbs, dirAbs);
  const info = lstatOrNull(dirAbs);
  if (info === null || info.isSymbolicLink()) return 0;
  if (info.isFile()) return Number(info.size) || 0;
  if (!info.isDirectory()) return 0;
  if (rel !== "" && !assertPrivateDirSync(rootAbs, dirname(dirAbs))) return 0;
  return treeSizeNoFollow(dirAbs);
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
    throw new ProjectsStorageError(
      "projects-storage-symlink",
      `refusing symlinked private storage file: ${file}`,
    );
  }
  if (!info.isFile()) {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
  if (info.nlink > 1) return;
  chmodNoFollow(file, PRIVATE_FILE_MODE, "file");
}

/**
 * 收紧一个已知目录本身：缺失跳过；符号链接/非目录 fail-closed。
 * @param {string} dir
 * @returns {import("node:fs").Stats | null}
 */
function tightenKnownDir(dir) {
  const info = lstatOrNull(dir);
  if (info === null) return null;
  assertRealDirInfo(dir, info);
  chmodNoFollow(dir, PRIVATE_DIR_MODE, "dir");
  return info;
}

/**
 * 收紧已知项目内容目录（`<root>/<projectId>/` 或 trash 条目下的 `content/`）：
 * 仅处理 instructions.md、AGENTS.md、memory/（MEMORY.md、fragments/*.md）；
 * 未知子项/未知符号链接不触碰、不递归未知；已知路径符号链接/非目录 fail-closed。
 * @param {string} rootAbs
 * @param {string} dirAbs
 * @returns {void}
 */
function tightenProjectContentDir(rootAbs, dirAbs) {
  assertContained(rootAbs, dirAbs);
  if (tightenKnownDir(dirAbs) === null) return;
  for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
    const full = join(dirAbs, entry.name);
    if (KNOWN_CONTENT_FILES.has(entry.name)) {
      tightenPrivateFile(full);
      continue;
    }
    if (entry.name === "memory") tightenMemoryDir(rootAbs, full);
    // 其它子项（用户自建/未知）：不 chmod、不递归、不跟随。
  }
}

/**
 * 收紧 `memory/`：目录 0700；只处理 MEMORY.md 与 fragments/*.md（非隐藏）；
 * 未知子项/未知符号链接不触碰；已知路径符号链接/非目录 fail-closed。
 * @param {string} rootAbs
 * @param {string} memoryAbs
 * @returns {void}
 */
function tightenMemoryDir(rootAbs, memoryAbs) {
  assertContained(rootAbs, memoryAbs);
  if (tightenKnownDir(memoryAbs) === null) return;
  for (const entry of readdirSync(memoryAbs, { withFileTypes: true })) {
    const full = join(memoryAbs, entry.name);
    if (entry.name === "MEMORY.md") {
      tightenPrivateFile(full);
      continue;
    }
    if (entry.name === "fragments") tightenFragmentsDir(rootAbs, full);
  }
}

/**
 * 收紧 `memory/fragments/`：目录 0700；仅 `*.md`（非隐藏）普通文件 0600；硬链接跳过；
 * 未知条目/未知符号链接不触碰；`*.md` 符号链接/非普通文件 fail-closed。
 * @param {string} rootAbs
 * @param {string} fragmentsAbs
 * @returns {void}
 */
function tightenFragmentsDir(rootAbs, fragmentsAbs) {
  assertContained(rootAbs, fragmentsAbs);
  if (tightenKnownDir(fragmentsAbs) === null) return;
  for (const entry of readdirSync(fragmentsAbs, { withFileTypes: true })) {
    const name = String(entry.name);
    if (name.startsWith(".") || !name.endsWith(".md")) continue;
    tightenPrivateFile(join(fragmentsAbs, name));
  }
}

/**
 * 收紧 `workspaces/`：容器 0700；其下直接子目录若名为安全 workspace key 且为真实目录 → 0700。
 * 不递归进入工作区内容、不 chmod 内部用户文件（可执行位/脚本权限必须保留）。
 * 未知名字、符号链接、普通文件一律不触碰/不跟随。
 * @param {string} rootAbs
 * @param {string} workspacesAbs
 * @returns {void}
 */
function tightenWorkspacesDir(rootAbs, workspacesAbs) {
  assertContained(rootAbs, workspacesAbs);
  if (tightenKnownDir(workspacesAbs) === null) return;
  for (const entry of readdirSync(workspacesAbs, { withFileTypes: true })) {
    const name = String(entry.name);
    if (!WORKSPACE_KEY_PATTERN.test(name)) continue;
    const full = join(workspacesAbs, name);
    const info = lstatOrNull(full);
    if (info === null) continue;
    // 符号链接/普通文件不触碰、不跟随；只收紧匹配安全 key 的真实目录容器本身。
    if (info.isDirectory() && !info.isSymbolicLink()) {
      chmodNoFollow(full, PRIVATE_DIR_MODE, "dir");
    }
  }
}

/**
 * 收紧一个回收站条目：manifest.json、content/（同样项目内容布局）、workspace/（只收紧容器）。
 * 未知子项/未知符号链接不触碰；已知路径符号链接/非目录 fail-closed。
 * @param {string} rootAbs
 * @param {string} entryAbs
 * @returns {void}
 */
function tightenTrashEntry(rootAbs, entryAbs) {
  for (const entry of readdirSync(entryAbs, { withFileTypes: true })) {
    const full = join(entryAbs, entry.name);
    if (entry.name === "manifest.json") {
      tightenPrivateFile(full);
      continue;
    }
    if (entry.name === "content") {
      tightenProjectContentDir(rootAbs, full);
      continue;
    }
    if (entry.name === "workspace") {
      // 用户工作区内容：只收紧容器目录，不递归 chmod 内部文件。
      assertContained(rootAbs, full);
      tightenKnownDir(full);
    }
  }
}

/**
 * 收紧 `trash/`：容器 0700；只识别真实回收站条目目录（`<安全 id>-<ISO 时间戳>` 形状，
 * id 可含 `-`/Unicode 等安全记录键字符）、条目内已知文件/目录、以及根级 `purge-*.md`
 * 清理记录。未知条目/未知符号链接不触碰；
 * 已知条目/manifest 符号链接或类型不对 fail-closed（不跟随）。
 * @param {string} rootAbs
 * @param {string} trashAbs
 * @returns {void}
 */
function tightenTrashDir(rootAbs, trashAbs) {
  assertContained(rootAbs, trashAbs);
  if (tightenKnownDir(trashAbs) === null) return;
  for (const entry of readdirSync(trashAbs, { withFileTypes: true })) {
    const name = String(entry.name);
    const full = join(trashAbs, name);
    if (PURGE_FILE_PATTERN.test(name)) {
      tightenPrivateFile(full);
      continue;
    }
    if (trashEntryProjectId(name) === null) continue;
    const info = lstatOrNull(full);
    if (info === null) continue;
    assertRealDirInfo(full, info);
    chmodNoFollow(full, PRIVATE_DIR_MODE, "dir");
    tightenTrashEntry(rootAbs, full);
  }
}

/**
 * 收紧单个项目内容目录的已知路径（恢复回收站 content 后复查权限用）。
 * 目录必须已存在且在 root 内；未知子项不触碰；已知路径不安全时 fail-closed。
 * @param {string} root
 * @param {string} dir
 * @returns {void}
 */
export function tightenProjectContentDirSync(root, dir) {
  const rootAbs = resolve(root);
  const dirAbs = resolve(dir);
  const rel = assertContained(rootAbs, dirAbs);
  if (rel === "") {
    throw new ProjectsStorageError(
      "projects-storage-not-directory",
      "project content directory is the root itself",
    );
  }
  if (!assertPrivateDirSync(rootAbs, dirAbs)) return;
  tightenProjectContentDir(rootAbs, dirAbs);
}

/**
 * 只读校验一个已知私有文件：缺失跳过；符号链接/非普通文件 fail-closed；不 chmod、不读内容。
 * @param {string} file
 * @returns {void}
 */
function assertKnownFileSafe(file) {
  const info = lstatOrNull(file);
  if (info === null) return;
  if (info.isSymbolicLink()) {
    throw new ProjectsStorageError(
      "projects-storage-symlink",
      `refusing symlinked private storage file: ${file}`,
    );
  }
  if (!info.isFile()) {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
}

/**
 * 只读校验项目内容目录的完整已知布局（与 tightenProjectContentDir 同一遍历规则）：
 * instructions.md、AGENTS.md、memory/、memory/MEMORY.md、memory/fragments/、
 * fragments 下非隐藏 `*.md`。目录/文件是 symlink 或非预期类型时 fail-closed；
 * 未知子项不触碰。不 chmod、不写入。
 * @param {string} dirAbs
 * @returns {boolean} 目录存在且安全返回 true；缺失返回 false
 */
function assertProjectContentLayoutSafe(dirAbs) {
  const dirInfo = lstatOrNull(dirAbs);
  if (dirInfo === null) return false;
  assertRealDirInfo(dirAbs, dirInfo);
  for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
    const full = join(dirAbs, entry.name);
    if (KNOWN_CONTENT_FILES.has(entry.name)) {
      assertKnownFileSafe(full);
      continue;
    }
    if (entry.name !== MEMORY_DIR) continue;
    const memoryInfo = lstatOrNull(full);
    if (memoryInfo === null) continue;
    assertRealDirInfo(full, memoryInfo);
    for (const memoryEntry of readdirSync(full, { withFileTypes: true })) {
      const memoryFull = join(full, memoryEntry.name);
      if (memoryEntry.name === MEMORY_INDEX_FILE) {
        assertKnownFileSafe(memoryFull);
        continue;
      }
      if (memoryEntry.name !== FRAGMENT_DIR) continue;
      const fragmentsInfo = lstatOrNull(memoryFull);
      if (fragmentsInfo === null) continue;
      assertRealDirInfo(memoryFull, fragmentsInfo);
      for (const fragment of readdirSync(memoryFull, { withFileTypes: true })) {
        const fragmentName = String(fragment.name);
        if (fragmentName.startsWith(".") || !fragmentName.endsWith(".md")) continue;
        assertKnownFileSafe(join(memoryFull, fragmentName));
      }
    }
  }
  return true;
}

/**
 * 只读预检项目内容目录（例如回收站 `content/` 搬回前）：不 chmod、不写内容。
 * 目录缺失返回 false；已知路径为符号链接/非预期类型时抛 ProjectsStorageError（fail-closed）；
 * 未知子项保持不触碰。
 * @param {string} root
 * @param {string} dir
 * @returns {boolean}
 */
export function assertProjectContentDirSafeSync(root, dir) {
  const rootAbs = resolve(root);
  assertPrivateRootSafeSync(rootAbs);
  const dirAbs = resolve(dir);
  const rel = assertContained(rootAbs, dirAbs);
  if (rel === "") {
    throw new ProjectsStorageError(
      "projects-storage-not-directory",
      "project content directory is the root itself",
    );
  }
  if (!assertPrivateDirSync(rootAbs, dirname(dirAbs))) return false;
  return assertProjectContentLayoutSafe(dirAbs);
}

/**
 * 这个顶层目录名是否是已知项目内容目录：
 *  - projects.json 里的项目 id（任意安全键，含 `p1`、`prj_foo-bar`、Unicode）；
 *  - 旧的 `prj_*` 兼容形状（无 projects.json 时仍可收紧）。
 * 未知顶层目录一律不做内容嗅探：不 lstat 其内部候选路径、不 chmod、不中断迁移。
 * @param {string} name
 * @param {Set<string>} projectIds
 * @returns {boolean}
 */
function isKnownProjectDirectoryName(name, projectIds) {
  if (projectIds.has(name)) return true;
  return isSafeDirectoryKey(name) && LEGACY_PROJECT_ID_PATTERN.test(name) && name.length <= 120;
}

/**
 * 激活/构造时收紧 projects 私有根：
 *  - root 0700；
 *  - 已知根文件（projects.json、.corrupt-*、可识别临时残留）0600；
 *  - workspaces/ 0700，安全 key 的直接子目录 0700（不递归用户内容）；
 *  - 项目内容目录（projects.json / 显式 projectIds 里的 id，或旧 `prj_*` 形状）0700，
 *    instructions.md / AGENTS.md / memory/** 收紧（未知子项不触碰）；
 *  - trash/ 0700，真实条目目录、manifest.json、content/**、workspace/ 容器、purge-*.md 收紧。
 * 未知顶层条目、未知条目、未知符号链接不 chmod、不递归、不跟随。
 * 已有文件只改权限，绝不改内容。失败只记录 warn 并返回 false（不产生未处理 rejection）；
 * 写入不安全路径仍会在各入口 fail-closed。
 * @param {string} root projects 私有根（projectsRoot(config)）
 * @param {{ warn?: (message: string) => unknown } | undefined} [logger]
 * @param {{ projectIds?: Iterable<string> }} [options] 调用方已知的项目 id（缺省时安全读取 projects.json）
 * @returns {boolean}
 */
export function initializePrivateStorage(root, logger = console, options = {}) {
  try {
    const rootAbs = resolve(root);
    ensurePrivateDir(rootAbs, rootAbs);
    const projectIds = options?.projectIds
      ? new Set([...options.projectIds].filter(isSafeDirectoryKey))
      : readProjectIdsFromRoot(rootAbs);
    for (const entry of readdirSync(rootAbs, { withFileTypes: true })) {
      const name = String(entry.name);
      const full = join(rootAbs, name);
      if (isKnownRootFileName(name)) {
        tightenPrivateFile(full);
        continue;
      }
      if (name === "workspaces") {
        tightenWorkspacesDir(rootAbs, full);
        continue;
      }
      if (name === "trash") {
        tightenTrashDir(rootAbs, full);
        continue;
      }
      if (isKnownProjectDirectoryName(name, projectIds)) {
        const info = lstatOrNull(full);
        if (info === null) continue;
        assertRealDirInfo(full, info);
        chmodNoFollow(full, PRIVATE_DIR_MODE, "dir");
        tightenProjectContentDir(rootAbs, full);
      }
      // 其它顶层条目（.DS_Store、用户文件、未知目录、未知符号链接）：
      // 不 chmod、不递归、不跟随（由 root 0700 保护）。
    }
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      const result = logger?.warn?.(`[projects] unable to harden private storage: ${message}`);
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

/**
 * 无目录项目的专用工作区助手：`<root>/workspaces/<key>` 逐段守卫并收紧容器为 0700。
 * 只收紧目录容器，不递归 chmod/读取工作区内部用户文件。
 * @param {string} root
 * @param {unknown} projectId
 * @returns {string} 工作区绝对路径
 */
export function ensureProjectWorkspaceDirSync(root, projectId) {
  const rootAbs = resolve(root);
  const workspaceDir = resolve(projectWorkspaceDir(rootAbs, projectId));
  assertContained(rootAbs, workspaceDir);
  ensurePrivateDirSync(rootAbs, workspaceDir);
  return workspaceDir;
}

/**
 * 会话 cwd 的目录准备：无目录项目走 `ensureProjectWorkspaceDirSync`（私有工作区，0700）；
 * 绑定了用户目录的项目保持历史 `mkdirSync(cwd, { recursive: true })` 语义，绝不 chmod
 * 用户目录、也绝不把它当私有目录校验。
 * @param {string} dataRoot
 * @param {{ dirs?: unknown, id?: unknown }} project
 * @param {string} cwd
 * @returns {void}
 */
export function ensureProjectCwdSync(dataRoot, project, cwd) {
  const dirs = Array.isArray(project?.dirs)
    ? project.dirs.filter(
        (/** @type {unknown} */ dir) => typeof dir === "string" && dir.trim() !== "",
      )
    : [];
  if (dirs.length === 0) {
    ensureProjectWorkspaceDirSync(dataRoot, project?.id);
    return;
  }
  // 用户目录：保持原语义，只确保目录存在。
  mkdirSync(cwd, { recursive: true });
}

/**
 * 创建会话/定时任务前准备 cwd，返回可判定结果而不吞掉无目录项目的失败：
 *  - 无目录项目：`ensureProjectWorkspaceDirSync` 失败 → `{ok:false, reason:"workspace-unavailable"}`；
 *    调用方必须中止创建（不得把符号链接/不可用 workspace 交给宿主）。
 *  - 绑定用户目录：保持历史语义（mkdirSync 失败留给宿主 create 报真正原因）→ `{ok:true}`。
 * @param {string} dataRoot
 * @param {{ dirs?: unknown, id?: unknown }} project
 * @param {string} cwd
 * @returns {{ ok: true, reason: "" } | { ok: false, reason: "workspace-unavailable", detail: string }}
 */
export function prepareProjectCwdSync(dataRoot, project, cwd) {
  const dirs = Array.isArray(project?.dirs)
    ? project.dirs.filter(
        (/** @type {unknown} */ dir) => typeof dir === "string" && dir.trim() !== "",
      )
    : [];
  if (dirs.length > 0) {
    try {
      mkdirSync(cwd, { recursive: true });
    } catch {
      /* 用户目录：目录问题由宿主 create 报出真正原因（原语义） */
    }
    return { ok: true, reason: "" };
  }
  try {
    ensureProjectWorkspaceDirSync(dataRoot, project?.id);
    return { ok: true, reason: "" };
  } catch (error) {
    return {
      ok: false,
      reason: "workspace-unavailable",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * 列出并校验回收站根下的真实条目（文件或目录）：符号链接/特殊文件 fail-closed；
 * trash 根是符号链接时 readdirPrivateSync 直接抛稳定错误。返回名称与不跟随链接的字节数。
 * @param {string} root
 * @param {string} trashDir
 * @returns {{ names: string[], bytes: number }}
 */
export function inspectPrivateTrashEntriesSync(root, trashDir) {
  const rootAbs = resolve(root);
  const dirAbs = resolve(trashDir);
  assertPrivateRootSafeSync(rootAbs);
  assertContained(rootAbs, dirAbs);
  const names = [];
  let bytes = 0;
  for (const entry of readdirPrivateSync(rootAbs, dirAbs)) {
    const name = String(entry.name);
    const full = join(dirAbs, name);
    const info = lstatPrivateEntrySync(rootAbs, full);
    if (info === null) continue;
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) {
      throw new ProjectsStorageError(
        info.isSymbolicLink() ? "projects-storage-symlink" : "projects-storage-not-file",
        `refusing unsafe trash entry: ${name}`,
      );
    }
    names.push(name);
    bytes += privateTreeSizeSync(rootAbs, full);
  }
  return { names, bytes };
}

/**
 * 清空回收站根下的真实条目：先预检（符号链接/特殊文件在动手前 fail-closed），再逐项守卫删除。
 * @param {string} root
 * @param {string} trashDir
 * @returns {string[]} 已删除条目名
 */
export function clearPrivateTrashEntriesSync(root, trashDir) {
  const rootAbs = resolve(root);
  const dirAbs = resolve(trashDir);
  const { names } = inspectPrivateTrashEntriesSync(rootAbs, dirAbs);
  for (const name of names) {
    removePrivateEntrySync(rootAbs, join(dirAbs, name));
  }
  return names;
}

/**
 * 删除单个私有普通文件（缺失返回 false）：符号链接/非普通文件 fail-closed，不跟随也不删链接目标。
 * 硬链接只解除本目录项（不 chmod、不改外部 inode）。
 * @param {string} root
 * @param {string} file
 * @returns {boolean}
 */
export function removePrivateFileSync(root, file) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  if (!assertPrivateDirSync(rootAbs, dirname(fileAbs))) return false;
  const info = lstatOrNull(fileAbs);
  if (info === null) return false;
  if (info.isSymbolicLink()) {
    throw new ProjectsStorageError(
      "projects-storage-symlink",
      `refusing symlinked private storage file: ${fileAbs}`,
    );
  }
  if (!info.isFile()) {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      `private storage file is not a regular file: ${fileAbs}`,
    );
  }
  unlinkSync(fileAbs);
  return true;
}

/**
 * 不跟随符号链接地递归删除目录内容（内部符号链接只 unlink 链接本身，绝不进入目标）。
 * @param {string} dirAbs
 * @returns {void}
 */
function removeTreeNoFollow(dirAbs) {
  for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
    const full = join(dirAbs, entry.name);
    const info = lstatOrNull(full);
    if (info === null) continue;
    if (info.isSymbolicLink()) {
      unlinkSync(full);
      continue;
    }
    if (info.isDirectory()) {
      removeTreeNoFollow(full);
      continue;
    }
    unlinkSync(full);
  }
  rmdirSync(dirAbs);
}

/**
 * 删除私有根内的一个条目（普通文件或目录；缺失返回 false）。
 * 目标本身是符号链接时 fail-closed（绝不删除链接目标，也不把链接当目录进入）；
 * 目录内部符号链接只 unlink 链接本身（不跟随）。越界/父目录符号链接按守卫拒绝。
 * @param {string} root
 * @param {string} target
 * @returns {boolean}
 */
export function removePrivateEntrySync(root, target) {
  const rootAbs = resolve(root);
  const targetAbs = resolve(target);
  const rel = assertContained(rootAbs, targetAbs);
  if (rel === "") {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      "private storage entry path is the root itself",
    );
  }
  if (!assertPrivateDirSync(rootAbs, dirname(targetAbs))) return false;
  const info = lstatOrNull(targetAbs);
  if (info === null) return false;
  if (info.isSymbolicLink()) {
    throw new ProjectsStorageError(
      "projects-storage-symlink",
      `refusing symlinked private storage entry: ${targetAbs}`,
    );
  }
  if (info.isDirectory()) {
    removeTreeNoFollow(targetAbs);
    return true;
  }
  if (!info.isFile()) {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      `private storage entry is not a regular file or directory: ${targetAbs}`,
    );
  }
  unlinkSync(targetAbs);
  return true;
}

/**
 * 显式销毁（仅测试/显式"删除数据"动作）：只删除真实非 symlink 的私有根目录树。
 * 根是符号链接/非目录/文件系统根/用户主目录时 fail-closed；内部符号链接只 unlink 链接本身。
 * @param {string} root
 * @returns {void}
 */
export function removePrivateRootSync(root) {
  const rootAbs = resolve(root);
  assertPrivateRootSafeSync(rootAbs);
  const info = lstatOrNull(rootAbs);
  if (info === null) return;
  if (info.isSymbolicLink()) {
    throw new ProjectsStorageError(
      "projects-storage-symlink",
      `refusing symlinked private storage directory: ${rootAbs}`,
    );
  }
  if (!info.isDirectory()) {
    throw new ProjectsStorageError(
      "projects-storage-not-directory",
      `private storage directory is not a directory: ${rootAbs}`,
    );
  }
  removeTreeNoFollow(rootAbs);
}

/**
 * 在 root 内搬移一个文件/目录（回收站 drop/恢复、坏 JSON 隔离）。
 * 两侧父目录逐段收紧为 0700；源与目标若是符号链接或非普通条目拒绝（不搬入/搬出链接）。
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
  if (fromAbs === rootAbs || toAbs === rootAbs) {
    throw new ProjectsStorageError(
      "projects-storage-not-file",
      "refusing to move the private storage root itself",
    );
  }
  ensurePrivateDir(rootAbs, dirname(fromAbs));
  ensurePrivateDir(rootAbs, dirname(toAbs));
  for (const target of [fromAbs, toAbs]) {
    const info = lstatOrNull(target);
    if (info === null) continue;
    if (info.isSymbolicLink()) {
      throw new ProjectsStorageError(
        "projects-storage-symlink",
        `refusing symlinked private storage entry: ${target}`,
      );
    }
    if (!info.isDirectory() && !info.isFile()) {
      throw new ProjectsStorageError(
        "projects-storage-not-file",
        `private storage entry is not a regular file or directory: ${target}`,
      );
    }
  }
  renameSync(fromAbs, toAbs);
}
