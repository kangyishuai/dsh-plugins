// @ts-check
// artifacts store 的受守卫文件系统适配层：把目录布局（meta.json、notes.json、vN.<ext>）
// 映射到 private-storage.js 的两个信任区域（artifacts / trash）。它不包含业务规则
// （归档、版本重试、筛选），只负责 0600 原子写、独占发布、守卫读取、搬移与删除。
// 依赖方向：store.js → artifact-storage-io.js → private-storage.js / artifact-meta.js / annotations.js；
// 本模块不直接 import node:fs，所有私有路径都经 private-storage 守卫（每次操作都复查，不依赖初始化）。
import { dirname, join, resolve } from "node:path";

import { normalizeNotes } from "./annotations.js";
import { isSafeArtifactId, META_SCHEMA, normalizeMeta } from "./artifact-meta.js";
import { ArtifactError } from "./artifact-types.js";
import { artifactsDir, artifactsTrashDir } from "./paths.js";
import {
  ArtifactsStorageError,
  ensurePrivateAreaDir,
  lstatPrivateAreaEntry,
  movePrivateAreaEntry,
  publishPrivateAreaFileExclusive,
  readdirPrivateArea,
  readPrivateAreaFileBytes,
  removePrivateAreaEntry,
  writePrivateAreaJsonAtomic,
} from "./private-storage.js";

/** 文件系统内部错误码（EACCES/ENOSPC/EIO…）的形状；不向调用方透出绝对路径。 */
const FS_ERROR_CODE = /^[A-Z][A-Z0-9_]*$/u;

/**
 * 异常 → 对外安全失败信息（library 与 tool 共用）：
 *  - ArtifactError 保留契约 code/message/reason；
 *  - ArtifactsStorageError（symlink/硬链接/越界/类型不对）统一 artifacts/failed，
 *    message 不含本机绝对路径或内部存储细节；
 *  - 带 fs 错误码的内部错误统一 artifacts/failed，只保留错误码，不带路径/系统调用细节；
 *  - 其它非 ArtifactError（包括无 .code 的 Error/字符串）也统一 artifacts/failed，
 *    使用固定通用文案，不返回原始 message（避免泄漏绝对路径/内部细节）。
 * @param {unknown} error
 * @returns {{ code: string, message: string, reason?: string }}
 */
export function describeArtifactFailure(error) {
  if (error instanceof ArtifactError) {
    return {
      code: error.code,
      message: error.message,
      ...(typeof error.reason === "string" ? { reason: error.reason } : {}),
    };
  }
  if (error instanceof ArtifactsStorageError) {
    return {
      code: "artifacts/failed",
      message: "artifact private storage is unavailable or unsafe",
    };
  }
  const code =
    typeof (/** @type {any} */ (error)?.code) === "string" ? /** @type {any} */ (error).code : "";
  if (FS_ERROR_CODE.test(code)) {
    return { code: "artifacts/failed", message: `artifact filesystem operation failed (${code})` };
  }
  return { code: "artifacts/failed", message: "artifact operation failed" };
}

/**
 * 校验并返回 id；不合法就抛 `artifacts/invalid`（调用方按 §8.4 的信封处理）。
 * `base` 给了就再核对一次 `dirname(join(base, id)) === base`（纵深防御）。
 * @param {unknown} id
 * @param {string} [base]
 * @returns {string}
 */
export function assertSafeArtifactId(id, base) {
  const text = typeof id === "string" ? id : "";
  if (!isSafeArtifactId(text))
    throw new ArtifactError(
      "artifacts/invalid",
      `unsafe artifact id: ${text === "" ? "(empty)" : text}`,
    );
  if (base !== undefined && dirname(join(base, text)) !== base) {
    throw new ArtifactError("artifacts/invalid", `artifact id escapes the store root: ${text}`);
  }
  return text;
}

/** @param {string} dataRoot @param {"artifacts" | "trash"} area @param {string} rel */
async function readAreaText(dataRoot, area, rel) {
  const bytes = await readPrivateAreaFileBytes(dataRoot, area, rel);
  return bytes === null ? null : bytes.toString("utf8");
}

/**
 * @param {{ root: string }} options
 */
export function createArtifactStorageIo({ root }) {
  const dataRoot = resolve(root);
  const dir = artifactsDir(dataRoot);
  const trashDir = artifactsTrashDir(dataRoot);

  /** @param {"artifacts" | "trash"} area */
  const baseOf = (area) => (area === "trash" ? trashDir : dir);

  /**
   * @param {"artifacts" | "trash"} area
   * @param {string} id
   * @returns {Promise<import("./artifact-types.js").ArtifactMeta | undefined>}
   */
  async function readMetaFrom(area, id) {
    const safe = assertSafeArtifactId(id, baseOf(area));
    const text = await readAreaText(dataRoot, area, join(safe, "meta.json"));
    if (text === null) return undefined;
    try {
      return normalizeMeta(JSON.parse(text));
    } catch {
      return undefined;
    }
  }

  /** @param {string} id */
  async function readMeta(id) {
    return readMetaFrom("artifacts", id);
  }

  /**
   * @param {string} id
   * @param {import("./artifact-types.js").ArtifactMeta} meta
   * @returns {Promise<void>}
   */
  async function writeMeta(id, meta) {
    const safe = assertSafeArtifactId(id, dir);
    await writePrivateAreaJsonAtomic(dataRoot, "artifacts", join(safe, "meta.json"), {
      ...meta,
      schema: META_SCHEMA,
    });
  }

  /**
   * 读批注：没有文件 = 空数组；解析失败抛错（绝不返回空数组假装"没有批注"）；
   * 符号链接/非普通/越界由守卫抛稳定存储错误。
   * @param {string} id
   * @returns {Promise<import("./annotations.js").ArtifactNote[]>}
   */
  async function readNotes(id) {
    const meta = await readMeta(id);
    if (meta === undefined)
      throw new ArtifactError("artifacts/not-found", `unknown artifact: ${id}`);
    const safe = assertSafeArtifactId(id, dir);
    const raw = await readAreaText(dataRoot, "artifacts", join(safe, "notes.json"));
    if (raw === null) return [];
    try {
      return normalizeNotes(JSON.parse(raw));
    } catch (error) {
      throw new ArtifactError(
        "artifacts/failed",
        `notes.json is unreadable for ${id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * @param {string} id
   * @param {import("./annotations.js").ArtifactNote[]} notes
   * @returns {Promise<void>}
   */
  async function writeNotes(id, notes) {
    const meta = await readMeta(id);
    if (meta === undefined)
      throw new ArtifactError("artifacts/not-found", `unknown artifact: ${id}`);
    const safe = assertSafeArtifactId(id, dir);
    await writePrivateAreaJsonAtomic(
      dataRoot,
      "artifacts",
      join(safe, "notes.json"),
      normalizeNotes(notes),
    );
  }

  /** @param {"artifacts" | "trash"} area @param {string} [relDir] */
  async function ensureDir(area, relDir = "") {
    await ensurePrivateAreaDir(dataRoot, area, relDir);
  }

  /** @param {"artifacts" | "trash"} area @param {string} [relDir] */
  async function listDir(area, relDir = "") {
    return readdirPrivateArea(dataRoot, area, relDir);
  }

  /** @param {"artifacts" | "trash"} area @param {string} rel */
  async function lstatEntry(area, rel) {
    return lstatPrivateAreaEntry(dataRoot, area, rel);
  }

  /**
   * @param {string} id
   * @param {number} version
   * @param {string} ext
   * @param {Buffer} data
   * @returns {Promise<void>}
   */
  async function publishVersion(id, version, ext, data) {
    const safe = assertSafeArtifactId(id, dir);
    await publishPrivateAreaFileExclusive(
      dataRoot,
      "artifacts",
      join(safe, `v${version}.${ext}`),
      data,
    );
  }

  /** @param {string} id @returns {Promise<number>} */
  async function maxVersionOnDisk(id) {
    const safe = assertSafeArtifactId(id, dir);
    const entries = await readdirPrivateArea(dataRoot, "artifacts", safe);
    let max = 0;
    for (const entry of entries) {
      const match = /^v(\d+)\.[a-z0-9]{1,8}$/u.exec(entry.name);
      if (match === null) continue;
      const version = Number(match[1]);
      if (Number.isInteger(version) && version > max) max = version;
    }
    return max;
  }

  /**
   * @param {string} id
   * @param {number} version
   * @param {string} ext
   * @returns {Promise<Buffer | null>}
   */
  async function readVersionBytes(id, version, ext) {
    const safe = assertSafeArtifactId(id, dir);
    return readPrivateAreaFileBytes(dataRoot, "artifacts", join(safe, `v${version}.${ext}`));
  }

  /** @param {string} id @param {string} key */
  async function moveArtifactToTrash(id, key) {
    const safeId = assertSafeArtifactId(id, dir);
    const safeKey = assertSafeArtifactId(key, trashDir);
    await movePrivateAreaEntry(dataRoot, "artifacts", safeId, "trash", safeKey);
  }

  /** @param {string} key @param {string} id */
  async function moveTrashToArtifact(key, id) {
    const safeKey = assertSafeArtifactId(key, trashDir);
    const safeId = assertSafeArtifactId(id, dir);
    await movePrivateAreaEntry(dataRoot, "trash", safeKey, "artifacts", safeId);
  }

  /** @param {string} key @returns {Promise<boolean>} */
  async function removeTrashEntry(key) {
    const safeKey = assertSafeArtifactId(key, trashDir);
    return removePrivateAreaEntry(dataRoot, "trash", safeKey);
  }

  return {
    root: dir,
    trashRoot: trashDir,
    readMeta,
    readMetaFrom,
    writeMeta,
    readNotes,
    writeNotes,
    ensureDir,
    listDir,
    lstatEntry,
    publishVersion,
    maxVersionOnDisk,
    readVersionBytes,
    moveArtifactToTrash,
    moveTrashToArtifact,
    removeTrashEntry,
  };
}
