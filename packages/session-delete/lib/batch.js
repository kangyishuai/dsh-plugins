// @ts-check
// 批量动作的共享编排：条目解析与上限、逐条执行、结果汇总。
//
// 为什么单独一个模块：批量恢复与批量彻底删除此前各写一遍同样的骨架（取 entryIds → 校验上限 →
// 逐条 try/catch → 统计 ok/succeeded），两份实现连错误文案都手抄了一遍。上限是**防御性产品约束**
// （界面按 BATCH_CHUNK 分批），只能有一处。

import { failure, messageOf } from "./errors.js";

/**
 * 单次批量 RPC 的条目上限。界面按 {@link BATCH_CHUNK} 分批调用，这里只是防御性硬上限：
 * 0.4.x 的上限是 50，用户回收站 80 条时「全选 → 彻底删除」会被整单拒绝，
 * 表现成「点了没反应」——所以上限要远大于一次常见的批量规模。
 */
export const MAX_BATCH_IDS = 200;

/** 客户端每次批量请求的条数，同时也是这里建议的单批规模。 */
export const BATCH_CHUNK = 20;

/**
 * 取并校验批量请求里的条目 id。
 * @param {{ entryIds?: unknown }} request
 * @returns {string[]}
 */
export function batchIdsOf(request) {
  const ids = Array.isArray(request?.entryIds) ? request.entryIds.map(String) : [];
  if (ids.length === 0) throw failure("session-delete/invalid-request", "没有选择任何条目");
  if (ids.length > MAX_BATCH_IDS) {
    throw failure(
      "session-delete/invalid-request",
      `一次最多 ${MAX_BATCH_IDS} 条（界面会自动分批）`,
    );
  }
  return ids;
}

/**
 * 逐条执行批量动作：单条失败不影响其它条目，结果逐条带回（界面按行展示原因）。
 * @template T
 * @param {{ entryIds?: unknown }} request
 * @param {{
 *   run: (entryId: string) => Promise<T>,
 *   describeOk: (result: T) => Record<string, unknown>,
 * }} options
 * @returns {Promise<{ ok: boolean, total: number, succeeded: number, results: any[] }>}
 */
export async function runBatch(request, options) {
  const ids = batchIdsOf(request);
  /** @type {any[]} */
  const results = [];
  for (const entryId of ids) {
    try {
      const result = await options.run(entryId);
      results.push({ entryId, ok: true, ...options.describeOk(result) });
    } catch (error) {
      results.push({ entryId, ok: false, error: messageOf(error) });
    }
  }
  const succeeded = results.filter((item) => item.ok).length;
  return { ok: succeeded === results.length, total: results.length, succeeded, results };
}
