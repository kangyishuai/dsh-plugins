// @ts-check
// 本地事件日志：`<dataRoot>/next-step/events.jsonl`，一行一个事件，append-only，2 MB 滚动。
//
// 为什么单独一个文件、不写进会话日志：
// - 会话日志是**对话的一部分**（会随 fork 复制、会被投影折叠、用户看得到）；逐轮分析数据
//   （闸门、耗时、token、曝光、结局）不是对话内容，混进去会污染 fork 并放大体积。
// - 落盘约定沿用 advisor 的 `decisions.jsonl`：一轮一行、append-only、超过上限改名保留一份历史。
//
// 隐私边界（硬性）：**不写用户原文**。用户消息只留长度、延迟、与胶囊重合的具体对象个数；
// 胶囊文案（我们自己生成的 ≤20 字 × 1–2 条）要写，因为复盘按钮文案必须看它；
// 摘要/提问只写长度（全文在会话日志里）。
//
// 可靠性：所有写入都是「尽力而为」——失败只 warn 一次，绝不抛进回合流程。

import { createHash } from "node:crypto";
import { join } from "node:path";
import { eventsDirOf } from "./paths.js";
import { appendPrivateJsonLine, readPrivateFile, statPrivateFile } from "./private-storage.js";
import { PROMPT_VERSION, SCHEME } from "./scheme.js";

/** 事件文件名。 */
export const EVENTS_FILE = "events.jsonl";
/** 滚动阈值：超过就改名 `.1`（旧的 `.1` 丢弃）。 */
export const EVENTS_MAX_BYTES = 2 * 1024 * 1024;
/** 事件结构版本。 */
const EVENTS_VERSION = 1;

/**
 * 事件文件路径。
 * @param {string} home 数据根
 * @returns {string}
 */
export function eventsPathOf(home) {
  return join(eventsDirOf(home), EVENTS_FILE);
}

/**
 * 上一次滚动的历史事件文件（`events.jsonl.1`）。
 *
 * 滚动由本模块负责（见 `createEventLog`），所以**路径也只能由本模块拼**——
 * 调用方自己 `join(dir, "events.jsonl.1")` 会在改名规则变化时静默读不到历史。
 * @param {string} home 数据根
 * @returns {string}
 */
export function eventsRolledPathOf(home) {
  return `${eventsPathOf(home)}.1`;
}

/**
 * 读取「当前事件文件 + 滚动历史」的完整文本（缺失的文件按空串跳过）。
 *
 * `report()` 需要跨滚动边界统计，这段读取顺序是滚动语义的一部分，因此收在这里。
 * @param {string} home 数据根
 * @param {{ readFile: (path: string, encoding: "utf8") => Promise<string> }} [io] 读取端口（测试可注入；省略时走私有读守卫）
 * @returns {Promise<string>}
 */
export async function readAllEventsText(home, io) {
  /** @type {string[]} */
  const chunks = [];
  for (const file of [eventsRolledPathOf(home), eventsPathOf(home)]) {
    if (io !== undefined) {
      try {
        chunks.push(await io.readFile(file, "utf8"));
      } catch {
        /* 文件不存在是正常情况（首次运行 / 还没滚动过）；注入端口保持既有「缺失按空串」契约 */
      }
      continue;
    }
    // 生产路径：不跟随符号链接、不读私有根之外；缺失返回 null 跳过，不安全路径抛出交给调用方。
    const data = await readPrivateFile(eventsDirOf(home), file);
    if (data !== null) chunks.push(data.text);
  }
  return chunks.join("\n");
}

/**
 * 会话 id → 稳定的 8 位短哈希（跨会话统计用，不必把完整 id 落盘）。
 * @param {string} sessionId
 * @returns {string}
 */
export function sidOf(sessionId) {
  const text = typeof sessionId === "string" ? sessionId : "";
  if (text === "") return "unknown";
  return createHash("sha256").update(text).digest("hex").slice(0, 8);
}

/**
 * @param {{ at: number, sid: string, turn: number, tier: string, feat: { answerChars: number, toolCalls: number }, gate: string, cand?: any }} input
 * @returns {any}
 */
export function turnEvent(input) {
  return {
    t: "turn",
    at: input.at,
    sid: input.sid,
    turn: input.turn,
    tier: input.tier,
    feat: { answerChars: input.feat.answerChars, toolCalls: input.feat.toolCalls },
    gate: input.gate,
    ...(input.cand === undefined ? {} : { cand: input.cand }),
  };
}

/**
 * @param {{ at: number, sid: string, turn: number, kind: "clicked" | "dismissed", index?: number, stance?: string, labelLen?: number, msSinceShown?: number }} input
 * @returns {any}
 */
export function actionEvent(input) {
  return {
    t: "action",
    at: input.at,
    sid: input.sid,
    turn: input.turn,
    kind: input.kind,
    ...(input.index === undefined ? {} : { index: input.index }),
    ...(input.stance === undefined ? {} : { stance: input.stance }),
    ...(input.labelLen === undefined ? {} : { labelLen: input.labelLen }),
    ...(input.msSinceShown === undefined ? {} : { msSinceShown: input.msSinceShown }),
  };
}

/**
 * @param {{ at: number, sid: string, turn: number, typed: boolean, delayMs: number, textChars: number, overlap: number }} input
 * @returns {any}
 */
export function followupEvent(input) {
  return {
    t: "followup",
    at: input.at,
    sid: input.sid,
    turn: input.turn,
    typed: input.typed,
    delayMs: Math.max(0, Math.round(input.delayMs) || 0),
    textChars: Math.max(0, Math.round(input.textChars) || 0),
    overlap: Math.max(0, Math.round(input.overlap) || 0),
  };
}

/**
 * @param {{ at: number, sid: string, turn: number, visibleMs: number, ratio: number }} input
 * @returns {any}
 */
export function impressionEvent(input) {
  return {
    t: "impression",
    at: input.at,
    sid: input.sid,
    turn: input.turn,
    visibleMs: Math.max(0, Math.round(input.visibleMs) || 0),
    // ratio < 0 表示宿主没有 IntersectionObserver：报表把它单列「未知」，不进曝光率分母
    ratio: Number.isFinite(input.ratio) ? input.ratio : -1,
  };
}

/**
 * @param {{ at: number, sid: string, turn: number, found: boolean, value?: string }} input
 * @returns {any}
 */
export function promoteEvent(input) {
  return {
    t: "promote",
    at: input.at,
    sid: input.sid,
    turn: input.turn,
    found: input.found === true,
    ...(input.value === undefined ? {} : { value: input.value }),
  };
}

/**
 * @param {{ at: number, sid: string, turn: number, kind: "schema" | "ungrounded" | "timeout" | "cancelled" | "llm" | "route", detail?: string }} input
 * @returns {any}
 */
export function errorEvent(input) {
  const detail = typeof input.detail === "string" ? input.detail.slice(0, 200) : "";
  return {
    t: "error",
    at: input.at,
    sid: input.sid,
    turn: input.turn,
    kind: input.kind,
    ...(detail === "" ? {} : { detail }),
  };
}

/**
 * @param {{ at: number, tier: string }} input
 * @returns {any}
 */
export function metaEvent(input) {
  return { t: "meta", at: input.at, tier: input.tier, since: input.at };
}

/**
 * 创建一个事件日志写入器。
 *
 * - 所有写入串行（内部 promise 链），避免滚动与追加交错；
 * - 超过上限时把 `events.jsonl` 改名成 `events.jsonl.1`（旧 `.1` 被覆盖）；
 * - 任何失败只 warn 一次，返回 false，不抛错。
 * @param {{ home: string, pkg?: string, logger?: { warn?: (message: string) => unknown }, now?: () => number }} options
 * @returns {{
 *   path: string,
 *   append: (event: any) => Promise<boolean>,
 *   ensureMeta: (input: { tier: string }) => Promise<boolean>,
 *   stats: () => Promise<{ path: string, bytes: number, lines: number }>,
 * }}
 */
export function createEventLog({ home, pkg, logger, now }) {
  const path = eventsPathOf(home);
  const root = eventsDirOf(home);
  const clock = typeof now === "function" ? now : () => Date.now();
  const packageVersion = typeof pkg === "string" ? pkg : "";
  let chain = Promise.resolve();
  let warned = false;
  /** 统计缓存：避免每次设置页刷新都读整个文件。 */
  let statsCache = { at: 0, bytes: 0, lines: 0 };

  /**
   * @param {string} message
   * @param {unknown} [error]
   * @returns {Promise<void>}
   */
  async function warnOnce(message, error) {
    if (warned) return;
    warned = true;
    const detail = error instanceof Error ? `: ${error.message}` : "";
    try {
      // await 同时覆盖 logger.warn 同步抛错与返回 rejected Promise。
      await logger?.warn?.(`next-step: ${message}${detail}`);
    } catch {
      // 日志钩子自身失败不能把「尽力而为」的写入变成异常；失败仍由返回值 false 表示。
    }
  }

  /**
   * @param {any} event
   * @returns {Promise<boolean>}
   */
  async function write(event) {
    const row = {
      v: EVENTS_VERSION,
      scheme: SCHEME,
      pv: PROMPT_VERSION,
      ...(packageVersion === "" ? {} : { pkg: packageVersion }),
      ...event,
    };
    try {
      // events 的 chain 负责本实例所有写入的串行；serialize:false 避免同一路径再入一层
      // serializeByPath 队列（嵌套会自等待）。滚动阈值/滚动目标仍由本模块的常量与路径决定。
      await appendPrivateJsonLine(root, path, row, {
        rotateBytes: EVENTS_MAX_BYTES,
        rotateTo: eventsRolledPathOf(home),
        serialize: false,
      });
      statsCache.at = 0;
      return true;
    } catch (error) {
      await warnOnce("cannot write events log", error);
      return false;
    }
  }

  return {
    path,
    /**
     * 追加一条事件（写入串行化）。
     * @param {any} event
     * @returns {Promise<boolean>}
     */
    append(event) {
      const next = chain.then(() => write(event));
      chain = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    /**
     * 首次运行时写一条 meta（记录采集起算点与当时档位）。已有事件时不写。
     *
     * 幂等性放在**串行链内部**判：并发调用时若在外面 stat，两次都会看到「空文件」，
     * 于是写出两条 meta（桌面实测踩到：两个 diagnostics 并发就把起算点写了两遍）。
     * @param {{ tier: string }} input
     * @returns {Promise<boolean>}
     */
    ensureMeta(input) {
      const run = async () => {
        try {
          const info = await statPrivateFile(root, path);
          if (info !== null && info.size > 0) return false;
          return await write(metaEvent({ at: clock(), tier: input.tier }));
        } catch (error) {
          await warnOnce("cannot write events log", error);
          return false;
        }
      };
      const next = chain.then(run);
      chain = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    /**
     * 文件体积与行数（设置页「回顾」块用；行数是近似值，1 s 内复用缓存）。
     * @returns {Promise<{ path: string, bytes: number, lines: number }>}
     */
    async stats() {
      const at = clock();
      if (statsCache.at !== 0 && at - statsCache.at < 1000) {
        return { path, bytes: statsCache.bytes, lines: statsCache.lines };
      }
      try {
        const data = await readPrivateFile(root, path);
        if (data === null) return { path, bytes: 0, lines: 0 };
        const lines =
          data.text === "" ? 0 : data.text.split("\n").filter((row) => row !== "").length;
        statsCache = { at, bytes: data.size, lines };
        return { path, bytes: data.size, lines };
      } catch (_error) {
        // 读取失败或路径不安全（符号链接/越界）时诊断降级为零值，不抛进设置页。
        return { path, bytes: 0, lines: 0 };
      }
    },
  };
}
