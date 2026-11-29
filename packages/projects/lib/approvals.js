// @ts-check
// 待审批队列：追加 / 分页 / 占位（claim）/ 过期收回 / 决议 / 已执行。
//
// 为什么从 store.js 抽出来：审批是**可执行清单**，它的正确性靠一组状态机不变量
// （队列上限只能淘汰已了结的、占位可过期接管、已执行不可再动、占位失败可释放），
// 这些都能在「一个普通对象 + now()」上验证，不该被 projects.json 的读写缠在一起。
// store.js 保留同名方法作为聚合门面（调用方仍然只认 store）。
//
// 状态所有权不变：仍然是 store 持有的 `state.approvals` / `state.audit`，
// 所有变更都原地改这两个数组，由 store 负责落盘。

/** 审批 args 序列化上限（500k 的 args 会把 projects.json 撑爆）。 */
export const MAX_APPROVAL_ARGS_CHARS = 8192;
/** 审批 reason 上限。 */
export const MAX_APPROVAL_REASON_CHARS = 2000;
/**
 * 待审批队列上限（AUD-PROJ-09）：协调器工具 `project_request_action` 可以让模型直接写入，
 * 以前无上限、无分页，`projects.json` 会被刷大，每次 RPC 还要全量序列化。
 * 与 audit（5000 上限）不同，审批是**可执行清单**：满了拒绝新申请而不是静默丢旧的。
 */
export const MAX_APPROVALS = 500;
/**
 * 占位（claim）的过期时间（AUD-PROJ-08）：执行窗口内进程崩溃会让审批永久卡在 claimed。
 * 超过这个时间没有任何进展，下一次执行或启动时可以把占位收回（不可逆动作本身仍有
 * 危险开关 + 人工批准两道闸，收回占位不等于自动执行）。
 */
export const APPROVAL_CLAIM_TTL_MS = 10 * 60 * 1000;

/**
 * @typedef {{ approvals?: any[], audit?: any[] }} ApprovalState
 * 状态里有 approvals / audit 两个数组就算合法（其余字段与审批无关）。
 */

/**
 * 往审计里追加一条（state.audit 可能是旧数据里的 undefined）。
 * @param {ApprovalState} state
 * @param {Record<string, any>} entry
 * @returns {void}
 */
function pushAudit(state, entry) {
  state.audit = Array.isArray(state.audit) ? state.audit : [];
  state.audit.push(entry);
}

/** @param {ApprovalState} state @returns {any[]} */
function rows(state) {
  state.approvals = Array.isArray(state.approvals) ? state.approvals : [];
  return state.approvals;
}

/**
 * 记录一条待审批的危险动作申请。
 * @param {ApprovalState} state
 * @param {{ projectId: string, action: string, args?: any, reason: string }} request
 * @param {number} now
 * @param {(value: number) => string} iso
 * @returns {{ requestId: string }}
 */
export function appendApproval(state, request, now, iso) {
  let argsText = "";
  try {
    argsText = JSON.stringify(request.args ?? null);
  } catch {
    argsText = "";
  }
  if (argsText.length > MAX_APPROVAL_ARGS_CHARS) {
    throw new Error(`projects: approval args exceed ${MAX_APPROVAL_ARGS_CHARS} characters`);
  }
  let queue = rows(state);
  // AUD-PROJ-09：队列有上限。先淘汰**已了结**（有 executedAt / 已拒绝）的最旧记录，
  // 全是 pending 时拒绝新申请——绝不静默丢一条还能执行的申请。
  if (queue.length >= MAX_APPROVALS) {
    const settled = (/** @type {any} */ item) =>
      typeof item?.executedAt === "string" ||
      item?.status === "approved" ||
      item?.status === "rejected";
    const before = queue.length;
    const kept = queue.filter((/** @type {any} */ item) => !settled(item));
    const dropped = before - kept.length;
    if (kept.length >= MAX_APPROVALS) {
      throw new Error(
        `projects: approval queue is full (${before} rows, all pending); settle some before requesting more`,
      );
    }
    // 淘汰结果必须先落回 state，再往同一个数组追加——否则淘汰白做。
    state.approvals = kept;
    queue = kept;
    if (dropped > 0) {
      pushAudit(state, {
        action: "approval/queue-pruned",
        projectId: String(request.projectId),
        dropped,
        at: iso(now),
      });
    }
  }
  const requestId = `apr_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  queue.push({
    requestId,
    projectId: String(request.projectId),
    action: String(request.action),
    args: request.args ?? null,
    reason: String(request.reason ?? "").slice(0, MAX_APPROVAL_REASON_CHARS),
    status: "pending",
    at: iso(now),
    resolvedAt: null,
  });
  return { requestId };
}

/**
 * @param {ApprovalState} state
 * @param {string} [projectId] 省略则返回全部
 * @param {{ limit?: number, offset?: number }} [options] 分页（AUD-PROJ-09）
 * @returns {any[]}
 */
export function listApprovals(state, projectId, options) {
  const all = rows(state).filter((/** @type {any} */ item) =>
    projectId ? item.projectId === projectId : true,
  );
  const offset = Number.isFinite(options?.offset) ? Math.max(0, Number(options?.offset)) : 0;
  const limit = Number.isFinite(options?.limit) ? Math.max(0, Number(options?.limit)) : 0;
  if (limit === 0 && offset === 0) return all;
  return all.slice(offset, limit === 0 ? undefined : offset + limit);
}

/**
 * 占位（claim）：真正执行**之前**先原子占用，防并发重复执行。
 * 与 executedAt 分开存：占位失败可释放，已执行则不可再动。
 * @param {ApprovalState} state
 * @param {string} requestId
 * @param {number} now
 * @param {(value: number) => string} iso
 * @param {{ ttlMs?: number }} [options] 占位过期时间（默认 {@link APPROVAL_CLAIM_TTL_MS}）
 * @returns {{ requestId: string, recovered?: boolean }}
 */
export function claimApproval(state, requestId, now, iso, options) {
  const found = rows(state).find((/** @type {any} */ item) => item.requestId === requestId);
  if (!found) throw new Error(`projects: unknown approval ${requestId}`);
  if (typeof found.executedAt === "string" && found.executedAt !== "") {
    throw new Error(`projects: approval ${requestId} already executed`);
  }
  if (typeof found.claimedAt === "string" && found.claimedAt !== "") {
    // AUD-PROJ-08：执行窗口内进程崩溃会让申请永久卡在 claimed（界面上无法恢复）。
    // 超过 TTL 的占位可以接管，接管事实写审计；执行本身的闸门（危险开关 + 人工批准）
    // 仍然在 executeApproval 里，接管不等于跳过审批。
    const ttl = Number.isFinite(options?.ttlMs) ? Number(options?.ttlMs) : APPROVAL_CLAIM_TTL_MS;
    const claimedAt = Date.parse(String(found.claimedAt));
    const stale = !Number.isFinite(claimedAt) || now - claimedAt >= ttl;
    if (!stale) throw new Error(`projects: approval ${requestId} already claimed`);
    const previousClaimedAt = String(found.claimedAt);
    found.claimedAt = iso(now);
    pushAudit(state, {
      action: "approval/claim-recovered",
      projectId: String(found.projectId ?? ""),
      requestId,
      previousClaimedAt,
      at: iso(now),
    });
    return { requestId, recovered: true };
  }
  found.claimedAt = iso(now);
  return { requestId };
}

/**
 * 收回**所有**超过 TTL 的占位（启动时调用，让崩溃遗留的审批重新可执行）。
 * @param {ApprovalState} state
 * @param {number} fallbackNow
 * @param {{ ttlMs?: number, now?: number }} [options]
 * @returns {any[]} 被收回的申请
 */
export function releaseStaleApprovals(state, fallbackNow, options = {}) {
  const ttl = Number.isFinite(options.ttlMs) ? Number(options.ttlMs) : APPROVAL_CLAIM_TTL_MS;
  const now = Number.isFinite(options.now) ? Number(options.now) : fallbackNow;
  /** @type {any[]} */
  const released = [];
  for (const item of rows(state)) {
    if (typeof item?.claimedAt !== "string" || item.claimedAt === "") continue;
    if (typeof item.executedAt === "string" && item.executedAt !== "") continue;
    const claimedAt = Date.parse(item.claimedAt);
    if (Number.isFinite(claimedAt) && now - claimedAt < ttl) continue;
    item.claimedAt = null;
    released.push({ ...item });
  }
  return released;
}

/**
 * 释放占位：执行被拒绝或失败时调用，让同一张申请还能重试。
 * 已执行的申请不会被释放（宁可留痕，也不给重复执行的缝隙）。
 * @param {ApprovalState} state
 * @param {string} requestId
 * @returns {boolean} 是否真的释放了
 */
export function releaseApproval(state, requestId) {
  const found = rows(state).find((/** @type {any} */ item) => item.requestId === requestId);
  if (!found) return false;
  if (typeof found.executedAt === "string" && found.executedAt !== "") return false;
  if (typeof found.claimedAt !== "string" || found.claimedAt === "") return false;
  found.claimedAt = null;
  return true;
}

/**
 * @param {ApprovalState} state
 * @param {string} requestId
 * @param {number} now
 * @param {(value: number) => string} iso
 * @param {any} [evidence]
 * @returns {any}
 */
export function markApprovalExecuted(state, requestId, now, iso, evidence) {
  const found = rows(state).find((/** @type {any} */ item) => item.requestId === requestId);
  if (!found) throw new Error(`projects: unknown approval ${requestId}`);
  if (typeof found.executedAt === "string" && found.executedAt !== "") {
    throw new Error(`projects: approval ${requestId} already executed`);
  }
  found.executedAt = iso(now);
  found.claimedAt = null;
  found.evidence = evidence ?? null;
  return { ...found };
}

/**
 * 决议一条申请（approved / rejected）。只改状态，**不执行**动作。
 * @param {ApprovalState} state
 * @param {string} requestId
 * @param {"approved" | "rejected"} status
 * @param {number} now
 * @param {(value: number) => string} iso
 * @returns {any}
 */
export function resolveApproval(state, requestId, status, now, iso) {
  const found = rows(state).find((/** @type {any} */ item) => item.requestId === requestId);
  if (!found) throw new Error(`projects: unknown approval ${requestId}`);
  if (typeof found.executedAt === "string" && found.executedAt !== "") {
    throw new Error(`projects: approval ${requestId} already executed`);
  }
  found.status = status;
  found.resolvedAt = iso(now);
  return { ...found };
}
