// @ts-check
// advisor 的私有存储守卫（异步 API）：只作用于插件自有的 <dataRoot>/advisor 目录树与
// <dataRoot>/advisor.settings.json，不碰公共 dataRoot、root 以上路径或其它插件/用户文件。
// 目录 0700、文件 0600；已知路径的符号链接 / 非目录 / 非普通文件 fail-closed（不 chmod 目标、
// 不跟随），硬链接文件迁移时跳过、写入/追加/原子写时拒绝（避免改动 root 之外的同一 inode）。
// 规范副本 fs-atomic.js 只负责原子替换，不负责权限与符号链接校验：这里在写前逐段收紧父目录并
// 校验目标，再用它的 mode 选项写入文件。生命周期：service 构造时异步调用 initializePrivateStorage
// （失败只 warn，不阻断宿主启动）；每次读写也都走本模块复查权限边界，不依赖初始化完成。

import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readdir, rename } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { isTempSibling, serializeByPath, writeFileAtomic } from "./fs-atomic.js";
import { pluginDataDir } from "./paths.js";

/** 插件私有目录权限位（仅 <dataRoot>/advisor 目录树）。 */
const PRIVATE_DIR_MODE = 0o700;

/** 插件私有文件权限位（设置、账本、预算池、决策记录）。 */
const PRIVATE_FILE_MODE = 0o600;

/** 设置文件名（位于 dataRoot 下，是插件自有文件，但不在 advisor/ 目录内）。 */
const SETTINGS_FILE_NAME = "advisor.settings.json";

/** advisor/ 内允许迁移权限的已知文件名（不含临时残留，残留另按 isTempSibling 判定）。 */
const KNOWN_DIR_FILES = Object.freeze([
  "usage.jsonl",
  "usage.jsonl.1",
  "advice.jsonl",
  "decisions.jsonl",
  "decisions.jsonl.1",
  "budget.json",
]);

/** 私有存储路径不安全（符号链接、越界、目标类型不对或硬链接）时抛出的错误。 */
export class AdvisorStorageError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "AdvisorStorageError";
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
 * @param {(target: string) => Promise<import("node:fs").Stats | null>} [read] 测试可注入（生产用真实 lstat）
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
 * 创建私有目录；并发下 mkdir 可能报 EEXIST（另一个写者先创建）。绝不能只吞 EEXIST：
 * 必须重新 lstat 确认目标确实是真实目录，符号链接/非目录立即抛稳定存储错误（不 chmod 目标）。
 * 创建后立即被移除的极端竞态最多重试 3 次，仍消失则 fail-closed。
 * @param {string} target
 * @param {(target: string) => Promise<import("node:fs").Stats | null>} readLstat
 * @returns {Promise<import("node:fs").Stats>}
 */
async function mkdirPrivateDirVerified(target, readLstat) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await mkdir(target, { mode: PRIVATE_DIR_MODE });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      // 另一个并发者先创建了：落到下面重新 lstat 验证，不绕过符号链接/类型检查。
    }
    const info = await lstatOrNull(target, readLstat);
    if (info === null) {
      lastError = new AdvisorStorageError(
        "advisor-storage-not-directory",
        `private storage directory disappeared during creation: ${target}`,
      );
      continue;
    }
    if (info.isSymbolicLink()) {
      throw new AdvisorStorageError(
        "advisor-storage-symlink",
        `refusing symlinked private storage directory: ${target}`,
      );
    }
    if (!info.isDirectory()) {
      throw new AdvisorStorageError(
        "advisor-storage-not-directory",
        `private storage directory is not a directory: ${target}`,
      );
    }
    return info;
  }
  throw (
    lastError ??
    new AdvisorStorageError(
      "advisor-storage-not-directory",
      `private storage directory could not be created: ${target}`,
    )
  );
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
    throw new AdvisorStorageError(
      "advisor-storage-outside-root",
      `private storage path escapes its root: ${target}`,
    );
  }
  return rel;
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
    if (info.isSymbolicLink()) {
      throw new AdvisorStorageError(
        "advisor-storage-symlink",
        `refusing symlinked private storage directory: ${current}`,
      );
    }
    if (!info.isDirectory()) {
      throw new AdvisorStorageError(
        "advisor-storage-not-directory",
        `private storage directory is not a directory: ${current}`,
      );
    }
  }
  return true;
}

/**
 * 通过已打开的 fd 改权限：O_NOFOLLOW 保证即使检查后被换成符号链接也绝不 chmod 链接目标。
 * 打开后再按 fd 复查类型（文件还要复查 nlink === 1）才 fchmod。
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
      throw new AdvisorStorageError(
        "advisor-storage-symlink",
        `refusing symlinked private storage ${kind}: ${target}`,
      );
    }
    if (kind === "dir" && errorCode(error) === "ENOTDIR") {
      throw new AdvisorStorageError(
        "advisor-storage-not-directory",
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
        throw new AdvisorStorageError(
          "advisor-storage-not-directory",
          `private storage directory is not a directory: ${target}`,
        );
      }
    } else {
      if (!info.isFile()) {
        throw new AdvisorStorageError(
          "advisor-storage-not-file",
          `private storage file is not a regular file: ${target}`,
        );
      }
      if (info.nlink !== 1) {
        throw new AdvisorStorageError(
          "advisor-storage-hardlink",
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
 * 创建并收紧插件私有目录为 0700（root 本身或 root 内任意深度的目录）。
 * 从 root 到目标逐段 lstat：符号链接 / 非目录 fail-closed；缺失段以 0700 创建并显式收紧。
 * 创建走 mkdirPrivateDirVerified：并发 EEXIST 后会重新 lstat 确认真实目录，不会绕过类型/符号链接检查。
 * 公共 dataRoot（root 的父目录）缺失时按默认权限创建，存在的公共目录绝不 chmod。
 * @param {string} root 插件私有根（信任边界）
 * @param {string} dir 必须位于 root 内
 * @param {{ lstat?: (target: string) => Promise<import("node:fs").Stats | null> }} [io] 测试可注入 lstat（生产不传）
 * @returns {Promise<void>}
 */
export async function ensurePrivateDir(root, dir, io = {}) {
  const rootAbs = resolve(root);
  const dirAbs = resolve(dir);
  const rel = assertContained(rootAbs, dirAbs);
  const readLstat = io.lstat ?? lstat;
  const rootInfo = await lstatOrNull(rootAbs, readLstat);
  if (rootInfo === null) {
    // dataRoot 属于宿主：缺失时让 mkdir 走默认权限，不套用 0700。
    await mkdir(dirname(rootAbs), { recursive: true });
    await mkdirPrivateDirVerified(rootAbs, readLstat);
  } else {
    if (rootInfo.isSymbolicLink()) {
      throw new AdvisorStorageError(
        "advisor-storage-symlink",
        `refusing symlinked private storage directory: ${rootAbs}`,
      );
    }
    if (!rootInfo.isDirectory()) {
      throw new AdvisorStorageError(
        "advisor-storage-not-directory",
        `private storage directory is not a directory: ${rootAbs}`,
      );
    }
  }
  await chmodNoFollow(rootAbs, PRIVATE_DIR_MODE, "dir");
  const parts = rel === "" ? [] : rel.split(sep);
  let current = rootAbs;
  for (const part of parts) {
    current = join(current, part);
    const info = await lstatOrNull(current, readLstat);
    if (info === null) {
      await mkdirPrivateDirVerified(current, readLstat);
    } else {
      if (info.isSymbolicLink()) {
        throw new AdvisorStorageError(
          "advisor-storage-symlink",
          `refusing symlinked private storage directory: ${current}`,
        );
      }
      if (!info.isDirectory()) {
        throw new AdvisorStorageError(
          "advisor-storage-not-directory",
          `private storage directory is not a directory: ${current}`,
        );
      }
    }
    await chmodNoFollow(current, PRIVATE_DIR_MODE, "dir");
  }
}

/**
 * 非创建型目录读守卫：逐段 lstat，返回目录是否存在；越界/符号链接/非目录抛稳定存储错误。
 * 不创建目录、不改权限、不跟随符号链接。root 缺失或任一目录段缺失返回 false。
 * @param {string} root
 * @param {string} dir
 * @returns {Promise<boolean>}
 */
export async function assertPrivateDir(root, dir) {
  const rootAbs = resolve(root);
  const dirAbs = resolve(dir);
  assertContained(rootAbs, dirAbs);
  return inspectDirPath(rootAbs, dirAbs);
}

/**
 * 校验现有文件目标：不能是符号链接、目录或其它非普通文件；不存在返回 null。
 * 写入/覆盖/追加/原子写时同时拒绝 nlink > 1 的硬链接（避免改到 root 之外的同一 inode）。
 * @param {string} file
 * @param {{ rejectHardlinks?: boolean }} [options]
 * @returns {Promise<import("node:fs").Stats | null>}
 */
async function inspectFileTarget(file, options = {}) {
  const info = await lstatOrNull(file);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    throw new AdvisorStorageError(
      "advisor-storage-symlink",
      `refusing symlinked private storage file: ${file}`,
    );
  }
  if (!info.isFile()) {
    throw new AdvisorStorageError(
      "advisor-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
  if (options.rejectHardlinks === true && info.nlink > 1) {
    throw new AdvisorStorageError(
      "advisor-storage-hardlink",
      `refusing hard-linked private storage file: ${file}`,
    );
  }
  return info;
}

/**
 * 打开私有文件，把 ELOOP 归一成稳定存储错误（检查后被换成符号链接的竞态也拒绝）。
 * @param {string} file
 * @param {number} flags
 * @returns {Promise<import("node:fs/promises").FileHandle>}
 */
async function openPrivateFile(file, flags) {
  try {
    return await open(file, flags, PRIVATE_FILE_MODE);
  } catch (error) {
    if (errorCode(error) === "ELOOP") {
      throw new AdvisorStorageError(
        "advisor-storage-symlink",
        `refusing symlinked private storage file: ${file}`,
      );
    }
    throw error;
  }
}

/**
 * 通过 fd 复查刚打开的是普通文件且不是硬链接，再显式收紧为 0600（写之前调用：
 * 竞态下也不会改动外部 inode 的内容或权限）。
 * @param {import("node:fs/promises").FileHandle} handle
 * @param {string} file
 * @returns {Promise<void>}
 */
async function prepareOpenFile(handle, file) {
  const info = await handle.stat();
  if (!info.isFile()) {
    throw new AdvisorStorageError(
      "advisor-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
  if (info.nlink > 1) {
    throw new AdvisorStorageError(
      "advisor-storage-hardlink",
      `refusing hard-linked private storage file: ${file}`,
    );
  }
  if (process.platform !== "win32") await handle.chmod(PRIVATE_FILE_MODE);
}

/**
 * 写前复查父目录与目标文件：父目录逐段收紧为 0700，目标拒绝符号链接 / 非普通文件 / 硬链接。
 * @param {string} root
 * @param {string} file
 * @returns {Promise<void>}
 */
async function ensurePrivateFile(root, file) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new AdvisorStorageError(
      "advisor-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  await ensurePrivateDir(rootAbs, dirname(fileAbs));
  await inspectFileTarget(fileAbs, { rejectHardlinks: true });
}

/**
 * 原始写入口：先收紧父目录并校验目标，再原子替换为 0600 文件（新建/覆盖写都适用）。
 * 现有符号链接、非普通文件、nlink > 1 的硬链接都拒绝（不改动目标/外部 inode）。
 * @param {string} root 插件私有根（信任边界）
 * @param {string} file 必须位于 root 内
 * @param {string | Uint8Array} data
 * @param {number} [mode]
 * @returns {Promise<void>}
 */
export async function writePrivateFileAtomic(root, file, data, mode = PRIVATE_FILE_MODE) {
  await ensurePrivateFile(root, file);
  await writeFileAtomic(resolve(file), data, { mode });
}

/**
 * 插件私有 JSON 的原子写（父目录 0700、文件 0600）。
 * @param {string} root
 * @param {string} file
 * @param {unknown} value
 * @returns {Promise<void>}
 */
export async function writePrivateJsonAtomic(root, file, value) {
  await writePrivateFileAtomic(root, file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * 读前校验（不创建目录、不改权限）：返回目标普通文件是否存在；符号链接/越界/非普通文件抛错。
 * 硬链接读取不拒绝（读不改 inode 内容或权限，与迁移跳过/写入拒绝的分工一致）。
 * @param {string} root
 * @param {string} file
 * @returns {Promise<boolean>}
 */
export async function assertPrivateReadable(root, file) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new AdvisorStorageError(
      "advisor-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  if (!(await inspectDirPath(rootAbs, dirname(fileAbs)))) return false;
  return (await inspectFileTarget(fileAbs)) !== null;
}

/**
 * 受守卫的文本读取：缺失或目录缺失返回 null；符号链接/越界/非普通文件抛稳定存储错误。
 * 用 O_NOFOLLOW 打开并按 fd 复查类型，检查后被换成符号链接也不会跟随目标。
 * @param {string} root
 * @param {string} file
 * @returns {Promise<{ text: string, size: number } | null>}
 */
export async function readPrivateFile(root, file) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  const rel = assertContained(rootAbs, fileAbs);
  if (rel === "") {
    throw new AdvisorStorageError(
      "advisor-storage-not-file",
      "private storage file path is the root itself",
    );
  }
  if (!(await inspectDirPath(rootAbs, dirname(fileAbs)))) return null;
  if ((await inspectFileTarget(fileAbs)) === null) return null;
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(fileAbs, flags);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    if (errorCode(error) === "ELOOP") {
      throw new AdvisorStorageError(
        "advisor-storage-symlink",
        `refusing symlinked private storage file: ${fileAbs}`,
      );
    }
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new AdvisorStorageError(
        "advisor-storage-not-file",
        `private storage file is not a regular file: ${fileAbs}`,
      );
    }
    const buffer = await handle.readFile();
    return { text: buffer.toString("utf8"), size: info.size };
  } finally {
    await handle.close();
  }
}

/**
 * 受守卫的 JSONL 读取：缺失返回 []，坏行跳过（与规范副本 readJsonLines 同口径），
 * 符号链接/越界/非普通文件抛稳定存储错误。
 * @param {string} root
 * @param {string} file
 * @returns {Promise<any[]>}
 */
export async function readPrivateJsonLines(root, file) {
  const data = await readPrivateFile(root, file);
  if (data === null) return [];
  /** @type {any[]} */
  const out = [];
  for (const line of data.text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed !== null && typeof parsed === "object") out.push(parsed);
    } catch {
      // 跳过坏行：一行脏数据不该毁掉整份决策记录（与 canonical readJsonLines 一致）。
    }
  }
  return out;
}

/**
 * 追加一行 JSON 到私有文件：父目录逐段收紧为 0700，目标以 O_NOFOLLOW + O_APPEND + 0600 打开
 * 并按 fd 复查类型/nlink 后 fchmod，再写一行。保留原 appendJsonLine 的滚动语义：
 * 超过 rotateBytes 先 rename 到 rotateTo；滚动失败（目标不安全、平台不允许覆盖等）继续往旧文件追加。
 * 与 canonical 一样按目标路径进 serializeByPath 队列；滚动源先收紧为 0600，旧文件改名后也是 0600。
 * @param {string} root
 * @param {string} file
 * @param {unknown} value
 * @param {{ rotateBytes?: number, rotateTo?: string }} [options]
 * @returns {Promise<void>}
 */
export function appendPrivateJsonLine(root, file, value, options = {}) {
  const rootAbs = resolve(root);
  const fileAbs = resolve(file);
  return serializeByPath(fileAbs, async () => {
    const rel = assertContained(rootAbs, fileAbs);
    if (rel === "") {
      throw new AdvisorStorageError(
        "advisor-storage-not-file",
        "private storage file path is the root itself",
      );
    }
    await ensurePrivateDir(rootAbs, dirname(fileAbs));
    const rotateBytes = Number(options.rotateBytes ?? 0) || 0;
    if (rotateBytes > 0) {
      const info = await inspectFileTarget(fileAbs, { rejectHardlinks: true });
      if (info !== null && info.size > rotateBytes) {
        // 滚动源先收紧为 0600：改名到 .1 的文件保持私有权限（即使激活迁移还没跑到）。
        await chmodNoFollow(fileAbs, PRIVATE_FILE_MODE, "file");
        const rotateTo = resolve(options.rotateTo ?? `${fileAbs}.1`);
        try {
          assertContained(rootAbs, rotateTo);
          if (rotateTo === fileAbs) {
            throw new AdvisorStorageError(
              "advisor-storage-not-file",
              "private storage rotation target is the source itself",
            );
          }
          await ensurePrivateDir(rootAbs, dirname(rotateTo));
          await inspectFileTarget(rotateTo, { rejectHardlinks: true });
          await rename(fileAbs, rotateTo);
        } catch {
          // 滚动失败不该让本次记录丢掉：继续往旧文件追加（canonical appendJsonLine 的语义）。
        }
      }
    }
    await inspectFileTarget(fileAbs, { rejectHardlinks: true });
    const flags =
      fsConstants.O_WRONLY |
      fsConstants.O_CREAT |
      fsConstants.O_APPEND |
      (fsConstants.O_NOFOLLOW ?? 0);
    const handle = await openPrivateFile(fileAbs, flags);
    try {
      await prepareOpenFile(handle, fileAbs);
      await handle.writeFile(`${JSON.stringify(value)}\n`, "utf8");
    } finally {
      await handle.close();
    }
  });
}

/**
 * 读取 dataRoot 下的 advisor 设置文件：缺失返回 null；设置文件本身是符号链接/非普通文件时
 * 抛稳定存储错误（不跟随、不 chmod 目标）。不检查公共 dataRoot 本身（root 以上不检查）。
 * @param {string} dataRoot
 * @returns {Promise<string | null>}
 */
export async function readPrivateSettingsFile(dataRoot) {
  const rootAbs = resolve(dataRoot);
  const fileAbs = join(rootAbs, SETTINGS_FILE_NAME);
  const info = await lstatOrNull(fileAbs);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    throw new AdvisorStorageError(
      "advisor-storage-symlink",
      `refusing symlinked private storage file: ${fileAbs}`,
    );
  }
  if (!info.isFile()) {
    throw new AdvisorStorageError(
      "advisor-storage-not-file",
      `private storage file is not a regular file: ${fileAbs}`,
    );
  }
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(fileAbs, flags);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    if (errorCode(error) === "ELOOP") {
      throw new AdvisorStorageError(
        "advisor-storage-symlink",
        `refusing symlinked private storage file: ${fileAbs}`,
      );
    }
    throw error;
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) {
      throw new AdvisorStorageError(
        "advisor-storage-not-file",
        `private storage file is not a regular file: ${fileAbs}`,
      );
    }
    const buffer = await handle.readFile();
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

/**
 * 原子写 dataRoot 下的 advisor 设置文件（0600）：public dataRoot 缺失时按默认权限创建，
 * 已存在（包括经符号链接的路径）绝不 chmod；设置文件现有符号链接/非普通文件/硬链接拒绝。
 * @param {string} dataRoot
 * @param {unknown} value
 * @returns {Promise<void>}
 */
export async function writePrivateSettingsJsonAtomic(dataRoot, value) {
  const rootAbs = resolve(dataRoot);
  const fileAbs = join(rootAbs, SETTINGS_FILE_NAME);
  // dataRoot 属于宿主：缺失时按默认权限创建，已存在时 mkdir 为 no-op，绝不 chmod。
  await mkdir(rootAbs, { recursive: true });
  await inspectFileTarget(fileAbs, { rejectHardlinks: true });
  await writeFileAtomic(fileAbs, `${JSON.stringify(value, null, 2)}\n`, {
    mode: PRIVATE_FILE_MODE,
  });
}

/**
 * advisor/ 内文件名是否属于已知私有文件（含其临时残留；isTempSibling 模式且前缀属于已知文件）。
 * 未知条目（.DS_Store、用户误放文件、未知目录/符号链接）不属于迁移范围。
 * @param {string} name
 * @returns {boolean}
 */
function isKnownDirFileName(name) {
  for (const known of KNOWN_DIR_FILES) {
    if (name === known) return true;
    if (name.startsWith(`${known}.`) && isTempSibling(name)) return true;
  }
  return false;
}

/**
 * dataRoot 顶层的设置文件名是否属于插件自有范围：设置文件本身或其可识别的原子写临时残留。
 * 其它插件/用户文件（包括未知符号链接）不迁移。
 * @param {string} name
 * @returns {boolean}
 */
function isKnownSettingsName(name) {
  return (
    name === SETTINGS_FILE_NAME ||
    (name.startsWith(`${SETTINGS_FILE_NAME}.`) && isTempSibling(name))
  );
}

/**
 * 只收紧单个已知私有文件：符号链接/非普通文件 fail-closed（不跟随、不改目标）；
 * 硬链接跳过（chmod inode 会误伤 advisor 目录外的同一 inode）。只改权限，不改内容。
 * @param {string} file
 * @returns {Promise<void>}
 */
async function tightenKnownFile(file) {
  const info = await lstatOrNull(file);
  if (info === null) return;
  if (info.isSymbolicLink()) {
    throw new AdvisorStorageError(
      "advisor-storage-symlink",
      `refusing symlinked private storage file: ${file}`,
    );
  }
  if (!info.isFile()) {
    throw new AdvisorStorageError(
      "advisor-storage-not-file",
      `private storage file is not a regular file: ${file}`,
    );
  }
  if (info.nlink > 1) return;
  await chmodNoFollow(file, PRIVATE_FILE_MODE, "file");
}

/**
 * 激活/初始化时收紧 advisor 私有存储：<dataRoot>/advisor 为 0700，其内已知私有文件与
 * 可识别的临时残留为 0600；<dataRoot>/advisor.settings.json 及其临时残留为 0600。
 * 只改权限、不改内容；未知顶层/未知 advisor 条目（包括未知符号链接）不 chmod、不递归、不跟随；
 * 已知路径的符号链接/非目录/非普通文件 fail-closed（返回 false 并 warn）；硬链接跳过。
 * 失败只记录 warn 并返回 false：绝不抛出未处理 rejection，也不阻断 AdvisorService 启动。
 * @param {string} dataRoot
 * @param {{ warn?: (message: string) => unknown }} [logger]
 * @returns {Promise<boolean>}
 */
export async function initializePrivateStorage(dataRoot, logger = console) {
  try {
    const rootAbs = pluginDataDir(resolve(dataRoot));
    await ensurePrivateDir(rootAbs, rootAbs);
    for (const entry of await readdir(rootAbs, { withFileTypes: true })) {
      if (!isKnownDirFileName(entry.name)) continue;
      // 其它条目（.DS_Store、用户文件、未知目录、未知符号链接）：不 chmod、不递归、不跟随。
      await tightenKnownFile(join(rootAbs, entry.name));
    }
    const dataRootAbs = resolve(dataRoot);
    for (const entry of await readdir(dataRootAbs, { withFileTypes: true })) {
      if (!isKnownSettingsName(entry.name)) continue;
      await tightenKnownFile(join(dataRootAbs, entry.name));
    }
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      // await 同时覆盖同步抛错与返回 rejected Promise 的 logger.warn。
      await logger?.warn?.(`[advisor] unable to harden private storage: ${message}`);
    } catch {
      // 日志钩子自身失败也不能变成未处理的 rejection；初始化失败仍由返回值 false 表示。
    }
    return false;
  }
}
