// @ts-check
// 回溯**计划**层：把 entries + 现场状态算成「要恢复/要移走/要跳过/有冲突」的清单。
//
// 为什么从 files.js 抽出来：计划是**纯计算**（读 entries、读文件现状、比对哈希），
// 不写任何东西；写盘与回滚在 apply 层。分开之后计划可以对着构造好的 entries 直接断言，
// 不需要真的跑一次回溯。依赖面只有 `fs / home / options / io`。

import path from "node:path";

import { CONFLICT_REASONS, SKIP_REASONS } from "./reasons.js";
import { errorCode, isSeq, messageOf, safeSegment } from "./store-io.js";

/** 一条文件改动记录的形状由存储层拥有。 */
/** @typedef {import("./store-io.js").FileEntry} FileEntry */
/**
 * 一个路径的现场状态（计划判定用）。
 * @typedef {object} CurrentState
 * @property {boolean} exists
 * @property {string | null} hash
 * @property {number} bytes
 * @property {number | null} mode
 * @property {boolean} symlink
 * @property {boolean} [tooLarge] 超过单文件上限、未整块读进内存（AUD-REW-12）
 */

/**
 * 计划与动作的形状由 **files.js 公开面**定义（`RestoreAction` / `RestorePlan`）；这里只做类型别名，
 * 避免同一个记录形状有两份定义。JSDoc 的 `import()` 是类型引用，不产生运行时循环依赖。
 * @typedef {import("./files.js").RestoreAction} RestoreAction
 * @typedef {import("./files.js").RestorePlan} RestorePlan
 */

/**
 * @param {{
 *   fs: any,
 *   home: string,
 *   options: Record<string, any>,
 *   io: ReturnType<typeof import("./store-io.js").createStoreIo>,
 * }} input
 */
export function createRestorePlan(input) {
  const { fs, home, options, io } = input;
  const { hashOf, joinRelative, listSubdirs, readEntries, readJson, sessionCwdOf } = io;

  /** @param {unknown} value @returns {value is Record<string, any>} */
  function isRecord(value) {
    return typeof value === "object" && value !== null;
  }

  /** @param {unknown} value @param {number} [fallback] @returns {number} */
  function seqOf(value, fallback = 0) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : fallback;
  }

  /**
   * 归一化「对象或位置参数」两种调用形式。
   * @param {any} query
   * @param {unknown} [targetSeq]
   * @returns {{sessionId: string, targetSeq: number, cwd: string | undefined}}
   */
  function normalizeQuery(query, targetSeq) {
    if (typeof query === "string") {
      return { sessionId: query, targetSeq: seqOf(targetSeq), cwd: undefined };
    }
    const record = isRecord(query) ? query : {};
    return {
      sessionId: typeof record.sessionId === "string" ? record.sessionId : "",
      targetSeq: seqOf(record.targetSeq ?? targetSeq),
      cwd: typeof record.cwd === "string" && record.cwd.length > 0 ? record.cwd : undefined,
    };
  }

  /**
   * 读当前文件状态（存在性 + sha256）。
   * @param {string} cwd
   * @param {string} relPath
   * @returns {Promise<CurrentState>}
   */
  async function currentStateOf(cwd, relPath) {
    const absPath = joinRelative(cwd, relPath);
    let info;
    try {
      info = await fs.lstat(absPath);
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return { exists: false, hash: null, bytes: 0, mode: null, symlink: false };
      }
      throw error;
    }
    if (info.isSymbolicLink())
      return { exists: false, hash: null, bytes: 0, mode: null, symlink: true };
    if (!info.isFile()) return { exists: false, hash: null, bytes: 0, mode: null, symlink: false };
    // AUD-REW-12：恢复侧也用捕获时的单文件上限做 stat 预检。外部把一个被追踪文件写成
    // 超大文件时，整块 readFile 可能触发 ERR_FS_FILE_TOO_LARGE（>2 GiB）或把内存打满；
    // 这里直接标记 too-large，由 planRestore 记 skipped + 明确原因，交给用户处理。
    if (info.size > options.maxFileBytes) {
      return {
        exists: true,
        hash: null,
        bytes: info.size,
        mode: info.mode & 0o777,
        symlink: false,
        tooLarge: true,
      };
    }
    try {
      const buffer = await fs.readFile(absPath);
      return {
        exists: true,
        hash: hashOf(buffer),
        bytes: buffer.length,
        mode: info.mode & 0o777,
        symlink: false,
      };
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return { exists: false, hash: null, bytes: 0, mode: null, symlink: false };
      }
      return {
        exists: true,
        hash: null,
        bytes: info.size,
        mode: info.mode & 0o777,
        symlink: false,
      };
    }
  }

  /**
   * 一组 entry 里记录过的全部内容哈希（before/after 两端的已知状态）。
   * @param {FileEntry[]} entries
   * @returns {Set<string>}
   */
  function recordedHashesOf(entries) {
    /** @type {Set<string>} */
    const hashes = new Set();
    for (const entry of entries) {
      if (entry.skipped !== undefined) continue;
      if (typeof entry.beforeHash === "string") hashes.add(entry.beforeHash);
      if (typeof entry.afterHash === "string") hashes.add(entry.afterHash);
    }
    return hashes;
  }

  /**
   * 会话回收站里出现过的 path -> 内容哈希集合（用于区分「上次回溯自己移走的」）。
   * 读失败时退化为空表（只影响诊断注记，不影响判定）。
   * @param {string} sessionId
   * @returns {Promise<Map<string, Set<string>>>}
   */
  async function trashedHashesOf(sessionId) {
    /** @type {Map<string, Set<string>>} */
    const map = new Map();
    if (typeof sessionId !== "string" || sessionId.length === 0) return map;
    try {
      const sessionDir = path.join(home, "trash", safeSegment(sessionId));
      for (const id of await listSubdirs(sessionDir)) {
        const manifest = await readJson(path.join(sessionDir, id, "manifest.json"));
        const entries = isRecord(manifest) && Array.isArray(manifest.paths) ? manifest.paths : [];
        for (const entry of entries) {
          if (
            !isRecord(entry) ||
            typeof entry.path !== "string" ||
            typeof entry.sha256 !== "string"
          ) {
            continue;
          }
          let hashes = map.get(entry.path);
          if (hashes === undefined) {
            hashes = new Set();
            map.set(entry.path, hashes);
          }
          hashes.add(entry.sha256);
        }
      }
    } catch {
      map.clear();
    }
    return map;
  }

  /**
   * 计算恢复计划（**只读，不写任何东西**）。
   *
   * 选中 `anchorSeq >= targetSeq` 的 entry；每个 path 取最早一条的 before 作为恢复目标，
   * 最后一条的 after 作为「当前应该是什么样」；不一致即冲突（设计 §2.3）。
   * @param {any} query `{sessionId, targetSeq, cwd?}` 或 `(sessionId, targetSeq)`
   * @param {unknown} [targetSeqArg]
   * @returns {Promise<RestorePlan>}
   */
  async function planRestore(query, targetSeqArg) {
    const { sessionId, targetSeq, cwd: requestCwd } = normalizeQuery(query, targetSeqArg);
    /** @type {RestorePlan} */
    const plan = {
      available: false,
      tracked: false,
      sessionId,
      targetSeq,
      cwd: null,
      restore: [],
      trash: [],
      skipped: [],
      conflicts: [],
      warnings: [],
      totalBytes: 0,
      actions: [],
    };
    /** @type {FileEntry[]} */
    let entries;
    try {
      entries = await readEntries(sessionId);
    } catch (error) {
      plan.warnings.push({ code: "files-unreadable", message: messageOf(error) });
      return plan;
    }
    plan.tracked = entries.length > 0;
    const selected = entries.filter(
      (entry) =>
        entry.skipped === undefined && isSeq(entry.anchorSeq) && entry.anchorSeq >= targetSeq,
    );
    const skippedSelected = entries.filter(
      (entry) =>
        entry.skipped !== undefined && isSeq(entry.anchorSeq) && entry.anchorSeq >= targetSeq,
    );
    const cwd = requestCwd ?? (await sessionCwdOf(sessionId));
    if (cwd === null) {
      plan.warnings.push({
        code: "files-unavailable",
        message: "session working directory is unknown",
      });
      return plan;
    }
    try {
      const info = await fs.stat(cwd);
      if (!info.isDirectory()) throw new Error(`${cwd} is not a directory`);
    } catch (error) {
      plan.warnings.push({
        code: "files-unavailable",
        message: `session working directory is unavailable: ${messageOf(error)}`,
      });
      return plan;
    }
    plan.cwd = cwd;

    /** @type {Map<string, {path: string, first: FileEntry, latest: FileEntry, entries: FileEntry[]}>} */
    const groups = new Map();
    for (const entry of selected) {
      const group = groups.get(entry.path);
      if (group === undefined) {
        groups.set(entry.path, { path: entry.path, first: entry, latest: entry, entries: [entry] });
      } else {
        group.latest = entry;
        group.entries.push(entry);
      }
    }
    // 回收站里出现过的 (path, sha256)：用来区分「上次回溯自己移走的文件」与真正的外部改动。
    const trashed = await trashedHashesOf(sessionId);

    for (const group of groups.values()) {
      const beforeHash = group.first.existedBefore ? group.first.beforeHash : null;
      const afterHash = group.latest.afterHash ?? null;
      const current = await currentStateOf(cwd, group.path);
      if (current.symlink) {
        plan.skipped.push({ path: group.path, reason: SKIP_REASONS.symlink });
        continue;
      }
      // AUD-REW-12：当前文件超过单文件上限时不整块读，也不写；记 skipped（原因可见）。
      if (current.tooLarge === true) {
        plan.skipped.push({ path: group.path, reason: SKIP_REASONS.tooLarge });
        continue;
      }
      // 目标态 = before 状态：beforeHash 为 null 表示「回溯后这个路径不存在」。
      const targetIsAbsent = beforeHash === null;
      const currentAtTarget = targetIsAbsent
        ? !current.exists
        : current.exists && current.hash !== null && current.hash === beforeHash;
      // 已经等于目标态：不需要动作（两次回溯、新建文件已进回收站等都属于这一类）。
      if (currentAtTarget) continue;
      // 记录本身没有内容变化：没有可还原的东西。
      if (beforeHash === afterHash) continue;
      // 当前仍存在时，内容必须是「本会话记录过的某个状态」，否则视为外部改动。
      // 当前不存在不在冲突之列：目标态存在就按 before 内容重建（AUD-REW-02）。
      if (current.exists) {
        if (current.hash === null || !recordedHashesOf(group.entries).has(current.hash)) {
          plan.conflicts.push({ path: group.path, reason: CONFLICT_REASONS.modifiedExternally });
          continue;
        }
      }
      /** @type {string | undefined} */
      let note;
      if (beforeHash !== null && !current.exists) {
        // 目标存在但当前不存在：只有「agent 删除」（afterHash === null）或「上次回溯自己把该
        // afterHash 移入回收站」才按 before 内容重建（AUD-REW-02）。其余缺失属于**外部删除**，
        // 按 ADR 0007 决策 5 / 冻结设计 §2.3 整体拒绝（B2），不静默复活。
        const selfTrashed = afterHash !== null && trashed.get(group.path)?.has(afterHash) === true;
        if (afterHash !== null && !selfTrashed) {
          plan.conflicts.push({ path: group.path, reason: CONFLICT_REASONS.missing });
          continue;
        }
        note = selfTrashed ? "missing-because-trashed" : "missing-because-deleted";
      }
      plan.actions.push({
        path: group.path,
        action: beforeHash === null ? "trash" : "restore",
        beforeHash,
        afterHash,
        currentHash: current.exists ? current.hash : null,
        currentExists: current.exists,
        bytes: beforeHash === null ? current.bytes : Math.max(group.first.beforeBytes ?? 0, 0),
        mode: group.first.mode ?? null,
        anchorSeq: group.first.anchorSeq,
        ...(note === undefined ? {} : { note }),
      });
    }

    /** @type {Map<string, string>} */
    const skippedByPath = new Map();
    for (const entry of skippedSelected) {
      if (entry.skipped === undefined) continue;
      if (!skippedByPath.has(entry.path)) skippedByPath.set(entry.path, entry.skipped);
    }
    for (const [skippedPath, reason] of skippedByPath) {
      if (!groups.has(skippedPath)) plan.skipped.push({ path: skippedPath, reason });
    }

    for (const action of plan.actions) {
      if (action.action === "restore") {
        /** @type {{path: string, bytes: number, deleted?: boolean, note?: string}} */
        const item = { path: action.path, bytes: action.bytes };
        if (action.currentExists === false) item.deleted = true;
        if (action.note !== undefined) item.note = action.note;
        plan.restore.push(item);
      } else {
        plan.trash.push({ path: action.path, bytes: action.bytes });
      }
      plan.totalBytes += action.bytes;
    }
    if (plan.skipped.length > 0) {
      // AUD-REW-04：按原因分组报数，预览能区分「太大 / 二进制 / 符号链接 / 工作区外 / 排除目录」。
      /** @type {Map<string, number>} */
      const byReason = new Map();
      for (const item of plan.skipped) {
        byReason.set(item.reason, (byReason.get(item.reason) ?? 0) + 1);
      }
      const detail = [...byReason.entries()]
        .map(([reason, count]) => `${reason}: ${count}`)
        .join(", ");
      plan.warnings.push({
        code: "files-skipped",
        message: `${plan.skipped.length} file(s) were not tracked (${detail})`,
      });
    }
    plan.available = plan.conflicts.length === 0 && plan.actions.length > 0;
    return plan;
  }

  /**
   * 轻量汇总（candidates 的 hasFiles/fileCount 用）。
   * @param {any} query `{sessionId, targetSeq}` 或 `(sessionId, targetSeq)`
   * @param {unknown} [targetSeqArg]
   * @returns {Promise<{tracked: boolean, anchorCount: number, fileCount: number, totalBytes: number, available: boolean}>}
   */
  async function summarize(query, targetSeqArg) {
    const { sessionId, targetSeq } = normalizeQuery(query, targetSeqArg);
    /** @type {FileEntry[]} */
    let entries;
    try {
      entries = await readEntries(sessionId);
    } catch {
      entries = [];
    }
    const selected = entries.filter(
      (entry) =>
        entry.skipped === undefined && isSeq(entry.anchorSeq) && entry.anchorSeq >= targetSeq,
    );
    /** @type {Map<string, number>} */
    const bytesByPath = new Map();
    /** @type {Set<number>} */
    const anchors = new Set();
    for (const entry of selected) {
      anchors.add(entry.anchorSeq);
      const bytes = Math.max(entry.beforeBytes ?? 0, entry.bytes ?? 0);
      bytesByPath.set(entry.path, Math.max(bytesByPath.get(entry.path) ?? 0, bytes));
    }
    let totalBytes = 0;
    for (const bytes of bytesByPath.values()) totalBytes += bytes;
    return {
      tracked: entries.length > 0,
      anchorCount: anchors.size,
      fileCount: bytesByPath.size,
      totalBytes,
      available: bytesByPath.size > 0,
    };
  }

  /**
   * 空计划外壳（内部复用）。
   * @returns {RestorePlan}
   */
  function planRestoreShell() {
    return {
      available: false,
      tracked: false,
      sessionId: "",
      targetSeq: 0,
      cwd: null,
      restore: [],
      trash: [],
      skipped: [],
      conflicts: [],
      warnings: [],
      totalBytes: 0,
      actions: [],
    };
  }

  return {
    normalizeQuery,
    currentStateOf,
    recordedHashesOf,
    trashedHashesOf,
    planRestore,
    planRestoreShell,
    summarize,
  };
}
