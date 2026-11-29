// @ts-check
// **捕获**层：把一次工具写入翻译成可回溯的 entry（读现状、判跳过、落 blob、写 entries）。
//
// 为什么从 files.js 抽出来：这条路径的每一行都可能因为「文件太大 / 二进制 / 符号链接 / 工作区外 /
// 存储写满」而变成一条 skipped 记录，安全护栏密集；与恢复/救援/回收站互不相干，只共享存储层。
// 依赖面：注入的 fs / 计划参数（options）/ 时钟 / 日志 / 共享的捕获闸（state）/ 存储层 io /
// 一个 `prune` 回调（自动清理由编排层决定节奏，捕获层只负责「写到第 N 条时通知」）。

import path from "node:path";

import { SKIP_REASONS } from "./reasons.js";
import { errorCode, isSeq, messageOf } from "./store-io.js";
import { isInside, safeRelativePath } from "./workspace-path.js";

/** 一条文件改动记录的形状由存储层拥有。 */
/** @typedef {import("./store-io.js").FileEntry} FileEntry */

/**
 * 尽力把路径显示成相对 cwd（用于无法规范化的 skipped entry：预览里不展示绝对主机路径）。
 * 纯词法；失败时原样返回输入。
 * @param {string} cwd
 * @param {unknown} input
 * @returns {string}
 */
function displayPathOf(cwd, input) {
  if (typeof input !== "string" || input.length === 0) return "";
  try {
    if (typeof cwd !== "string" || cwd.length === 0) return input;
    const root = path.resolve(cwd);
    const abs = path.isAbsolute(input) ? path.resolve(input) : path.resolve(root, input);
    const relative = path.relative(root, abs);
    if (relative.length === 0) return input;
    return relative.split(path.sep).join("/");
  } catch (_error) {
    return input;
  }
}

/**
 * @typedef {object} ResolvedWorkspacePath
 * @property {true} ok
 * @property {string} relPath
 * @property {string} absPath
 * @property {boolean} existed
 * @property {number | null} mode
 * @property {number} bytes
 * @property {boolean} symlink
 */

/**
 * @typedef {object} PathSkip
 * @property {false} ok
 * @property {string} reason
 * @property {number} [bytes]
 */

/**
 * @typedef {object} CapturedFile
 * @property {true} ok
 * @property {string} path 相对 cwd 的 POSIX 路径
 * @property {string} absPath 绝对路径
 * @property {boolean} existedBefore
 * @property {Buffer | null} content
 * @property {string | null} text
 * @property {number | null} mode
 * @property {number} bytes
 */

/**
 * @typedef {object} CaptureSkipResult
 * @property {false} ok
 * @property {string} path 原始/相对路径（尽力给出）
 * @property {string} reason 跳过原因
 * @property {number} [bytes]
 */

/**
 * @typedef {object} RecordChangeInput
 * @property {string} sessionId 会话 id
 * @property {string} [cwd] 会话工作目录（写入会话 meta 用）
 * @property {number} [anchorSeq] 最近的真人 user/message seq
 * @property {string} [tool] 工具名
 * @property {string | null} [callId] 调用 id
 * @property {unknown} path 改动路径（相对或绝对）
 * @property {boolean} [existedBefore] 显式覆盖「改动前是否存在」
 * @property {string | Buffer | Uint8Array | null} [beforeContent] 改动前内容
 * @property {string | Buffer | Uint8Array | null} [afterContent] 改动后内容
 * @property {number | null} [mode] 改动前权限位
 * @property {string} [skipReason] 捕获阶段已判定无法追踪的原因（AUD-REW-04；上层直接传入）
 */

/**
 * @param {{
 *   fs: any,
 *   home: string,
 *   options: Record<string, any>,
 *   now: () => number,
 *   logger?: { warn?: (message: string) => void },
 *   state: { captureBlocked: boolean, lastPruneAt: number, writesSincePrune: number },
 *   io: ReturnType<typeof import("./store-io.js").createStoreIo>,
 *   entryVersion: number,
 *   prune: (options: Record<string, any>) => Promise<any>,
 * }} input
 */
export function createCapture(input) {
  const { fs, home, options, now, logger, state, io, entryVersion, prune } = input;
  const { appendEntry, bufferOf, decodeText, ensureSessionMeta, putBlob, sessionCwdOf } = io;

  /** @param {unknown} value @param {number} [fallback] @returns {number} */
  function seqOf(value, fallback = 0) {
    return isSeq(value) ? value : fallback;
  }

  /**
   * 找到从 `target` 往上第一个存在的路径并 realpath（用于 canonical 校验）。
   * @param {string} target
   * @returns {Promise<string>}
   */
  async function realpathDeepest(target) {
    let current = target;
    for (let depth = 0; depth < 64; depth++) {
      try {
        return await fs.realpath(current);
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
        const parent = path.dirname(current);
        if (parent === current) throw error;
        current = parent;
      }
    }
    return current;
  }

  /**
   * 解析工具传入的路径：纯校验 + canonical（realpath 已存在部分）+ 文件类型检查。
   *
   * 拒绝：逃逸 cwd、`.git`/`node_modules`、符号链接、非普通文件、插件自己的数据目录。
   * @param {string} cwd 会话工作目录
   * @param {unknown} input 工具传入的路径
   * @returns {Promise<ResolvedWorkspacePath | PathSkip>}
   */
  async function resolveWorkspacePath(cwd, input) {
    const base = safeRelativePath(cwd, input);
    if (!base.ok) return base;
    if (isInside(home, base.absPath)) return { ok: false, reason: SKIP_REASONS.excluded };
    let realRoot;
    let realDir;
    try {
      realRoot = await fs.realpath(path.resolve(cwd));
      realDir = await realpathDeepest(path.dirname(base.absPath));
    } catch (error) {
      return {
        ok: false,
        reason: errorCode(error) === "ENOENT" ? SKIP_REASONS.invalidCwd : SKIP_REASONS.unreadable,
      };
    }
    if (!isInside(realRoot, realDir)) return { ok: false, reason: SKIP_REASONS.outsideCwd };
    let info;
    try {
      info = await fs.lstat(base.absPath);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") return { ok: false, reason: SKIP_REASONS.unreadable };
      info = null;
    }
    if (info?.isSymbolicLink()) return { ok: false, reason: SKIP_REASONS.symlink };
    if (info !== null && !info.isFile()) return { ok: false, reason: SKIP_REASONS.notFile };
    return {
      ok: true,
      relPath: base.relPath,
      absPath: base.absPath,
      existed: info !== null,
      mode: info === null ? null : info.mode & 0o777,
      bytes: info === null ? 0 : info.size,
      symlink: false,
    };
  }

  /**
   * 写入前的路径校验：与捕获侧同一套 canonical 规则（AUD-REW-05）。
   *
   * 纯词法校验不够：父目录被换成指向工作区外的符号链接时，写文件会写到工作区外。
   * 这里对**父目录**重跑 `realpath` + `isInside(cwd)`，并 `lstat` 拒绝目标本身是符号链接；
   * `applyRestore` / `restoreRescue` / `restoreTrash` 三处共用。
   * @param {string} cwd 会话工作目录
   * @param {unknown} input 相对或绝对的写入路径
   * @returns {Promise<{ok: true, relPath: string, absPath: string} | {ok: false, reason: string}>}
   */
  async function assertWriteTarget(cwd, input) {
    const base = safeRelativePath(cwd, input);
    if (!base.ok) return base;
    if (isInside(home, base.absPath)) return { ok: false, reason: SKIP_REASONS.excluded };
    let realRoot;
    let realDir;
    try {
      realRoot = await fs.realpath(path.resolve(cwd));
      realDir = await realpathDeepest(path.dirname(base.absPath));
    } catch (error) {
      return {
        ok: false,
        reason: errorCode(error) === "ENOENT" ? SKIP_REASONS.invalidCwd : SKIP_REASONS.unreadable,
      };
    }
    if (!isInside(realRoot, realDir)) return { ok: false, reason: SKIP_REASONS.outsideCwd };
    try {
      const info = await fs.lstat(base.absPath);
      if (info.isSymbolicLink()) return { ok: false, reason: SKIP_REASONS.symlink };
    } catch (error) {
      if (errorCode(error) !== "ENOENT") return { ok: false, reason: SKIP_REASONS.unreadable };
    }
    return { ok: true, relPath: base.relPath, absPath: base.absPath };
  }

  /**
   * 读取 before 状态（不写任何东西）。超限/二进制/符号链接/排除目录都返回结构化 skip。
   * @param {string} cwd
   * @param {unknown} input
   * @returns {Promise<CapturedFile | CaptureSkipResult>}
   */
  async function captureBefore(cwd, input) {
    const resolved = await resolveWorkspacePath(cwd, input);
    if (!resolved.ok) {
      return {
        ok: false,
        path: typeof input === "string" ? input : "",
        reason: resolved.reason,
        ...(typeof resolved.bytes === "number" ? { bytes: resolved.bytes } : {}),
      };
    }
    if (!resolved.existed) {
      return {
        ok: true,
        path: resolved.relPath,
        absPath: resolved.absPath,
        existedBefore: false,
        content: null,
        text: null,
        mode: null,
        bytes: 0,
      };
    }
    let buffer;
    try {
      buffer = await fs.readFile(resolved.absPath);
    } catch {
      return {
        ok: false,
        path: resolved.relPath,
        reason: SKIP_REASONS.unreadable,
        bytes: resolved.bytes,
      };
    }
    if (buffer.length > options.maxFileBytes) {
      return {
        ok: false,
        path: resolved.relPath,
        reason: SKIP_REASONS.tooLarge,
        bytes: buffer.length,
      };
    }
    const text = decodeText(buffer);
    if (text === null) {
      return {
        ok: false,
        path: resolved.relPath,
        reason: SKIP_REASONS.binary,
        bytes: buffer.length,
      };
    }
    return {
      ok: true,
      path: resolved.relPath,
      absPath: resolved.absPath,
      existedBefore: true,
      content: buffer,
      text,
      mode: resolved.mode,
      bytes: buffer.length,
    };
  }

  /**
   * 规范化改动内容：string -> Buffer；null 表示「不存在」；undefined 表示「未知」。
   * @param {string | Buffer | Uint8Array | null | undefined} content
   * @returns {Buffer | null | undefined}
   */
  function contentBuffer(content) {
    if (content === null || content === undefined) return content;
    if (typeof content === "string") return bufferOf(content);
    if (Buffer.isBuffer(content)) return content;
    return Buffer.from(content);
  }

  /**
   * 记录一次文件改动：存 before/after blob + 追加 entry。
   *
   * AUD-REW-04：超限/二进制/路径不合法/捕获失败都会落一条 `skipped` 告警 entry（不阻断工具，
   * 但预览会展示原因与数量），返回 `{ok:false, reason}`。软上限暂停捕获时返回 `storage-full`
   * 且不写盘。
   * @param {RecordChangeInput} change
   * @returns {Promise<{ok: true, entry: FileEntry} | {ok: false, path: string, reason: string, entry?: FileEntry}>}
   */
  async function recordChange(change) {
    const sessionId = typeof change.sessionId === "string" ? change.sessionId : "";
    if (sessionId.length === 0) return { ok: false, path: "", reason: SKIP_REASONS.invalidPath };
    if (state.captureBlocked) {
      return { ok: false, path: String(change.path ?? ""), reason: SKIP_REASONS.storageFull };
    }
    /** 捕获阶段已判定的跳过原因（file-tracking 传入）；优先级高于重新解析。 */
    const knownSkip =
      typeof change.skipReason === "string" && change.skipReason.length > 0
        ? change.skipReason
        : undefined;
    const cwd = change.cwd ?? (await sessionCwdOf(sessionId)) ?? "";
    const resolved = await resolveWorkspacePath(cwd, change.path);
    const before = contentBuffer(change.beforeContent);
    const after = contentBuffer(change.afterContent);
    const beforeBytes = before === null || before === undefined ? 0 : before.length;
    const afterBytes = after === null || after === undefined ? 0 : after.length;

    /**
     * 落一条 skipped entry（路径无法规范化时保留原始输入，便于预览里定位原因）。
     * @param {string} reason
     * @param {string} [relPath]
     * @param {number} [bytes]
     * @returns {Promise<{ok: false, path: string, reason: string, entry: FileEntry}>}
     */
    async function skip(reason, relPath, bytes) {
      /** @type {FileEntry} */
      const entry = {
        v: entryVersion,
        sessionId,
        anchorSeq: seqOf(change.anchorSeq),
        path: relPath ?? (resolved.ok ? resolved.relPath : displayPathOf(cwd, change.path)),
        existedBefore: false,
        beforeHash: null,
        afterHash: null,
        mode: null,
        bytes: bytes ?? Math.max(beforeBytes, afterBytes),
        beforeBytes: 0,
        tool: typeof change.tool === "string" ? change.tool : "unknown",
        callId: typeof change.callId === "string" ? change.callId : null,
        time: now(),
        skipped: reason,
      };
      await ensureSessionMeta(sessionId, change.cwd);
      await appendEntry(sessionId, entry);
      return { ok: false, path: entry.path, reason, entry };
    }

    if (!resolved.ok) return skip(knownSkip ?? resolved.reason);
    if (before === undefined || after === undefined)
      return skip(knownSkip ?? SKIP_REASONS.unreadable);
    if (knownSkip !== undefined) return skip(knownSkip);
    const existedBefore =
      typeof change.existedBefore === "boolean" ? change.existedBefore : before !== null;
    const tooLarge = Math.max(beforeBytes, afterBytes) > options.maxFileBytes;
    const binary =
      (before !== null && decodeText(before) === null) ||
      (after !== null && decodeText(after) === null);

    if (tooLarge) return skip(SKIP_REASONS.tooLarge);
    if (binary) return skip(SKIP_REASONS.binary);

    await ensureSessionMeta(sessionId, change.cwd);
    const beforeBlob = before === null ? null : await putBlob(before);
    const afterBlob = after === null ? null : await putBlob(after);
    if (before === null && after === null) return skip(SKIP_REASONS.unreadable);
    /** @type {FileEntry} */
    const entry = {
      v: entryVersion,
      sessionId,
      anchorSeq: seqOf(change.anchorSeq),
      path: resolved.relPath,
      existedBefore,
      beforeHash: beforeBlob === null ? null : beforeBlob.hash,
      afterHash: afterBlob === null ? null : afterBlob.hash,
      mode: existedBefore ? (change.mode ?? resolved.mode ?? null) : null,
      bytes: afterBytes,
      beforeBytes,
      tool: typeof change.tool === "string" ? change.tool : "unknown",
      callId: typeof change.callId === "string" ? change.callId : null,
      time: now(),
    };
    await appendEntry(sessionId, entry);
    state.writesSincePrune += 1;
    if (options.pruneEvery > 0 && state.writesSincePrune >= options.pruneEvery) {
      state.writesSincePrune = 0;
      try {
        await prune({});
      } catch (error) {
        try {
          logger?.warn?.(`session-rewind/files: automatic prune failed: ${messageOf(error)}`);
        } catch {
          // 日志失败也不影响捕获
        }
      }
    }
    return { ok: true, entry };
  }

  return {
    realpathDeepest,
    resolveWorkspacePath,
    assertWriteTarget,
    captureBefore,
    contentBuffer,
    recordChange,
  };
}
