// @ts-check
// 两阶段提交日志：先写 intent（打算做什么），执行，最后标记 done。
// 启动时扫未完成的条目，决定补做还是回滚 —— 没有它，「安全删除」在断电面前不成立（ADR 0004 §3）。
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { isTempSibling } from "./fs-atomic.js";
import { journalDir, requireInside } from "./paths.js";
import {
  readdirPrivate,
  readPrivateFile,
  removePrivateFile,
  writePrivateJsonAtomic,
} from "./private-storage.js";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/**
 * @typedef {object} JournalRecord
 * @property {string} id
 * @property {"intent" | "done" | "failed"} state
 * @property {string} action trash / restore / purge
 * @property {string} startedAt
 * @property {string} [sessionId]
 * @property {string} [entryId]
 * @property {string} [digest]
 * @property {string} [detail]
 * @property {Record<string, unknown>} [extra]
 */

/** @param {string} dataRoot @param {string} file @param {unknown} value @returns {Promise<void>} */
function writeAtomic(dataRoot, file, value) {
  // 私有存储守卫：journal/ 目录 0700、记录 0600，拒绝符号链接/非普通文件/硬链接。
  return writePrivateJsonAtomic(dataRoot, file, value);
}

/**
 * @param {string} dataRoot
 * @param {string} id
 * @returns {string}
 */
function recordPath(dataRoot, id) {
  if (!ID_RE.test(id)) throw new Error("invalid journal id");
  const path = join(journalDir(dataRoot), `${id}.json`);
  requireInside(dataRoot, path);
  return path;
}

/**
 * 开始一次可恢复操作。
 * @param {object} options
 * @param {string} options.dataRoot
 * @param {string} options.action
 * @param {Record<string, unknown>} [options.extra]
 * @returns {Promise<JournalRecord>}
 */
export async function beginOperation({ dataRoot, action, extra = {} }) {
  /** @type {JournalRecord} */
  const record = {
    id: `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`,
    state: "intent",
    action,
    startedAt: new Date().toISOString(),
    ...extra,
  };
  await writeAtomic(dataRoot, recordPath(dataRoot, record.id), record);
  return record;
}

/**
 * 更新一条操作记录。
 * @param {string} dataRoot
 * @param {string} id
 * @param {Partial<JournalRecord>} patch
 * @returns {Promise<JournalRecord>}
 */
export async function updateOperation(dataRoot, id, patch) {
  const current = await readOperation(dataRoot, id);
  if (!current) throw new Error(`journal record not found: ${id}`);
  const next = { ...current, ...patch };
  await writeAtomic(dataRoot, recordPath(dataRoot, id), next);
  return next;
}

/**
 * 结束一次操作。成功则删除记录（历史留在 audit.log），失败则保留现场。
 * @param {object} options
 * @param {string} options.dataRoot
 * @param {string} options.id
 * @param {"done" | "failed"} options.state
 * @param {string} [options.detail]
 * @returns {Promise<void>}
 */
export async function finishOperation({ dataRoot, id, state, detail }) {
  if (state === "done") {
    // 只删真实私有普通文件；符号链接/非普通文件由守卫拒绝，失败不阻断收尾（保留现场）。
    await removePrivateFile(dataRoot, recordPath(dataRoot, id)).catch(() => undefined);
    return;
  }
  await updateOperation(dataRoot, id, { state: "failed", detail });
}

/**
 * @param {string} dataRoot
 * @param {string} id
 * @returns {Promise<JournalRecord | null>}
 */
export async function readOperation(dataRoot, id) {
  try {
    const raw = await readPrivateFile(dataRoot, recordPath(dataRoot, id));
    if (raw === null) return null;
    return JSON.parse(raw);
  } catch {
    // 缺失/损坏/不安全路径（符号链接等）：按「读不出」返回 null，不跟随链接目标。
    return null;
  }
}

/**
 * 列出未完成的操作（启动时自愈入口）。
 * @param {string} dataRoot
 * @returns {Promise<JournalRecord[]>}
 */
export async function listPending(dataRoot) {
  const dir = journalDir(dataRoot);
  /** @type {import("node:fs").Dirent[]} */
  let entries = [];
  try {
    entries = await readdirPrivate(dataRoot, dir);
  } catch {
    // 目录缺失/不可枚举（含根是符号链接时 fail-closed）：不读取外部内容，按空列表返回。
    return [];
  }
  /** @type {JournalRecord[]} */
  const out = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      const raw = await readPrivateFile(dataRoot, join(dir, entry.name));
      if (raw === null) continue;
      const record = JSON.parse(raw);
      if (record?.state && record.state !== "done") out.push(record);
    } catch {
      // 损坏或不安全的记录跳过；不因为一条坏文件阻止插件加载，也不读取链接目标。
    }
  }
  out.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
  return out;
}

/**
 * 列出「读不出来」或残留的日志记录（体检用：只报告，不自动删除）。
 *
 * 启动对账只消费能读的记录；写到一半被截断的 JSON、以及 `writeAtomic` 在 rename 之前崩溃
 * 留下的 `<id>.json.tmp`，以前既不会被对账看到、也不会被体检暴露（复审 F4）。这里只把它们
 * 列出来交给设置页，删不删由用户决定——日志是审计现场，插件不替用户清。
 * @param {string} dataRoot
 * @returns {Promise<{ name: string, reason: "corrupt" | "temp" }[]>}
 */
export async function listUnreadable(dataRoot) {
  const dir = journalDir(dataRoot);
  /** @type {import("node:fs").Dirent[]} */
  let entries = [];
  try {
    entries = await readdirPrivate(dataRoot, dir);
  } catch {
    // 目录缺失/不可枚举（含根是符号链接时 fail-closed）：不读取外部内容，按空列表返回。
    return [];
  }
  /** @type {{ name: string, reason: "corrupt" | "temp" }[]} */
  const out = [];
  for (const entry of entries) {
    const name = entry.name;
    // 原子写留下的临时文件（rename 前崩溃）：识别规则由 fs-atomic.js 拥有。
    if (isTempSibling(name)) {
      out.push({ name: name, reason: "temp" });
      continue;
    }
    if (!name.endsWith(".json")) continue;
    try {
      const raw = await readPrivateFile(dataRoot, join(dir, name));
      if (raw === null) {
        out.push({ name: name, reason: "corrupt" });
        continue;
      }
      const record = JSON.parse(raw);
      // 合法 JSON 但形状不对（null / 数字 / 缺 state）同样读不出状态，算损坏。
      if (record === null || typeof record !== "object" || typeof record.state !== "string") {
        out.push({ name: name, reason: "corrupt" });
      }
    } catch {
      // 符号链接/非普通文件/不可读同样按损坏报告（不读链接目标、不删现场）。
      out.push({ name: name, reason: "corrupt" });
    }
  }
  out.sort((left, right) => left.name.localeCompare(right.name));
  return out;
}
