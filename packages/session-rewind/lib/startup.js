// @ts-check
// 启动维护与私有存储初始化（host-free、可单测）：service.js 只做接线。
//
// 为什么单独成模块：ARCH004/ARCH005 规定 service.js 只由入口 import，测试不能直接构造
// SessionRewindService；把「先 init、失败 fail-closed」的编排放在这里，就能用真实 store
// 或可控 mock 做行为测试，service 只剩一行委托。
import { messageOf } from "./store-io.js";

/**
 * 记录 warning，但日志失败（同步抛错或异步拒绝）绝不影响启动维护结果。
 * @param {{ warn?: (message: string) => unknown } | undefined} logger
 * @param {string} message
 * @returns {Promise<void>}
 */
async function warnSafely(logger, message) {
  try {
    await logger?.warn?.(message);
  } catch {
    // 日志本身失败不能把启动维护变成未处理 rejection（构造器是 `void` 调用）。
  }
}

/**
 * 初始化私有存储；异常收敛成结果，绝不抛出（初始化失败时 store 可能处于不可信状态）。
 * @param {{ init: () => Promise<void> }} store
 * @returns {Promise<{ ok: boolean, error: string }>}
 */
export async function initializePrivateStorage(store) {
  try {
    await store.init();
    return { ok: true, error: "" };
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
}

/**
 * 启动维护编排：先初始化私有存储（创建/收紧目录为 0700，拒绝符号链接路径）；初始化失败
 * 时记录 warning 并 fail-closed 跳过孤儿清理与 blob GC，避免在不可信存储上操作。清理/GC
 * 抛错或 logger.warn 自身失败也只会告警并返回 initialized:false，绝不产生未处理 rejection。
 * @param {{
 *   store: { init: () => Promise<void> },
 *   config?: { cleanupOrphans?: boolean, gcOnStartup?: boolean },
 *   logger?: { warn?: (message: string) => void },
 *   cleanupOrphans: () => Promise<void>,
 *   collectBlobs: () => Promise<void>,
 * }} input
 * @returns {Promise<{ initialized: boolean }>}
 */
export async function runStartupMaintenance(input) {
  const init = await initializePrivateStorage(input.store);
  if (!init.ok) {
    await warnSafely(
      input.logger,
      `session-rewind: private storage initialization failed: ${init.error}; skipped startup cleanup and blob GC`,
    );
    return { initialized: false };
  }
  try {
    if (input.config?.cleanupOrphans !== false) await input.cleanupOrphans();
    if (input.config?.gcOnStartup !== false) await input.collectBlobs();
  } catch (error) {
    await warnSafely(
      input.logger,
      `session-rewind: startup maintenance failed: ${messageOf(error)}; skipped remaining startup cleanup/GC`,
    );
    return { initialized: false };
  }
  return { initialized: true };
}
