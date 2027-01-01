// @ts-check
// 删除项目的安全逻辑：回收站路径、影响面汇总、可恢复性判定。纯函数、零 I/O。
// 依据 ADR 0002：默认移入回收站、必须能说清影响面、支持 dry-run、写审计。

import { createHash } from "node:crypto";

/** 回收站目录名（放在数据根下，和元数据文件同级）。 */
export const TRASH_DIR = "trash";

/**
 * 回收站单段条目名上限：UTF-16 长度与 UTF-8 字节长度都不超过 255（常见文件系统的 NAME_MAX）。
 * `trashDirFor` 自己生成的名字更短（≤200，见 `MAX_GENERATED_TRASH_ENTRY_NAME`）；这个上限
 * 用于兼容 0.12.7 期间/之前已存在但 >200 的旧条目，以及私有存储迁移识别。
 */
export const MAX_TRASH_ENTRY_NAME = 255;

/** trashDirFor 生成 `<encodedId>-<safeStamp>` 时的条目名上限；超过就改用定长 hash 条目名。 */
const MAX_GENERATED_TRASH_ENTRY_NAME = 200;

/** hash 条目名：`h~<sha256(projectId)>-<safeStamp>`，全 ASCII、定长 91 字符。 */
const HASHED_TRASH_ID_PREFIX = "h~";
const HASHED_TRASH_ID_PATTERN = /^h~[0-9a-f]{64}(?:-|$)/u;
const HASHED_TRASH_ENTRY_PATTERN = /^h~[0-9a-f]{64}-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/u;

/** 不需要转义的常规 id 字符集：这类 id 的文件名与旧版本逐字符兼容。 */
const PLAIN_TRASH_ID_PATTERN = /^[A-Za-z0-9_-]+$/u;

/**
 * trashDirFor 接受的合法项目 id：与 store 的 `isSafeRecordKey` 同口径
 * （非空、非 `.`/`..`、≤120、不含路径分隔符/控制字符）。
 * @param {unknown} value
 * @returns {boolean}
 */
function isSafeProjectId(value) {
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
 * 可逆编码项目 id：常规 `[A-Za-z0-9_-]` 保持原文件名；其它 UTF-8 字节转义为 `~HH`。
 * `~` 不在常规字符集里，因此编码后的名字不会与常规 id 冲突。
 * @param {string} id
 * @returns {string}
 */
function encodeTrashProjectId(id) {
  if (PLAIN_TRASH_ID_PATTERN.test(id)) return id;
  let out = "";
  for (const byte of Buffer.from(id, "utf8")) {
    const ch = String.fromCharCode(byte);
    if (PLAIN_TRASH_ID_PATTERN.test(ch)) out += ch;
    else out += `~${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/**
 * 解码 encodeTrashProjectId 的结果；没有 `~` 的旧式/常规名字原样返回（兼容旧目录）。
 * @param {string} encoded
 * @returns {string}
 */
function decodeTrashProjectId(encoded) {
  if (!encoded.includes("~")) return encoded;
  /** @type {number[]} */
  const bytes = [];
  for (let index = 0; index < encoded.length; ) {
    const hex = encoded.slice(index + 1, index + 3);
    if (encoded[index] === "~" && /^[0-9A-Fa-f]{2}$/u.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      index += 3;
      continue;
    }
    const codePoint = encoded.codePointAt(index) ?? 0;
    bytes.push(...Buffer.from(String.fromCodePoint(codePoint), "utf8"));
    index += codePoint > 0xffff ? 2 : 1;
  }
  return Buffer.from(bytes).toString("utf8");
}

/**
 * @param {string} projectId
 * @returns {string} sha256 hex（64 字符）
 */
function hashTrashProjectId(projectId) {
  return createHash("sha256").update(projectId, "utf8").digest("hex");
}

/**
 * 是否是 `trashDirFor` 为超长项目 id 生成的定长 hash 条目名
 * `h~<sha256(projectId)>-<safeStamp>`。hash 名不可反解，真实项目 id 只能从 manifest.json 读。
 * @param {unknown} value
 * @returns {boolean}
 */
export function isHashedTrashEntryName(value) {
  return HASHED_TRASH_ENTRY_PATTERN.test(String(value ?? ""));
}

/**
 * 一个项目的回收站条目目录。
 * 常规/可逆转义后的条目名 ≤200 时保持 `<encodedId>-<safeStamp>`（逐字符兼容旧格式）；
 * 超过时改用定长 hash 条目名 `h~<sha256(projectId)>-<safeStamp>`（真实 id 由 manifest.json
 * 记录）。两种情况都不会生成超过 200 字符的条目名，也不会截断 id 造成碰撞。
 * @param {{ dataRoot: string, projectId: string, now?: number }} input
 * @returns {string}
 */
export function trashDirFor(input) {
  const dataRoot = String(input?.dataRoot ?? "").replace(/\/+$/u, "");
  if (dataRoot === "") throw new Error("projects: trashDirFor requires dataRoot");
  const rawId = String(input?.projectId ?? "");
  // 只接受 store 口径的合法 id；空格/Emoji/Unicode 等都通过可逆 `~HH` 转义保留。
  if (!isSafeProjectId(rawId)) throw new Error("projects: trashDirFor requires projectId");
  const projectId = encodeTrashProjectId(rawId);
  const stamp = new Date(
    Number.isFinite(input?.now) ? Number(input.now) : Date.now(),
  ).toISOString();
  const safeStamp = stamp.replace(/[:.]/gu, "-");
  const legacyName = `${projectId}-${safeStamp}`;
  const entryName =
    legacyName.length <= MAX_GENERATED_TRASH_ENTRY_NAME
      ? legacyName
      : `${HASHED_TRASH_ID_PREFIX}${hashTrashProjectId(rawId)}-${safeStamp}`;
  return `${dataRoot}/${TRASH_DIR}/${entryName}`;
}

/**
 * 汇总「删除这个项目会影响什么」。数字全部由调用方给，函数只负责表述与兜底。
 * ADR 0002 要求：数量 · 体积 · 是否在跑 · 能否恢复，四件都要能说清。
 * @param {{threads: {state?: string}[], contentBytes: number, hasContentDir: boolean, name: string, worktrees?: any[], hostScheduleCount?: number}} input
 * @returns {{
 *   threadCount: number,
 *   liveThreadCount: number,
 *   worktreeCount: number,
 *   hostScheduleCount: number,
 *   contentBytes: number,
 *   hasContentDir: boolean,
 *   restorable: true,
 *   summary: string,
 * }}
 */
export function impactOf(input) {
  const threads = Array.isArray(input?.threads) ? input.threads : [];
  const live = threads.filter((thread) => thread?.state === "working").length;
  const contentBytes = Number.isFinite(input?.contentBytes)
    ? Math.max(0, Number(input.contentBytes))
    : 0;
  const hasContentDir = input?.hasContentDir === true;
  const worktrees = Array.isArray(input?.worktrees) ? input.worktrees : [];
  // 复审 F2：删除会连带删除宿主定时任务（不可恢复，且不随回收站恢复）。
  // 影响面必须写出来，否则用户不知道「删项目 = 删掉 N 条自动化」。
  const hostScheduleCount = Number.isFinite(input?.hostScheduleCount)
    ? Math.max(0, Number(input.hostScheduleCount))
    : 0;
  const parts = [
    `${threads.length} 个线程（${live} 个在跑）`,
    hasContentDir ? `项目内容 ${formatBytes(contentBytes)}` : "无项目内容文件",
    worktrees.length > 0 ? `${worktrees.length} 个 worktree 留在磁盘（删除不会清理）` : "",
    hostScheduleCount > 0 ? `会删除 ${hostScheduleCount} 条宿主定时任务（不可从回收站恢复）` : "",
    "会话日志不受影响",
    "可恢复：删除只移入回收站",
  ];
  return {
    threadCount: threads.length,
    liveThreadCount: live,
    worktreeCount: worktrees.length,
    hostScheduleCount,
    contentBytes,
    hasContentDir,
    restorable: true,
    summary: parts.filter(Boolean).join(" · "),
  };
}

/**
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let scaled = value / 1024;
  let index = 1;
  while (scaled >= 999.5 && index < units.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  const text = scaled < 10 ? scaled.toFixed(1).replace(/\.0$/u, "") : String(Math.round(scaled));
  return `${text} ${units[index]}`;
}

/**
 * 从回收站目录名里取项目 id（目录名形如 `<encodedProjectId>-<ISO 时间戳>`，或 hash 条目
 * `h~<sha256>-<ISO 时间戳>`）。
 * 从**末尾**剥离时间戳，id 本身可含 `-`/Unicode（旧/自定义 id 不再被截断）。
 * hash 条目无法从名字反解，返回 `""`（调用方先用 `isHashedTrashEntryName` 识别，再从
 * manifest.json 读真实 project.id）；其余旧式/无时间戳名字保持原兼容口径。
 * @param {string} name
 * @returns {string}
 */
export function trashProjectIdOf(name) {
  const raw = String(name ?? "").trim();
  if (raw === "") return "";
  // hash 名里的 `~<hex>` 不是 `~HH` 字节转义：必须提前返回，不能当旧编码解码出错误 id。
  if (HASHED_TRASH_ID_PATTERN.test(raw)) return "";
  const match = /^(.+)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/u.exec(raw);
  if (match) return decodeTrashProjectId(String(match[1]));
  // 旧式/无时间戳名字的兼容口径：只取第一段并剥掉路径字符。
  const [id] = raw.split("-");
  return String(id ?? "").replace(/[^A-Za-z0-9_-]/gu, "");
}

/**
 * 回收站条目名（trash/ 下的单段子目录名）是否安全：非空、非 `.`/`..`、长度不超过
 * `MAX_TRASH_ENTRY_NAME`（UTF-16 与 UTF-8 字节都 ≤255）、不含路径分隔符/`..`/控制字符。
 * 允许 Unicode/空格等安全文件名字符；兼容 0.12.7 已生成但 >200 的旧式长编码条目。
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSafeTrashEntryId(value) {
  const id = String(value ?? "");
  if (id === "" || id === "." || id === "..") return false;
  // 只按 UTF-16 长度计数会放过 255 个 4 字节 Emoji（POSIX 上 lstat/mkdir 直接 ENAMETOOLONG）。
  if (id.length > MAX_TRASH_ENTRY_NAME || Buffer.byteLength(id, "utf8") > MAX_TRASH_ENTRY_NAME)
    return false;
  if (id.includes("/") || id.includes("\\") || id.includes("..")) return false;
  for (const ch of id) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}
