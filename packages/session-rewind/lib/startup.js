// @ts-check
// 启动维护与私有存储初始化（host-free、可单测）：service.js 只做接线。
//
// 为什么单独成模块：ARCH004/ARCH005 规定 service.js 只由入口 import，测试不能直接构造
// SessionRewindService；把「先 init、失败 fail-closed」的编排放在这里，就能用真实 store
// 或可控 mock 做行为测试，service 只剩一行委托。
import { messageOf } from "./store-io.js";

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
 * 时记录 warning 并 fail-closed 跳过孤儿清理与 blob GC，避免在不可信存储上操作。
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
    input.logger?.warn?.(
      `session-rewind: private storage initialization failed: ${init.error}; skipped startup cleanup and blob GC`,
    );
    return { initialized: false };
  }
  if (input.config?.cleanupOrphans !== false) await input.cleanupOrphans();
  if (input.config?.gcOnStartup !== false) await input.collectBlobs();
  return { initialized: true };
}
