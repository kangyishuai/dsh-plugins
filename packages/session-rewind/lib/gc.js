// @ts-check
// **容量治理**（GC / prune）：把磁盘占用收在软上限内，且**绝不无副本删除数据**。
//
// 为什么从 files.js 抽出来：GC 是全插件唯一会「主动删自己的历史数据」的地方，
// 次序与取舍（先清回收站 → 再清救援点 → 再裁 entries；软上限触发时按最旧先删）是安全策略，
// 不应该和捕获/恢复混在一起读。它只依赖存储层布局与回收站的枚举接口。
//
// 安全约定：删之前先量（`removeAndMeasure`），删之后的审计由调用方写；配额参数见 options。

import path from "node:path";

/** 一条文件改动记录的形状由存储层拥有。 */
/** @typedef {import("./store-io.js").FileEntry} FileEntry */

import { errorCode, hexOf, isSeq, messageOf, safeSegment } from "./store-io.js";

/**
 * @param {{
 *   fs: any,
 *   home: string,
 *   now: () => number,
 *   options: Record<string, any>,
 *   state: { captureBlocked: boolean, lastPruneAt: number, writesSincePrune: number },
 *   io: ReturnType<typeof import("./store-io.js").createStoreIo>,
 *   trashEntriesOf: (sessionId: string) => Promise<Array<{id: string, dir: string, createdAt: number}>>,
 * }} input
 */
export function createGc(input) {
  const { fs, home, now, options, state, io, trashEntriesOf } = input;
  const {
    dirStats,
    ensureReady,
    listSubdirs,
    readEntries,
    readJson,
    removeTree,
    sizeOf,
    writeEntries,
  } = io;

  /** @param {unknown} value @returns {value is Record<string, any>} */
  function isRecord(value) {
    return typeof value === "object" && value !== null;
  }

  /** @param {unknown} value @param {number} [fallback] @returns {number} */
  function seqOf(value, fallback = 0) {
    return isSeq(value) ? value : fallback;
  }

  /**
   * 数据根用量（health/doctor 用）。
   * @returns {Promise<{bytes: number, entries: number, sessions: number, blobs: number, blobBytes: number, trash: {bytes: number, files: number}, rescues: {bytes: number, files: number}, overSoftCap: boolean, captureBlocked: boolean}>}
   */
  async function usage() {
    const sessionIds = await listSubdirs(path.join(home, "sessions"));
    let entries = 0;
    for (const sessionId of sessionIds) {
      try {
        entries += (await readEntries(sessionId)).length;
      } catch {
        // 单个会话读失败不影响总量统计
      }
    }
    const blobs = await dirStats(path.join(home, "blobs"));
    const trash = await dirStats(path.join(home, "trash"));
    const rescues = await dirStats(path.join(home, "rescues"));
    const total = await dirStats(home);
    return {
      bytes: total.bytes,
      entries,
      sessions: sessionIds.length,
      blobs: blobs.files,
      blobBytes: blobs.bytes,
      trash,
      rescues,
      overSoftCap: total.bytes > options.softCapBytes,
      captureBlocked: state.captureBlocked,
    };
  }

  /**
   * 按 anchor 整组裁掉旧 entry（设计 §2.5：保留最近 N 个 anchorSeq）。
   * @param {string} sessionId
   * @param {number} keep
   * @returns {Promise<{removedAnchors: number, removedEntries: number}>}
   */
  async function trimSessionEntries(sessionId, keep) {
    if (keep <= 0) return { removedAnchors: 0, removedEntries: 0 };
    const entries = await readEntries(sessionId);
    const anchors = [...new Set(entries.map((entry) => entry.anchorSeq))].sort(
      (left, right) => left - right,
    );
    if (anchors.length <= keep) return { removedAnchors: 0, removedEntries: 0 };
    const keepFrom = anchors[anchors.length - keep];
    const kept = entries.filter((entry) => entry.anchorSeq >= keepFrom);
    await writeEntries(sessionId, kept);
    return {
      removedAnchors: anchors.filter((anchor) => anchor < keepFrom).length,
      removedEntries: entries.length - kept.length,
    };
  }

  /**
   * @param {string} sessionId
   * @returns {Promise<Array<{id: string, dir: string, createdAt: number}>>} 旧 -> 新
   */
  async function rescueEntriesOf(sessionId) {
    const sessionDir = path.join(home, "rescues", safeSegment(sessionId));
    const ids = await listSubdirs(sessionDir);
    /** @type {Array<{id: string, dir: string, createdAt: number}>} */
    const rescues = [];
    for (const id of ids) {
      const dir = path.join(sessionDir, id);
      const manifest = await readJson(path.join(dir, "manifest.json"));
      rescues.push({ id, dir, createdAt: isRecord(manifest) ? seqOf(manifest.createdAt) : 0 });
    }
    rescues.sort((left, right) => left.id.localeCompare(right.id));
    return rescues;
  }

  /**
   * @param {string} sessionId
   * @param {number} keep
   * @returns {Promise<number>} 删除的救援点数
   */
  async function trimRescuesOf(sessionId, keep) {
    const rescues = await rescueEntriesOf(sessionId);
    let removed = 0;
    while (rescues.length > Math.max(keep, 0)) {
      const victim = rescues.shift();
      if (victim === undefined) break;
      await removeTree(victim.dir);
      removed += 1;
    }
    return removed;
  }

  /**
   * @param {string} sessionId
   * @param {number} keep
   * @param {number} nowMs
   * @returns {Promise<number>} 删除的回收站操作数
   */
  async function trimTrashOf(sessionId, keep, nowMs = now()) {
    const ops = await trashEntriesOf(sessionId);
    let removed = 0;
    const expired = ops.filter(
      (op) => op.createdAt > 0 && nowMs - op.createdAt > options.trashMaxAgeMs,
    );
    for (const op of expired) {
      await removeTree(op.dir);
      removed += 1;
    }
    const survivors = ops.filter((op) => !expired.includes(op));
    while (survivors.length > Math.max(keep, 0)) {
      const victim = survivors.shift();
      if (victim === undefined) break;
      await removeTree(victim.dir);
      removed += 1;
    }
    return removed;
  }

  /**
   * 未被任何 entry / rescue manifest / trash manifest 引用的 blob 清掉。
   *
   * **fail-closed**（复审 N10）：任一会话的 entries 读不出来时，无法确定它的 blob 是否仍被
   * 引用，本次 GC 直接跳过（不删任何 blob），并在结果里报 `skipped`。以前把读失败当空数组，
   * 会把该会话的 blob 当「无引用」删掉，丢可回溯的文件内容。
   * @returns {Promise<{removedBlobs: number, bytesFreed: number, skipped?: string, unreadableSessions?: Array<{sessionId: string, reason: string}>}>}
   */
  async function collectGarbage() {
    /** @type {Set<string>} */
    const referenced = new Set();
    /** @type {Array<{sessionId: string, reason: string}>} */
    const unreadableSessions = [];
    for (const sessionId of await listSubdirs(path.join(home, "sessions"))) {
      /** @type {FileEntry[]} */
      let entries = [];
      try {
        entries = await readEntries(sessionId);
      } catch (error) {
        unreadableSessions.push({ sessionId, reason: messageOf(error) });
        continue;
      }
      for (const entry of entries) {
        if (typeof entry.beforeHash === "string") referenced.add(hexOf(entry.beforeHash));
        if (typeof entry.afterHash === "string") referenced.add(hexOf(entry.afterHash));
      }
    }
    if (unreadableSessions.length > 0) {
      // 还没删任何东西：直接返回跳过，保留全部 blob（安全网优先）。
      return {
        removedBlobs: 0,
        bytesFreed: 0,
        skipped: "entries-unreadable",
        unreadableSessions,
      };
    }
    /** @type {Array<{root: string, kind: string}>} */
    const manifestRoots = [
      { root: path.join(home, "rescues"), kind: "rescue" },
      { root: path.join(home, "trash"), kind: "trash" },
    ];
    for (const { root } of manifestRoots) {
      for (const sessionId of await listSubdirs(root)) {
        for (const id of await listSubdirs(path.join(root, sessionId))) {
          const manifest = await readJson(path.join(root, sessionId, id, "manifest.json"));
          const paths = isRecord(manifest) && Array.isArray(manifest.paths) ? manifest.paths : [];
          for (const entry of paths) {
            if (isRecord(entry) && typeof entry.sha256 === "string" && entry.sha256.length > 0) {
              referenced.add(hexOf(entry.sha256));
            }
          }
        }
      }
    }
    let removedBlobs = 0;
    let bytesFreed = 0;
    for (const prefix of await listSubdirs(path.join(home, "blobs"))) {
      const dir = path.join(home, "blobs", prefix);
      let items;
      try {
        items = await fs.readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        throw error;
      }
      for (const item of items) {
        if (!item.isFile()) continue;
        if (referenced.has(item.name)) continue;
        const full = path.join(dir, item.name);
        try {
          const info = await fs.stat(full);
          await fs.rm(full, { force: true });
          removedBlobs += 1;
          bytesFreed += info.size;
        } catch {
          // 并发删除忽略
        }
      }
    }
    return { removedBlobs, bytesFreed };
  }

  /**
   * 软上限执行顺序：旧 trash -> 旧 rescue -> 无引用 blob -> 最旧 anchor 组（设计 §2.5）。
   *
   * 只删除「有副本/可重算」的数据；仍超限时留给 `prune` 把捕获暂停。
   * @param {number} cap
   * @returns {Promise<number>} 释放的字节数
   */
  async function enforceSoftCap(cap) {
    let freed = 0;
    for (let round = 0; round < 200; round++) {
      const current = await dirStats(home);
      if (current.bytes <= cap) break;
      const oldestTrash = await oldestTrashDir();
      if (oldestTrash !== null) {
        freed += await removeAndMeasure(oldestTrash);
        continue;
      }
      const oldestRescue = await oldestRescueDir();
      if (oldestRescue !== null) {
        freed += await removeAndMeasure(oldestRescue);
        continue;
      }
      const gc = await collectGarbage();
      freed += gc.bytesFreed;
      if (gc.removedBlobs > 0) continue;
      // entries 读不出来时不能继续动 anchor 数据（会再次读 entries 并抛错）：保留现状。
      if (gc.skipped === "entries-unreadable") break;
      const removed = await oldestAnchorGroup();
      if (!removed) break;
    }
    return freed;
  }

  /**
   * @param {string} target
   * @returns {Promise<number>} 删除前的字节数
   */
  async function removeAndMeasure(target) {
    const size = await sizeOf(target);
    await removeTree(target);
    return size;
  }

  /**
   * 全局最旧的一次回收站操作目录。
   * @returns {Promise<string | null>}
   */
  async function oldestTrashDir() {
    /** @type {Array<{id: string, dir: string}>} */
    const ops = [];
    for (const sessionId of await listSubdirs(path.join(home, "trash"))) {
      ops.push(...(await trashEntriesOf(sessionId)));
    }
    if (ops.length === 0) return null;
    ops.sort((left, right) => left.id.localeCompare(right.id));
    return ops[0].dir;
  }

  /**
   * 全局最旧的一个救援点目录。
   * @returns {Promise<string | null>}
   */
  async function oldestRescueDir() {
    /** @type {Array<{id: string, dir: string}>} */
    const rescues = [];
    for (const sessionId of await listSubdirs(path.join(home, "rescues"))) {
      rescues.push(...(await rescueEntriesOf(sessionId)));
    }
    if (rescues.length === 0) return null;
    rescues.sort((left, right) => left.id.localeCompare(right.id));
    return rescues[0].dir;
  }

  /**
   * 找全局最旧的一个 anchor 组并整组删除（最后手段）。
   * @returns {Promise<boolean>} 是否删掉了东西
   */
  async function oldestAnchorGroup() {
    /** @type {{sessionId: string, anchorSeq: number} | null} */
    let best = null;
    for (const sessionId of await listSubdirs(path.join(home, "sessions"))) {
      const entries = await readEntries(sessionId);
      if (entries.length === 0) continue;
      const anchorSeq = Math.min(...entries.map((entry) => entry.anchorSeq));
      if (best === null || anchorSeq < best.anchorSeq) best = { sessionId, anchorSeq };
    }
    if (best === null) return false;
    const entries = await readEntries(best.sessionId);
    const kept = entries.filter((entry) => entry.anchorSeq !== best.anchorSeq);
    await writeEntries(best.sessionId, kept);
    await collectGarbage();
    return true;
  }

  /**
   * 保留策略 + GC + 软上限。返回可打印的报告；仍超限时把 `state.captureBlocked` 置 true
   * （新捕获返回 `storage-full`，但绝不删有引用的数据）。
   * @param {{sessionId?: string}} [query] 只处理某个会话；缺省处理全部
   * @returns {Promise<Record<string, any>>}
   */
  async function prune(query = {}) {
    const request = isRecord(query) ? query : {};
    const only =
      typeof request.sessionId === "string" && request.sessionId.length > 0
        ? request.sessionId
        : undefined;
    const report = {
      sessions: 0,
      removedAnchors: 0,
      removedEntries: 0,
      removedRescues: 0,
      removedTrashOps: 0,
      removedBlobs: 0,
      bytesFreed: 0,
      overSoftCap: false,
      captureBlocked: false,
      bytes: 0,
    };
    await ensureReady();
    const sessionIds = only === undefined ? await listSubdirs(path.join(home, "sessions")) : [only];
    report.sessions = sessionIds.length;
    for (const sessionId of sessionIds) {
      const trimmed = await trimSessionEntries(sessionId, options.maxAnchors);
      report.removedAnchors += trimmed.removedAnchors;
      report.removedEntries += trimmed.removedEntries;
      report.removedRescues += await trimRescuesOf(sessionId, options.maxRescues);
      report.removedTrashOps += await trimTrashOf(sessionId, options.maxTrashOps);
    }
    const gc = await collectGarbage();
    report.removedBlobs += gc.removedBlobs;
    report.bytesFreed += gc.bytesFreed;
    const beforeCap = await dirStats(home);
    if (beforeCap.bytes > options.softCapBytes) {
      report.bytesFreed += await enforceSoftCap(options.softCapBytes);
      const afterCap = await collectGarbage();
      report.removedBlobs += afterCap.removedBlobs;
      report.bytesFreed += afterCap.bytesFreed;
    }
    const finalUsage = await dirStats(home);
    report.bytes = finalUsage.bytes;
    report.overSoftCap = finalUsage.bytes > options.softCapBytes;
    report.captureBlocked = report.overSoftCap;
    state.captureBlocked = report.overSoftCap;
    state.lastPruneAt = now();
    return report;
  }

  return {
    usage,
    trimSessionEntries,
    rescueEntriesOf,
    trimRescuesOf,
    trimTrashOf,
    collectGarbage,
    enforceSoftCap,
    removeAndMeasure,
    oldestTrashDir,
    oldestRescueDir,
    oldestAnchorGroup,
    prune,
  };
}
