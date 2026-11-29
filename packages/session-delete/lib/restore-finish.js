// @ts-check
// 「一次恢复做完收尾」的共享实现：快照 → 引用恢复（可选重试）→ 回执形状。
//
// 为什么单独一个模块：恢复有两条入口——用户点「恢复」（operations.restore）与崩溃后的启动对账
// （recovery.reconcileRestore）。两条入口的收尾是同一段流水：从 meta 取删除前快照、按快照恢复
// 引用、再写一份形状相同的回执（recheckRestore 读的就是它）。此前这段在两边各写一遍，
// 回执字段靠人眼保持一致——已经出现过漂移风险。
//
// 不合并的部分：文件已经从回收站搬回来这件事由调用方负责（一边是 restoreEntry，一边是对账判定
// 「数据已搬回」）；审计留痕、journal 收尾、返回值形状也各有语义。这里只统一**共享的那段**。

import { restoreAllRefs } from "./refs.js";

/** 引用恢复失败后重试前的等待：失败多是「宿主刚挂上/写入还在路上」，等一下多半就好。 */
export const REF_RETRY_DELAY_MS = 120;

/**
 * 删除前的引用快照（恢复与对账都按它还原归属/置顶）。
 * @param {{ workspaceIds?: unknown, pinned?: unknown }} meta
 * @returns {{ workspaceIds: string[], pinned: boolean | null }}
 */
export function restoredSnapshotOf(meta) {
  return {
    workspaceIds: Array.isArray(meta?.workspaceIds) ? meta.workspaceIds.map(String) : [],
    pinned: typeof meta?.pinned === "boolean" ? meta.pinned : null,
  };
}

/**
 * 按快照恢复引用；失败项重试一次（只重试失败的那些，成功的不会被执行两遍）。
 * @param {{
 *   refs: any[],
 *   snapshot: { workspaceIds: string[], pinned: boolean | null },
 *   sessionId: string,
 *   refreshHost?: () => unknown,
 *   retry?: boolean,
 *   delay?: (ms: number) => Promise<unknown>,
 * }} input
 * @returns {Promise<any[]>}
 */
export async function finishRestoreRefs(input) {
  const { refs, snapshot, sessionId } = input;
  const retry = input.retry !== false;
  const refreshHost = typeof input.refreshHost === "function" ? input.refreshHost : () => {};
  const delay = typeof input.delay === "function" ? input.delay : undefined;

  refreshHost();
  const first = await restoreAllRefs(refs, sessionId, snapshot);
  const failed = first.filter((item) => item.status === "failed");
  if (failed.length === 0 || !retry || delay === undefined) return first;
  await delay(REF_RETRY_DELAY_MS);
  refreshHost();
  const retried = await restoreAllRefs(refs, sessionId, snapshot, {
    onlyIds: failed.map((item) => item.id),
    retried: true,
  });
  const byId = new Map(retried.map((item) => [item.id, item]));
  return first.map((item) => byId.get(item.id) ?? item);
}

/**
 * 恢复回执的形状（`recheckRestore` 读它做重检，所以两条入口必须写同一个形状）。
 * 调用方补充各自的独有字段（`wasLive` / `recovered` 等）后交给 `writeReceipt`。
 * @param {{
 *   sessionId: string,
 *   entryId: string,
 *   title?: string | null,
 *   restoredTo: string,
 *   refs: any[],
 *   checks: any[],
 *   summary: any,
 *   snapshot: { workspaceIds: string[], pinned: boolean | null },
 * }} input
 * @returns {Record<string, any>}
 */
export function restoreReceiptOf(input) {
  return {
    action: "restore",
    at: new Date().toISOString(),
    sessionId: input.sessionId,
    entryId: input.entryId,
    title: input.title ?? null,
    restoredTo: input.restoredTo,
    refs: input.refs,
    checks: input.checks,
    partial: input.summary.partial,
    // 重检要用的删除前快照：条目已经没了，回执是唯一副本。
    expected: input.snapshot,
    failures: input.summary.failures,
  };
}
