// @ts-check
// **运行计数与「最近一次没出卡」的原因**：诊断面板读它，生成流程写它。
//
// 为什么单独一个模块：这些状态（counters / lastSkip）与「生成失败该怎么记」的规则原本散在 service 里，
// 与 RPC 转发、宿主注入混在一起。搬出来之后：
//   ① **`lastSkip` 只有一个写入者**（`setLastSkip`）——它容易被四处各写一份，而每份都可能漏掉 160 字截断；
//   ② 面板要读的字段（counters / lastSkip）在这里成对定义，读侧不会读到半个状态；
//   ③ 纯逻辑、不 import 宿主包，可单测。
import { abortReasonOf, abortReasonText, abortSkipKind } from "./abort-reason.js";

/** 面板与诊断共用的计数初值。 @returns {Record<string, number>} */
export function initialCounters() {
  return {
    generated: 0,
    shown: 0,
    hidden: 0,
    skipped: 0,
    failed: 0,
    aborted: 0,
    superseded: 0,
    dismissed: 0,
    revealed: 0,
    impressions: 0,
    // 走了「空输出 → 升级预算重试」的生成次数（每次生成最多 +1）。
    // 真机观测点：持续增长说明推理模型一直把默认预算吃光，该调大设置里的 maxTokens。
    budgetEscalations: 0,
  };
}

/**
 * @typedef {object} Diagnostics
 * @property {Record<string, number>} counters
 * @property {{ kind: string, reason: string, at: number } | null} lastSkip
 * @property {(kind: string, reason: string) => void} markSkip
 * @property {(reason: unknown) => void} markFailure
 * @property {(kind: string, reason: unknown) => void} setLastSkip
 * @property {(reason: unknown, timeoutMs?: number) => void} markAbort
 * @property {() => void} markSuperseded
 */

/**
 * 建一个诊断容器。
 * @returns {Diagnostics}
 */
export function createDiagnostics() {
  /** @type {Record<string, number>} */
  const counters = initialCounters();
  /** @type {{ kind: string, reason: string, at: number } | null} */
  let lastSkip = null;

  return {
    get counters() {
      return counters;
    },
    get lastSkip() {
      return lastSkip;
    },
    /**
     * 唯一写 lastSkip 的地方：面板与诊断都读它，四处各写一份曾经漏过 160 字截断。
     * @param {string} kind
     * @param {unknown} reason
     */
    setLastSkip(kind, reason) {
      lastSkip = { kind, reason: String(reason).slice(0, 160), at: Date.now() };
    },
    /**
     * 记录一次「没出卡」及其原因。
     * @param {string} kind
     * @param {string} reason
     */
    markSkip(kind, reason) {
      counters.skipped += 1;
      this.setLastSkip(kind, reason);
    },
    /**
     * 记录一次失败（不算 skip；failed 计数由调用处加）。
     * @param {unknown} reason
     */
    markFailure(reason) {
      this.setLastSkip("failed", reason);
    },
    /**
     * 记录一次「生成被中止」：计入 aborted 并写 lastSkip。不碰 failed
     * （中止不是失败，也不该把 lastError 写成中止原因）。
     * @param {unknown} reason
     * @param {number} [timeoutMs]
     */
    markAbort(reason, timeoutMs) {
      const kind = abortReasonOf(reason);
      counters.aborted += 1;
      this.setLastSkip(abortSkipKind(kind), abortReasonText(kind, timeoutMs));
    },
    /**
     * 生成跑完时这一轮已经翻过去了：候选以 shown:false 落库，不算失败。
     * 不碰 skipped / aborted / failed 三个计数。
     */
    markSuperseded() {
      this.setLastSkip(
        "superseded",
        "the user moved on before the card was ready; kept as a hidden candidate",
      );
    },
  };
}
